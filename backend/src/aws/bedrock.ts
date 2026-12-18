import {
  BedrockRuntimeClient,
  ConverseCommand,
  type ContentBlock,
} from '@aws-sdk/client-bedrock-runtime';
import { z } from 'zod';
import {
  type CookbookChefNote,
  type CookbookGuideContent,
  type CookbookIngredient,
  type CookbookStep,
  type ExtractedVideoFrame,
  type GuidePlan,
  type GuideTemplate,
  type LeetCodeGuideContent,
} from '../types.js';
import {
  buildGeneratedContent,
  type GeneratedContent,
} from '../pipeline/content.js';
import {
  extractJsonObject,
  fallbackPlan,
  normalizePlan,
} from '../pipeline/plan.js';
import { clamp, formatSecondsToMMSS } from '../utils.js';
import type { TranscriptResult } from './transcribe.js';

export interface BedrockInvoker {
  send(command: ConverseCommand): Promise<{
    output?: {
      message?: {
        content?: Array<{ text?: string }>;
      };
    };
  }>;
}

export function createBedrockInvoker(
  region: string
): BedrockInvoker {
  const client = new BedrockRuntimeClient({ region });
  return {
    send: (command) => client.send(command),
  };
}

// ---------------------------------------------------------------------------
// Model output validation
// ---------------------------------------------------------------------------

const modelCookbookIngredientSchema = z.object({
  quantity: z.string().trim().min(1).max(32),
  unit: z.string().trim().max(32).default(''),
  name: z.string().trim().min(1).max(120),
  note: z.string().trim().max(240).default(''),
  momentId: z.string().trim().max(32).optional(),
  chapter: z.string().trim().max(80).optional(),
});

const modelCookbookStepSchema = z.object({
  sectionTag: z.string().trim().max(40).optional(),
  title: z.string().trim().min(1).max(140),
  description: z.string().trim().min(1).max(600),
  momentId: z.string().trim().max(32).optional(),
  chapter: z.string().trim().max(80).optional(),
  layout: z.enum(['text-left', 'frame-left', 'full-plate']).optional(),
});

const modelCookbookSchema = z.object({
  headlinePrefix: z.string().trim().max(80).optional(),
  headlineItalic: z.string().trim().max(80).optional(),
  contentSummary: z.string().trim().max(600).optional(),
  prepTime: z.string().trim().max(32).optional(),
  cookTime: z.string().trim().max(32).optional(),
  servings: z.string().trim().max(32).optional(),
  yieldNote: z.string().trim().max(160).optional(),
  keyComponentNote: z.string().trim().max(300).optional(),
  chefQuote: z.string().trim().max(400).optional(),
  chefNotes: z
    .array(
      z.object({
        label: z.string().trim().min(1).max(60),
        tone: z.enum(['cream', 'pink']).optional(),
        text: z.string().trim().min(1).max(400),
      })
    )
    .max(4)
    .optional(),
  ingredients: z.array(modelCookbookIngredientSchema).min(1).max(12),
  steps: z.array(modelCookbookStepSchema).min(1).max(10),
});

const modelLeetcodeStepSchema = z.object({
  title: z.string().trim().min(1).max(140),
  description: z.string().trim().min(1).max(600),
  momentId: z.string().trim().max(32).optional(),
});

const modelLeetcodeSchema = z.object({
  difficulty: z.enum(['Easy', 'Medium', 'Hard']).optional(),
  topicTag: z.string().trim().max(80).optional(),
  languageLabel: z.string().trim().max(40).optional(),
  problemStatement: z.string().trim().min(1).max(900),
  approachSummary: z.string().trim().min(1).max(600),
  keyInsight: z.string().trim().min(1).max(400),
  timeComplexity: z.string().trim().min(1).max(60),
  spaceComplexity: z.string().trim().min(1).max(60),
  steps: z.array(modelLeetcodeStepSchema).min(1).max(8),
  codeFileName: z.string().trim().max(80).optional(),
  codeMomentId: z.string().trim().max(32).optional(),
  codeSnippet: z.string().min(1).max(4000),
  edgeCases: z.array(z.string().trim().min(1).max(240)).max(6).default([]),
  pitfalls: z.array(z.string().trim().min(1).max(240)).max(6).default([]),
});

export const modelGuideOutputSchema = z.object({
  summary: z.string().trim().min(1).max(900).optional(),
  cookbook: modelCookbookSchema.optional(),
  leetcode: modelLeetcodeSchema.optional(),
});

export type ModelGuideOutput = z.infer<typeof modelGuideOutputSchema>;

/** Parses raw model text against the structured guide schema. */
export function parseModelGuideOutput(text: string): ModelGuideOutput {
  let raw: unknown;
  try {
    raw = extractJsonObject(text);
  } catch {
    throw new Error('Model response was not valid JSON');
  }
  const parsed = modelGuideOutputSchema.safeParse(raw);
  if (!parsed.success) {
    const detail = parsed.error.issues
      .slice(0, 4)
      .map((issue) => `${issue.path.join('.') || 'root'}: ${issue.message}`)
      .join('; ');
    throw new Error(`Model guide output failed validation (${detail})`);
  }
  return parsed.data;
}

// ---------------------------------------------------------------------------
// Grounding model output to planned moments and extracted frames
// ---------------------------------------------------------------------------

export interface GroundingInput {
  title: string;
  template: GuideTemplate;
  notes?: string;
  durationSeconds: number;
  videoFileName: string;
  videoResolution: string;
  languageDisplay: string;
  plan: GuidePlan;
  frames: ExtractedVideoFrame[];
  placeholderUrl: string;
}

interface GroundedMoment {
  seconds: number;
  time: string;
  frameUrl: string;
  frame?: ExtractedVideoFrame;
}

function progressAt(seconds: number, durationSeconds: number): number {
  return clamp(
    Math.round((seconds / Math.max(1, durationSeconds)) * 100),
    2,
    100
  );
}

function fallbackMomentAt(durationSeconds: number, index: number): GroundedMoment {
  const seconds = Math.max(
    0,
    Math.min(
      Math.max(0, durationSeconds - 0.2),
      Math.round(durationSeconds * [0.12, 0.36, 0.62, 0.85][Math.min(index, 3)]! * 100) / 100
    )
  );
  return {
    seconds,
    time: formatSecondsToMMSS(Math.floor(seconds)),
    frameUrl: '',
  };
}

/**
 * Maps a model-referenced momentId to a real extracted frame/timestamp.
 * Never trusts model-generated URLs or timestamps. Invalid/missing momentIds
 * fall back to the frame at the same index (or the first frame).
 */
function createMomentResolver(input: GroundingInput) {
  const framesByMoment = new Map<string, ExtractedVideoFrame>();
  for (const frame of input.frames) {
    if (frame.momentId && !framesByMoment.has(frame.momentId)) {
      framesByMoment.set(frame.momentId, frame);
    }
  }
  const momentsById = new Map(
    input.plan.moments.map((moment) => [moment.id, moment])
  );

  return (momentId: string | undefined, index: number): GroundedMoment => {
    const validId = momentId && momentsById.has(momentId) ? momentId : undefined;
    let frame = validId ? framesByMoment.get(validId) : undefined;
    if (!frame) {
      frame = input.frames[Math.min(index, input.frames.length - 1)];
    }
    const planned = validId ? momentsById.get(validId) : undefined;

    if (frame) {
      return {
        seconds: frame.seconds,
        time: frame.time,
        frameUrl: frame.dataUrl || input.placeholderUrl,
        frame,
      };
    }
    if (planned) {
      return {
        seconds: planned.seconds,
        time: planned.time,
        frameUrl: input.placeholderUrl,
      };
    }
    const fallback = fallbackMomentAt(input.durationSeconds, index);
    return { ...fallback, frameUrl: input.placeholderUrl };
  };
}

/**
 * Converts validated model output into the full frontend content structure,
 * grounding every timestamp/frame URL to the supplied plan + frames.
 * Returns null when the template-specific section is missing.
 */
export function buildGroundedContent(
  raw: ModelGuideOutput,
  input: GroundingInput
): GeneratedContent | null {
  const base = buildGeneratedContent({
    title: input.title,
    template: input.template,
    notes: input.notes,
    durationSeconds: input.durationSeconds,
    videoFileName: input.videoFileName,
    videoResolution: input.videoResolution,
    languageDisplay: input.languageDisplay,
    frames: input.frames,
    placeholderUrl: input.placeholderUrl,
  });
  const resolve = createMomentResolver(input);

  if (input.template === 'cookbook') {
    const model = raw.cookbook;
    const defaults = base.cookbook;
    if (!model || !defaults) return null;

    const layouts: CookbookStep['layout'][] = [
      'text-left',
      'frame-left',
      'full-plate',
    ];
    const ingredients: CookbookIngredient[] = model.ingredients.map(
      (ingredient, index) => {
        const grounded = resolve(ingredient.momentId, index);
        const fallbackIngredient = defaults.ingredients[index];
        return {
          quantity: ingredient.quantity,
          unit: ingredient.unit,
          name: ingredient.name,
          note: ingredient.note || fallbackIngredient?.note || '',
          seekTime: grounded.time,
          seekSeconds: grounded.seconds,
          chapter:
            ingredient.chapter ||
            fallbackIngredient?.chapter ||
            `Ingredient ${index + 1}`,
          frameUrl: grounded.frameUrl,
          progressPct: progressAt(grounded.seconds, input.durationSeconds),
        };
      }
    );

    const steps: CookbookStep[] = model.steps.map((step, index) => {
      const grounded = resolve(step.momentId, index);
      const fallbackStep = defaults.steps[index];
      const sectionTag = step.sectionTag || fallbackStep?.sectionTag || 'Technique';
      return {
        stepNumber: String(index + 1).padStart(2, '0'),
        sectionTag,
        title: step.title,
        description: step.description,
        seekTime: grounded.time,
        seekSeconds: grounded.seconds,
        chapter:
          step.chapter ||
          fallbackStep?.chapter ||
          `${String(index + 1).padStart(2, '0')} · ${sectionTag}`,
        frameUrl: grounded.frameUrl,
        progressPct: progressAt(grounded.seconds, input.durationSeconds),
        layout:
          step.layout ||
          fallbackStep?.layout ||
          layouts[index % layouts.length] ||
          'text-left',
      };
    });

    const chefNotes: CookbookChefNote[] =
      model.chefNotes && model.chefNotes.length > 0
        ? model.chefNotes.map((note, index) => ({
            label: note.label,
            tone: note.tone ?? (index % 2 === 0 ? 'cream' : 'pink'),
            text: note.text,
          }))
        : defaults.chefNotes;

    const cookbook: CookbookGuideContent = {
      editionNumber: defaults.editionNumber,
      plateLabel: defaults.plateLabel,
      kicker: defaults.kicker,
      headlinePrefix: model.headlinePrefix || defaults.headlinePrefix,
      headlineItalic: model.headlineItalic || defaults.headlineItalic,
      summary: model.contentSummary || defaults.summary,
      prepTime: model.prepTime || defaults.prepTime,
      cookTime: model.cookTime || defaults.cookTime,
      servings: model.servings || defaults.servings,
      yieldNote: model.yieldNote || defaults.yieldNote,
      keyComponentNote: model.keyComponentNote || defaults.keyComponentNote,
      keyComponentFrameUrl: defaults.keyComponentFrameUrl,
      ingredients,
      steps,
      chefQuote: model.chefQuote || defaults.chefQuote,
      chefNotes,
    };

    return {
      summary: raw.summary || input.notes?.trim() || base.summary,
      cookbook,
    };
  }

  const model = raw.leetcode;
  const defaults = base.leetcode;
  if (!model || !defaults) return null;

  const steps = model.steps.map((step, index) => {
    const grounded = resolve(step.momentId, index);
    return {
      stepNumber: String(index + 1).padStart(2, '0'),
      title: step.title,
      description: step.description,
      seekTime: grounded.time,
      seekSeconds: grounded.seconds,
      frameUrl: grounded.frameUrl,
      progressPct: progressAt(grounded.seconds, input.durationSeconds),
    };
  });

  const codeGrounded = resolve(
    model.codeMomentId,
    Math.min(2, input.frames.length - 1)
  );

  const leetcode: LeetCodeGuideContent = {
    difficulty: model.difficulty ?? defaults.difficulty,
    topicTag: model.topicTag || defaults.topicTag,
    languageLabel: model.languageLabel || defaults.languageLabel,
    problemNumberTitle: input.title.trim() || defaults.problemNumberTitle,
    problemStatement: model.problemStatement,
    approachSummary: model.approachSummary,
    keyInsight: model.keyInsight,
    timeComplexity: model.timeComplexity,
    spaceComplexity: model.spaceComplexity,
    steps,
    codeFileName: model.codeFileName || defaults.codeFileName,
    codeTimestamp: codeGrounded.time,
    codeSnippet: model.codeSnippet,
    edgeCases:
      model.edgeCases.length > 0 ? model.edgeCases : defaults.edgeCases,
    pitfalls: model.pitfalls.length > 0 ? model.pitfalls : defaults.pitfalls,
  };

  return {
    summary: raw.summary || input.notes?.trim() || base.summary,
    leetcode,
  };
}

// ---------------------------------------------------------------------------
// Prompts + Bedrock Converse calls
// ---------------------------------------------------------------------------

function transcriptLines(transcript: TranscriptResult, maxSegments = 80): string {
  return transcript.segments
    .slice(0, maxSegments)
    .map(
      (segment) =>
        `[${segment.start.toFixed(1)}s–${segment.end.toFixed(1)}s] ${segment.text}`
    )
    .join('\n');
}

export interface PlanRequest {
  title: string;
  template: GuideTemplate;
  languageDisplay: string;
  durationSeconds: number;
  videoFileName: string;
  notes?: string;
  transcript: TranscriptResult;
  maxMoments: number;
}

export function buildPlanPrompt(input: PlanRequest): {
  system: string;
  prompt: string;
} {
  const system =
    'You plan key visual moments for an educational video-to-guide pipeline. ' +
    'You receive a timestamped transcript. Select the moments where the most important ' +
    'on-screen information appears (ingredients/steps for cooking; diagrams/code for coding). ' +
    'Respond with strict JSON only, no markdown, using this exact shape: ' +
    '{"outline":["..."],"moments":[{"id":"m1","seconds":12.5,"label":"...","looksFor":"..."}]}';
  const prompt = [
    `Title: ${input.title}`,
    `Template: ${input.template === 'cookbook' ? 'Cookbook (cooking)' : 'LeetCode (coding)'}`,
    `Language: ${input.languageDisplay}`,
    `Duration: ${input.durationSeconds} seconds`,
    `Video: ${input.videoFileName}`,
    input.notes ? `Creator notes: ${input.notes}` : '',
    '',
    'Transcript segments:',
    transcriptLines(input.transcript) || input.transcript.text,
    '',
    `Return 3 to ${Math.min(6, input.maxMoments)} moments ordered by time. ` +
      'Seconds must be between 0 and (duration - 0.2). IDs must be m1, m2, ... . ' +
      'Only reference moments supported by the transcript.',
  ]
    .filter(Boolean)
    .join('\n');
  return { system, prompt };
}

export interface GenerationRequest {
  title: string;
  template: GuideTemplate;
  notes?: string;
  durationSeconds: number;
  videoFileName: string;
  videoResolution: string;
  languageDisplay: string;
  transcript: TranscriptResult;
  plan: GuidePlan;
}

function generationSystemPrompt(template: GuideTemplate): string {
  const common =
    'You create a structured guide from a video transcript, a planning pass with key moments, ' +
    'and extracted frames. Ground every factual/visual claim in the supplied transcript and frames. ' +
    'When referencing a visual moment, use the supplied momentId (m1, m2, ...); never invent ' +
    'timestamps or URLs. Clearly separate what is observed in frames from what is inferred. ' +
    'Respond with strict JSON only, no markdown.';
  if (template === 'cookbook') {
    return (
      `${common} For cookbook guides return: ` +
      '{"summary":"one paragraph", "cookbook":{"headlinePrefix":"","headlineItalic":"",' +
      '"contentSummary":"","prepTime":"","cookTime":"","servings":"","yieldNote":"",' +
      '"keyComponentNote":"","chefQuote":"","chefNotes":[{"label":"","tone":"cream|pink","text":""}],' +
      '"ingredients":[{"quantity":"","unit":"","name":"","note":"","momentId":"m1","chapter":""}],' +
      '"steps":[{"sectionTag":"","title":"","description":"","momentId":"m1","chapter":"","layout":"text-left|frame-left|full-plate"}]}}'
    );
  }
  return (
    `${common} For LeetCode guides return: ` +
    '{"summary":"one paragraph", "leetcode":{"difficulty":"Easy|Medium|Hard","topicTag":"",' +
    '"languageLabel":"","problemStatement":"","approachSummary":"","keyInsight":"",' +
    '"timeComplexity":"","spaceComplexity":"","codeFileName":"","codeMomentId":"m1",' +
    '"codeSnippet":"complete solution code","edgeCases":[""],"pitfalls":[""],' +
    '"steps":[{"title":"","description":"","momentId":"m1"}]}}'
  );
}

export function buildGenerationPrompt(request: GenerationRequest): string {
  const moments = request.plan.moments
    .map(
      (moment) =>
        `- ${moment.id} at ${moment.time} (${moment.seconds}s): ${moment.label}` +
        (moment.looksFor ? ` — look for: ${moment.looksFor}` : '')
    )
    .join('\n');
  const outline =
    request.plan.outline.length > 0
      ? request.plan.outline.join(' → ')
      : '(none)';
  return [
    `Title: ${request.title}`,
    `Template: ${request.template === 'cookbook' ? 'cookbook' : 'leetcode'}`,
    `Duration: ${request.durationSeconds} seconds · Resolution: ${request.videoResolution} · Language: ${request.languageDisplay}`,
    `Video: ${request.videoFileName}`,
    request.notes ? `Creator notes: ${request.notes}` : '',
    '',
    `Outline: ${outline}`,
    'Allowed moments (use these IDs only):',
    moments || '(none)',
    '',
    'Transcript:',
    transcriptLines(request.transcript) || request.transcript.text,
    '',
    'Use the attached frames as visual evidence. Every ingredient/step (cookbook) or step/code block (leetcode) ' +
      'must reference a supplied momentId when visual evidence is involved.',
  ]
    .filter(Boolean)
    .join('\n');
}

async function invokeConverse(options: {
  client: BedrockInvoker;
  modelId: string;
  system: string;
  content: ContentBlock[];
  maxTokens: number;
}): Promise<string> {
  const response = await options.client.send(
    new ConverseCommand({
      modelId: options.modelId,
      system: [{ text: options.system }],
      messages: [{ role: 'user', content: options.content }],
      inferenceConfig: {
        maxTokens: options.maxTokens,
        temperature: 0.2,
        topP: 0.9,
      },
    })
  );
  const blocks = response.output?.message?.content ?? [];
  const text = blocks
    .map((block) => ('text' in block && typeof block.text === 'string' ? block.text : ''))
    .filter(Boolean)
    .join('\n')
    .trim();
  if (!text) {
    throw new Error('Bedrock returned an empty response');
  }
  return text;
}

// ---------------------------------------------------------------------------
// Planner
// ---------------------------------------------------------------------------

export interface Planner {
  plan(input: PlanRequest): Promise<GuidePlan>;
}

export class BedrockPlanner implements Planner {
  constructor(
    private readonly options: {
      client: BedrockInvoker;
      modelId: string;
      maxTokens?: number;
    }
  ) {}

  async plan(input: PlanRequest): Promise<GuidePlan> {
    const fallback = () =>
      fallbackPlan(
        input.durationSeconds,
        input.template,
        Math.min(input.maxMoments, 4)
      );
    try {
      const { system, prompt } = buildPlanPrompt(input);
      const text = await invokeConverse({
        client: this.options.client,
        modelId: this.options.modelId,
        system,
        content: [{ text: prompt }],
        maxTokens: this.options.maxTokens ?? 1200,
      });
      const raw = extractJsonObject(text);
      const plan = normalizePlan(raw, {
        durationSeconds: input.durationSeconds,
        template: input.template,
        maxMoments: input.maxMoments,
      });
      if (!plan || plan.moments.length === 0) {
        throw new Error('no usable moments');
      }
      return plan;
    } catch (error) {
      console.warn(
        `[plan] Bedrock planning failed; using deterministic fallback ` +
          `(${error instanceof Error ? error.message : 'unknown error'})`
      );
      return fallback();
    }
  }
}

// ---------------------------------------------------------------------------
// Multimodal guide generator
// ---------------------------------------------------------------------------

export interface VisionFrame extends ExtractedVideoFrame {
  jpegBytes?: Uint8Array;
}

export interface GenerateRequest extends GenerationRequest {
  frames: VisionFrame[];
  placeholderUrl: string;
  maxFrames?: number;
}

export interface GenerateResult {
  content: GeneratedContent;
  usedFallback: boolean;
  modelId: string;
  errorMessage?: string;
}

export interface GuideGenerator {
  generate(input: GenerateRequest): Promise<GenerateResult>;
}

function buildVisionContent(
  request: GenerateRequest,
  repairNote?: string
): ContentBlock[] {
  const maxFrames = Math.max(1, request.maxFrames ?? 8);
  const prompt = buildGenerationPrompt(request);
  const content: ContentBlock[] = [{ text: prompt }];
  const visionFrames = request.frames.slice(0, maxFrames);
  if (visionFrames.length > 0) {
    content.push({
      text: `Attached frames (${visionFrames.length}):`,
    });
    for (let index = 0; index < visionFrames.length; index += 1) {
      const frame = visionFrames[index];
      if (!frame) continue;
      content.push({
        text: `Frame ${index + 1} — moment ${frame.momentId ?? 'n/a'} at ${frame.time} (${frame.seconds}s)${frame.label ? `: ${frame.label}` : ''}`,
      });
      if (frame.jpegBytes && frame.jpegBytes.byteLength > 0) {
        content.push({
          image: {
            format: 'jpeg',
            source: { bytes: frame.jpegBytes },
          },
        });
      }
    }
  }
  if (repairNote) {
    content.push({
      text: `Your previous response could not be used: ${repairNote}. Return only valid JSON matching the required shape, using supplied momentIds only.`,
    });
  }
  return content;
}

export class BedrockGuideGenerator implements GuideGenerator {
  constructor(
    private readonly options: {
      client: BedrockInvoker;
      modelId: string;
      maxTokens?: number;
    }
  ) {}

  private groundingInput(input: GenerateRequest): GroundingInput {
    return {
      title: input.title,
      template: input.template,
      notes: input.notes,
      durationSeconds: input.durationSeconds,
      videoFileName: input.videoFileName,
      videoResolution: input.videoResolution,
      languageDisplay: input.languageDisplay,
      plan: input.plan,
      frames: input.frames,
      placeholderUrl: input.placeholderUrl,
    };
  }

  private fallbackContent(input: GenerateRequest): GeneratedContent {
    return buildGeneratedContent({
      title: input.title,
      template: input.template,
      notes: input.notes,
      durationSeconds: input.durationSeconds,
      videoFileName: input.videoFileName,
      videoResolution: input.videoResolution,
      languageDisplay: input.languageDisplay,
      frames: input.frames,
      placeholderUrl: input.placeholderUrl,
    });
  }

  async generate(input: GenerateRequest): Promise<GenerateResult> {
    const system = generationSystemPrompt(input.template);
    const maxTokens = this.options.maxTokens ?? 2500;
    let lastError = '';

    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const content = buildVisionContent(
          input,
          attempt === 0 ? undefined : lastError
        );
        const text = await invokeConverse({
          client: this.options.client,
          modelId: this.options.modelId,
          system,
          content,
          maxTokens,
        });
        const parsed = parseModelGuideOutput(text);
        const grounded = buildGroundedContent(
          parsed,
          this.groundingInput(input)
        );
        if (!grounded) {
          throw new Error(
            `missing ${input.template === 'cookbook' ? 'cookbook' : 'leetcode'} section`
          );
        }
        return {
          content: grounded,
          usedFallback: false,
          modelId: this.options.modelId,
        };
      } catch (error) {
        lastError = error instanceof Error ? error.message : 'unknown error';
      }
    }

    console.warn(
      `[generate] Bedrock synthesis failed after repair attempt; using deterministic fallback (${lastError})`
    );
    return {
      content: this.fallbackContent(input),
      usedFallback: true,
      modelId: this.options.modelId,
      errorMessage: lastError,
    };
  }
}
