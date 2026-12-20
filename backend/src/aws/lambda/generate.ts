import {
  STATUS_LABELS,
  type ExtractedVideoFrame,
  type GuidePlan,
} from '../../types.js';
import type { GuideRepository } from '../../store/types.js';
import type { GuideStorage } from '../../storage/types.js';
import type { GeneratedContent } from '../../pipeline/content.js';
import { fallbackPlan } from '../../pipeline/plan.js';
import {
  BedrockGuideGenerator,
  createBedrockInvoker,
  type GuideGenerator,
  type VisionFrame,
} from '../bedrock.js';
import type { TranscriptResult } from '../transcribe.js';
import {
  createStageRuntime,
  errorMessageOf,
  loadGuideOrThrow,
  placeholderFileFor,
  type BaseStageEvent,
} from '../stage-common.js';

export interface GenerateGuideLambdaEvent extends BaseStageEvent {
  guideId: string;
  transcript?: TranscriptResult;
  plan?: GuidePlan;
  frames?: ExtractedVideoFrame[];
}

export interface GenerateGuideLambdaOutput {
  guideId: string;
  baseUrl?: string;
  generated: GeneratedContent;
  usedFallback: boolean;
}

export interface GenerateGuideHandlerDeps {
  store: GuideRepository;
  storage: GuideStorage;
  generator: GuideGenerator;
  maxFrames: number;
  publicBaseUrl?: string;
}

function frameFileNameFromUrl(url: string): string | undefined {
  if (!url || url.startsWith('data:')) return undefined;
  try {
    const parsed = new URL(url, 'https://assets.local');
    const last = parsed.pathname.split('/').filter(Boolean).pop();
    return last ? decodeURIComponent(last) : undefined;
  } catch {
    return undefined;
  }
}

export function createGenerateGuideHandler(
  loadDeps: () => GenerateGuideHandlerDeps | Promise<GenerateGuideHandlerDeps> = () => {
    const runtime = createStageRuntime();
    const generator = new BedrockGuideGenerator({
      client: createBedrockInvoker(runtime.config.region),
      modelId: runtime.config.bedrockVisionModelId,
      maxTokens: runtime.config.bedrockMaxTokens,
    });
    return {
      store: runtime.store,
      storage: runtime.storage,
      generator,
      maxFrames: Math.min(8, runtime.config.maxExtractFrames),
      publicBaseUrl: runtime.config.publicBaseUrl,
    };
  }
) {
  let depsPromise: Promise<GenerateGuideHandlerDeps> | null = null;

  return async (
    event: GenerateGuideLambdaEvent
  ): Promise<GenerateGuideLambdaOutput> => {
    depsPromise ??= Promise.resolve(loadDeps());
    const deps = await depsPromise;
    try {
      const guide = await loadGuideOrThrow(deps.store, event.guideId);
      if (!event.transcript) {
        throw new Error('Generation stage requires transcript context');
      }
      const plan =
        event.plan ?? guide.plan ?? fallbackPlan(guide.durationSeconds, guide.template);
      const frames = event.frames ?? guide.extractedFrames ?? [];
      const baseUrl = event.baseUrl ?? deps.publicBaseUrl ?? '';

      await deps.store.update(guide.id, {
        status: 'generating',
        statusLabel: STATUS_LABELS.generating,
        errorMessage: undefined,
      });

      const visionFrames: VisionFrame[] = [];
      for (const frame of frames.slice(0, deps.maxFrames)) {
        let jpegBytes: Uint8Array | undefined;
        const fileName = frameFileNameFromUrl(frame.dataUrl);
        if (fileName && deps.storage.getFrameBytes) {
          try {
            jpegBytes = await deps.storage.getFrameBytes(guide.id, fileName);
          } catch (error) {
            console.warn(
              `[generate] Could not load ${fileName} for ${guide.id}; continuing without image (${errorMessageOf(error)})`
            );
          }
        }
        visionFrames.push({ ...frame, ...(jpegBytes ? { jpegBytes } : {}) });
      }

      const placeholderUrl = deps.storage.placeholderUrl(
        baseUrl,
        placeholderFileFor(guide.template)
      );
      const result = await deps.generator.generate({
        title: guide.title,
        template: guide.template,
        notes: guide.notes,
        durationSeconds: guide.durationSeconds,
        videoFileName: guide.videoFileName,
        videoResolution: guide.videoResolution,
        languageDisplay: guide.languageDisplay,
        transcript: event.transcript,
        plan,
        frames: visionFrames,
        placeholderUrl,
        maxFrames: deps.maxFrames,
      });

      await deps.store.update(guide.id, {
        summary: result.content.summary,
        cookbook: result.content.cookbook,
        leetcode: result.content.leetcode,
        tutorial: result.content.tutorial,
        errorMessage: undefined,
      });

      return {
        guideId: guide.id,
        ...(event.baseUrl ? { baseUrl: event.baseUrl } : {}),
        generated: result.content,
        usedFallback: result.usedFallback,
      };
    } catch (error) {
      throw new Error(errorMessageOf(error));
    }
  };
}

export const handler = createGenerateGuideHandler();
