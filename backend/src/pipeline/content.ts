import type {
  CookbookGuideContent,
  CookbookIngredient,
  CookbookStep,
  ExtractedVideoFrame,
  GuideTemplate,
  LeetCodeGuideContent,
  LeetCodeStep,
  TutorialGuideContent,
  TutorialNote,
  TutorialStep,
} from '../types.js';
import { clamp, formatSecondsToMMSS } from '../utils.js';

export interface ContentInput {
  title: string;
  template: GuideTemplate;
  notes?: string;
  durationSeconds: number;
  videoFileName: string;
  videoResolution: string;
  languageDisplay: string;
  frames: ExtractedVideoFrame[];
  placeholderUrl: string;
}

export interface GeneratedContent {
  summary: string;
  cookbook?: CookbookGuideContent;
  leetcode?: LeetCodeGuideContent;
  tutorial?: TutorialGuideContent;
}

const FRAME_FRACTIONS = [0.12, 0.36, 0.62, 0.85];

function fallbackSeconds(idx: number, durationSeconds: number): number {
  const duration = Math.max(1, durationSeconds);
  const fraction =
    FRAME_FRACTIONS[Math.min(idx, FRAME_FRACTIONS.length - 1)] ?? 0.5;
  return Math.max(0, Math.round(duration * fraction));
}

function frameUrlAt(input: ContentInput, idx: number): string {
  return input.frames[idx]?.dataUrl || input.placeholderUrl;
}

function timeAt(input: ContentInput, idx: number): string {
  return (
    input.frames[idx]?.time ||
    formatSecondsToMMSS(fallbackSeconds(idx, input.durationSeconds))
  );
}

function secAt(input: ContentInput, idx: number): number {
  return (
    input.frames[idx]?.seconds ??
    fallbackSeconds(idx, input.durationSeconds)
  );
}

function progressAt(seconds: number, durationSeconds: number): number {
  return clamp(
    Math.round((seconds / Math.max(1, durationSeconds)) * 100),
    2,
    100
  );
}

/**
 * Deterministic placeholder guide generator for local development.
 * This is the seam where the Amazon Bedrock structured generation will plug in.
 */
export function buildGeneratedContent(input: ContentInput): GeneratedContent {
  const cleanTitle = input.title.trim() || 'Untitled Walkthrough';

  if (input.template === 'cookbook') {
    const summary =
      input.notes?.trim() ||
      `Extracted from ${input.videoFileName} — timestamped ingredients, culinary prep stages, and chef margin notes.`;
    const contentSummary =
      input.notes?.trim() ||
      `Distilled from your uploaded clip (${input.videoFileName}) with extracted video frames synced to every ingredient and kitchen stage.`;

    const words = cleanTitle.split(/\s+/).filter(Boolean);
    const splitIdx = Math.max(1, Math.floor(words.length / 2));
    const headlinePrefix = words.slice(0, splitIdx).join(' ') || cleanTitle;
    const headlineItalic = words.slice(splitIdx).join(' ') || 'Edition';

    const ingredients: CookbookIngredient[] = [
      {
        quantity: '2',
        unit: 'tbsp',
        name: 'Neutral cooking oil & aromatics',
        note: 'Prepped at the opening mise en place',
        seekTime: timeAt(input, 0),
        seekSeconds: secAt(input, 0),
        chapter: '01 · Prep & Aromatics',
        frameUrl: frameUrlAt(input, 0),
        progressPct: progressAt(secAt(input, 0), input.durationSeconds),
      },
      {
        quantity: '500',
        unit: 'g',
        name: 'Primary protein or base produce',
        note: 'Trimmed and portioned evenly',
        seekTime: timeAt(input, 1),
        seekSeconds: secAt(input, 1),
        chapter: '02 · Main Build',
        frameUrl: frameUrlAt(input, 1),
        progressPct: progressAt(secAt(input, 1), input.durationSeconds),
      },
      {
        quantity: '120',
        unit: 'ml',
        name: 'Simmering glaze / seasoning reduction',
        note: 'Balanced before final plating',
        seekTime: timeAt(input, 2),
        seekSeconds: secAt(input, 2),
        chapter: '03 · Reduction & Finish',
        frameUrl: frameUrlAt(input, 2),
        progressPct: progressAt(secAt(input, 2), input.durationSeconds),
      },
      {
        quantity: '1',
        unit: 'handful',
        name: 'Fresh herb garnish',
        note: 'Added right before serving',
        seekTime: timeAt(input, 3),
        seekSeconds: secAt(input, 3),
        chapter: '04 · Plating',
        frameUrl: frameUrlAt(input, 3),
        progressPct: progressAt(secAt(input, 3), input.durationSeconds),
      },
    ];

    const steps: CookbookStep[] = [
      {
        stepNumber: '01',
        sectionTag: 'Preparation',
        title: 'Mise en place & opening aromatic base',
        description:
          'Gather measured ingredients and warm the cooking vessel before building the aromatic foundation shown in the opening segment.',
        seekTime: timeAt(input, 0),
        seekSeconds: secAt(input, 0),
        chapter: '01 · Prep & Aromatics',
        frameUrl: frameUrlAt(input, 0),
        progressPct: progressAt(secAt(input, 0), input.durationSeconds),
        layout: 'text-left',
      },
      {
        stepNumber: '02',
        sectionTag: 'Technique',
        title: 'Heat control & primary build',
        description:
          'Monitor texture and color cues closely during the core cooking phase, adjusting flame height to preserve moisture and caramelized edges.',
        seekTime: timeAt(input, 1),
        seekSeconds: secAt(input, 1),
        chapter: '02 · Main Build',
        frameUrl: frameUrlAt(input, 1),
        progressPct: progressAt(secAt(input, 1), input.durationSeconds),
        layout: 'frame-left',
      },
      {
        stepNumber: '03',
        sectionTag: 'Plating',
        title: 'Finish, taste & serve warm',
        description:
          'Fold in the finishing seasoning, plate immediately with fresh herbs, and serve while textures are at their peak.',
        seekTime: timeAt(input, 2),
        seekSeconds: secAt(input, 2),
        chapter: '03 · Final Assembly',
        frameUrl: frameUrlAt(input, 2),
        progressPct: progressAt(secAt(input, 2), input.durationSeconds),
        layout: 'full-plate',
      },
    ];

    return {
      summary,
      cookbook: {
        editionNumber: 'Cookbook Edition · Studio Draft',
        plateLabel: 'Plate 01',
        kicker: 'Uploaded Reel / Kitchen Edition',
        headlinePrefix,
        headlineItalic,
        summary: contentSummary,
        prepTime: '20 mins',
        cookTime: formatSecondsToMMSS(input.durationSeconds),
        servings: '4 servings',
        yieldNote: 'Structured from video narration',
        keyComponentNote:
          'Every ingredient and step links directly back to the exact timestamp in your uploaded clip.',
        keyComponentFrameUrl: frameUrlAt(input, 1),
        ingredients,
        steps,
        chefQuote:
          '“Prep your aromatics before heating the pan—timing moves quickly once the reduction hits temperature.”',
        chefNotes: [
          {
            label: 'Video Source',
            tone: 'cream',
            text: `Generated from ${input.videoFileName} (${input.videoResolution}, ${input.languageDisplay}).`,
          },
          {
            label: 'Serving Tip',
            tone: 'pink',
            text: 'Warm serving plates ahead of time so the finishing glaze stays glossy at the table.',
          },
        ],
      },
    };
  }

  if (input.template === 'tutorial') {
    const summary =
      input.notes?.trim() ||
      `Extracted from ${input.videoFileName} — clear overview, key takeaways, timestamped walkthrough steps, and practical tips.`;
    const contentSummary =
      input.notes?.trim() ||
      `Distilled from your uploaded clip (${input.videoFileName}) with extracted frames synced to every step and practical note.`;

    const words = cleanTitle.split(/\s+/).filter(Boolean);
    const splitIdx = Math.max(1, Math.floor(words.length / 2));
    const headlinePrefix = words.slice(0, splitIdx).join(' ') || cleanTitle;
    const headlineItalic = words.slice(splitIdx).join(' ') || 'Walkthrough';

    const steps: TutorialStep[] = [
      {
        stepNumber: '01',
        sectionTag: 'Getting Started',
        title: 'Understand the goal & set up',
        description:
          'Clarify the outcome of the walkthrough, gather the materials or tools you need, and prepare your workspace before starting the main demonstration.',
        seekTime: timeAt(input, 0),
        seekSeconds: secAt(input, 0),
        chapter: '01 · Overview & Setup',
        frameUrl: frameUrlAt(input, 0),
        progressPct: progressAt(secAt(input, 0), input.durationSeconds),
      },
      {
        stepNumber: '02',
        sectionTag: 'Core Walkthrough',
        title: 'Follow the main demonstration',
        description:
          'Work through the central technique one action at a time. Pause at the linked frame to compare your progress and catch important details before continuing.',
        seekTime: timeAt(input, 1),
        seekSeconds: secAt(input, 1),
        chapter: '02 · Core Walkthrough',
        frameUrl: frameUrlAt(input, 1),
        progressPct: progressAt(secAt(input, 1), input.durationSeconds),
      },
      {
        stepNumber: '03',
        sectionTag: 'Wrap-up',
        title: 'Review, refine & apply',
        description:
          'Check your result against the walkthrough, note any adjustments you made, and think about how to apply the same approach to your own project.',
        seekTime: timeAt(input, 2),
        seekSeconds: secAt(input, 2),
        chapter: '03 · Review & Next Steps',
        frameUrl: frameUrlAt(input, 2),
        progressPct: progressAt(secAt(input, 2), input.durationSeconds),
      },
    ];

    const notes: TutorialNote[] = [
      {
        label: 'Video Source',
        tone: 'cream',
        text: `Generated from ${input.videoFileName} (${input.videoResolution}, ${input.languageDisplay}).`,
      },
      {
        label: 'Practical Tip',
        tone: 'pink',
        text: 'Pause after each step and compare your work with the linked frame before moving on.',
      },
    ];

    const tutorial: TutorialGuideContent = {
      editionNumber: 'Field Guide Edition · Studio Draft',
      kicker: 'Uploaded Reel / General Tutorial',
      headlinePrefix,
      headlineItalic,
      summary: contentSummary,
      estimatedTime: formatSecondsToMMSS(input.durationSeconds),
      level: 'All levels',
      keyTakeaways: [
        'Follow the walkthrough in order and pause at each timestamped step to try it yourself.',
        'Use the linked frames as visual checkpoints before moving to the next stage.',
        input.notes?.trim() ||
          `Adapt the core approach from ${cleanTitle} to your own project or context.`,
      ],
      steps,
      tipQuote:
        '“Pause at each step, compare your result with the linked frame, and note any adjustments before moving on.”',
      notes,
    };

    return { summary, tutorial };
  }

  const summary =
    input.notes?.trim() ||
    `Extracted from ${input.videoFileName} — structured problem statement, algorithm intuition, extracted code, and complexity analysis.`;

  const steps: LeetCodeStep[] = [
    {
      stepNumber: '01',
      title: 'Establish baseline & bottleneck',
      description:
        'Inspect the naive nested approach to pinpoint which repeated work can be eliminated with state tracking.',
      seekTime: timeAt(input, 0),
      seekSeconds: secAt(input, 0),
      frameUrl: frameUrlAt(input, 0),
      progressPct: progressAt(secAt(input, 0), input.durationSeconds),
    },
    {
      stepNumber: '02',
      title: 'Single-pass invariant & state update',
      description:
        'Maintain the core data structure while advancing pointers cleanly and checking edge boundaries before updating state.',
      seekTime: timeAt(input, 1),
      seekSeconds: secAt(input, 1),
      frameUrl: frameUrlAt(input, 1),
      progressPct: progressAt(secAt(input, 1), input.durationSeconds),
    },
  ];

  const leetcode: LeetCodeGuideContent = {
    difficulty: 'Medium',
    topicTag: 'Algorithms & Data Structures',
    languageLabel: 'Python 3',
    problemNumberTitle: cleanTitle,
    problemStatement:
      input.notes?.trim() ||
      `Walkthrough extracted from ${input.videoFileName}. Given input constraints, identify an optimal linear or logarithmic strategy that avoids redundant scans.`,
    approachSummary:
      'Replace nested brute-force comparisons with an auxiliary lookup structure or sliding window that preserves state in a single pass.',
    keyInsight:
      'Track previously visited invariants as you iterate so every step performs O(1) amortized work.',
    timeComplexity: 'O(n)',
    spaceComplexity: 'O(n)',
    steps,
    codeFileName: 'solution.py',
    codeTimestamp: timeAt(input, 2),
    codeSnippet: `def solve(items: list[int], target: int) -> int:
    state = {}
    best = 0
    for idx, val in enumerate(items):
        complement = target - val
        if complement in state:
            best = max(best, idx - state[complement])
        state.setdefault(val, idx)
    return best`,
    edgeCases: [
      'Empty or single-element input arrays.',
      'Duplicate values and negative integers.',
    ],
    pitfalls: [
      'Updating state before checking the current element condition.',
      'Mutating input collections in place when callers expect purity.',
    ],
  };

  return { summary, leetcode };
}
