import { z } from 'zod';
import type { GuideMoment, GuidePlan, GuideTemplate } from '../types.js';
import { formatSecondsToMMSS } from '../utils.js';

/** Default planning fractions for the deterministic fallback plan. */
export const FALLBACK_PLAN_FRACTIONS = [0.12, 0.36, 0.62, 0.85] as const;

export const DEFAULT_MAX_PLAN_MOMENTS = 8;

export const planResponseSchema = z.object({
  outline: z.array(z.string().max(200)).max(20).optional(),
  moments: z
    .array(
      z.object({
        id: z.string().trim().min(1).max(32).optional(),
        seconds: z.number().finite(),
        label: z.string().trim().min(1).max(160),
        looksFor: z.string().trim().max(240).optional(),
      })
    )
    .max(64),
});

export type PlanResponse = z.infer<typeof planResponseSchema>;

function clampSeconds(seconds: number, durationSeconds: number): number {
  const max = Math.max(0, durationSeconds - 0.2);
  const clamped = Math.max(0, Math.min(max, seconds));
  return Math.round(clamped * 100) / 100;
}

function defaultOutline(template: GuideTemplate): string[] {
  switch (template) {
    case 'cookbook':
      return ['Prep & mise en place', 'Main build', 'Finish & plate'];
    case 'leetcode':
      return ['Problem & constraints', 'Approach & invariant', 'Code & complexity'];
    case 'tutorial':
      return ['Overview & setup', 'Core walkthrough', 'Review & next steps'];
  }
}

function fallbackLabels(
  template: GuideTemplate
): Array<{ label: string; looksFor: string }> {
  switch (template) {
    case 'cookbook':
      return [
        {
          label: 'Ingredients & prep',
          looksFor: 'measured ingredients, chopped aromatics, tools',
        },
        {
          label: 'Aromatics & base',
          looksFor: 'pan heat, sizzling aromatics, primary ingredient added',
        },
        {
          label: 'Simmer & seasoning',
          looksFor: 'simmering liquid, sauce reduction, seasoning',
        },
        {
          label: 'Plating & finish',
          looksFor: 'final plating, garnish, plated dish',
        },
      ];
    case 'leetcode':
      return [
        {
          label: 'Problem statement',
          looksFor: 'problem prompt, input/output examples, constraints',
        },
        {
          label: 'Approach & invariant',
          looksFor: 'diagram, pointers, state tracking explanation',
        },
        {
          label: 'Code walkthrough',
          looksFor: 'code editor, loop invariant, key implementation lines',
        },
        {
          label: 'Complexity & edge cases',
          looksFor: 'big-O notes, test cases, edge cases',
        },
      ];
    case 'tutorial':
      return [
        {
          label: 'Overview & setup',
          looksFor: 'materials, tools, setup, or goal of the tutorial',
        },
        {
          label: 'Core walkthrough',
          looksFor: 'main demonstration, key actions, and visual examples',
        },
        {
          label: 'Key detail',
          looksFor: 'important close-up, technique, or step being demonstrated',
        },
        {
          label: 'Wrap-up & tips',
          looksFor: 'final result, summary, tips, or next steps',
        },
      ];
  }
}

/** Deterministic ground-truth plan when no model output is available. */
export function fallbackPlan(
  durationSeconds: number,
  template: GuideTemplate,
  maxMoments: number = FALLBACK_PLAN_FRACTIONS.length
): GuidePlan {
  const duration = Math.max(1, durationSeconds);
  const labels = fallbackLabels(template);
  const count = Math.max(
    1,
    Math.min(maxMoments, FALLBACK_PLAN_FRACTIONS.length)
  );
  const moments: GuideMoment[] = [];

  for (let index = 0; index < FALLBACK_PLAN_FRACTIONS.length; index += 1) {
    if (moments.length >= count) break;
    const fraction = FALLBACK_PLAN_FRACTIONS[index] ?? 0.5;
    const seconds = clampSeconds(duration * fraction, duration);
    const copy = labels[index] ?? {
      label: `Moment ${index + 1}`,
      looksFor: 'key visual change',
    };
    moments.push({
      id: `m${index + 1}`,
      seconds,
      time: formatSecondsToMMSS(Math.floor(seconds)),
      label: copy.label,
      looksFor: copy.looksFor,
    });
  }

  return { outline: defaultOutline(template), moments };
}

export interface NormalizePlanOptions {
  durationSeconds: number;
  template: GuideTemplate;
  maxMoments?: number;
  minSpacingSeconds?: number;
}

/**
 * Validates and normalizes LLM plan output:
 * clamps timestamps into the clip, sorts, enforces spacing, dedupes IDs, caps
 * moment count, and returns null when no usable moments remain.
 */
export function normalizePlan(
  raw: unknown,
  options: NormalizePlanOptions
): GuidePlan | null {
  const parsed = planResponseSchema.safeParse(raw);
  if (!parsed.success) return null;

  const duration = Math.max(1, options.durationSeconds);
  const maxMoments = Math.max(
    1,
    options.maxMoments ?? DEFAULT_MAX_PLAN_MOMENTS
  );
  const minSpacing =
    options.minSpacingSeconds ??
    Math.max(0.25, Math.min(5, duration / (maxMoments * 8)));

  const candidates = parsed.data.moments
    .map((moment) => ({
      ...moment,
      seconds: clampSeconds(moment.seconds, duration),
    }))
    .sort((a, b) => a.seconds - b.seconds);

  const selected: Array<{
    id?: string;
    seconds: number;
    label: string;
    looksFor?: string;
  }> = [];
  for (const candidate of candidates) {
    const previous = selected[selected.length - 1];
    if (previous && candidate.seconds - previous.seconds < minSpacing) {
      continue;
    }
    selected.push(candidate);
    if (selected.length >= maxMoments) break;
  }

  if (selected.length === 0) return null;

  const usedIds = new Set<string>();
  const moments: GuideMoment[] = selected.map((moment, index) => {
    const baseId =
      moment.id
        ?.replace(/[^A-Za-z0-9_-]/g, '_')
        .slice(0, 32) || `m${index + 1}`;
    let id = baseId;
    let suffix = 2;
    while (usedIds.has(id)) {
      id = `${baseId.slice(0, 28)}_${suffix}`;
      suffix += 1;
    }
    usedIds.add(id);

    const looksFor = moment.looksFor?.trim();
    return {
      id,
      seconds: moment.seconds,
      time: formatSecondsToMMSS(Math.floor(moment.seconds)),
      label: moment.label.trim(),
      ...(looksFor ? { looksFor } : {}),
    };
  });

  const outline = (parsed.data.outline ?? [])
    .map((item) => item.trim())
    .filter(Boolean)
    .slice(0, 12);

  return {
    outline: outline.length > 0 ? outline : defaultOutline(options.template),
    moments,
  };
}

/** Extracts a JSON object from raw model text (handles fenced code blocks). */
export function extractJsonObject(text: string): unknown {
  const trimmed = text.trim();
  const withoutFence = trimmed
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  try {
    return JSON.parse(withoutFence);
  } catch {
    // Fall through to locating the first balanced-looking object.
  }
  const start = withoutFence.indexOf('{');
  const end = withoutFence.lastIndexOf('}');
  if (start === -1 || end <= start) {
    throw new Error('Model response did not contain a JSON object');
  }
  return JSON.parse(withoutFence.slice(start, end + 1));
}
