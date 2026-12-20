export type GuideTemplate = 'cookbook' | 'leetcode' | 'tutorial';
export type GuideCategory = 'cooking' | 'programming' | 'general';
export type GuideStatus =
  | 'completed'
  | 'extracting_frames'
  | 'generating'
  | 'planning'
  | 'transcribing'
  | 'uploaded'
  | 'failed';

export type GuideFilterGroup = 'all' | 'completed' | 'processing' | 'failed';

export type NarrationLanguage = 'en-US' | 'en-IN' | 'hi-IN';

export interface CookbookIngredient {
  quantity: string;
  unit: string;
  name: string;
  note: string;
  seekTime: string;
  seekSeconds: number;
  chapter: string;
  frameUrl: string;
  progressPct: number;
}

export interface CookbookStep {
  stepNumber: string;
  sectionTag: string;
  title: string;
  description: string;
  seekTime: string;
  seekSeconds: number;
  chapter: string;
  frameUrl: string;
  progressPct: number;
  layout: 'text-left' | 'frame-left' | 'full-plate';
}

export interface CookbookChefNote {
  label: string;
  tone: 'cream' | 'pink';
  text: string;
}

export interface CookbookGuideContent {
  editionNumber: string;
  plateLabel: string;
  kicker: string;
  headlinePrefix: string;
  headlineItalic: string;
  summary: string;
  prepTime: string;
  cookTime: string;
  servings: string;
  yieldNote: string;
  keyComponentNote: string;
  keyComponentFrameUrl: string;
  ingredients: CookbookIngredient[];
  steps: CookbookStep[];
  chefQuote: string;
  chefNotes: CookbookChefNote[];
}

export interface LeetCodeStep {
  stepNumber: string;
  title: string;
  description: string;
  seekTime: string;
  seekSeconds: number;
  frameUrl: string;
  progressPct: number;
}

export interface LeetCodeGuideContent {
  difficulty: 'Easy' | 'Medium' | 'Hard';
  topicTag: string;
  languageLabel: string;
  problemNumberTitle: string;
  problemStatement: string;
  approachSummary: string;
  keyInsight: string;
  timeComplexity: string;
  spaceComplexity: string;
  steps: LeetCodeStep[];
  codeFileName: string;
  codeTimestamp: string;
  codeSnippet: string;
  edgeCases: string[];
  pitfalls: string[];
}

export interface TutorialStep {
  stepNumber: string;
  sectionTag: string;
  title: string;
  description: string;
  seekTime: string;
  seekSeconds: number;
  chapter: string;
  frameUrl: string;
  progressPct: number;
}

export interface TutorialNote {
  label: string;
  tone: 'cream' | 'pink';
  text: string;
}

export interface TutorialGuideContent {
  editionNumber: string;
  kicker: string;
  headlinePrefix: string;
  headlineItalic: string;
  summary: string;
  estimatedTime: string;
  level: string;
  keyTakeaways: string[];
  steps: TutorialStep[];
  tipQuote: string;
  notes: TutorialNote[];
}

export interface ExtractedVideoFrame {
  time: string;
  seconds: number;
  /** Frame URL (or data URL for legacy seed guides). */
  dataUrl: string;
  /** Planned moment this frame was extracted for (newer two-phase pipeline). */
  momentId?: string;
  label?: string;
  /** True for automatically chosen cover/anchor frames. */
  anchor?: boolean;
}

/** A key moment selected by the planning pass. */
export interface GuideMoment {
  id: string;
  seconds: number;
  time: string;
  label: string;
  looksFor?: string;
}

export interface GuidePlan {
  outline: string[];
  moments: GuideMoment[];
}

export interface GuideRecord {
  id: string;
  title: string;
  summary: string;
  template: GuideTemplate;
  category: GuideCategory;
  status: GuideStatus;
  statusLabel: string;
  isPublic: boolean;
  duration: string;
  durationSeconds: number;
  createdAtLabel: string;
  uploadedAgoLabel?: string;
  errorMessage?: string;
  coverImage: string;
  exploreAspect?: '3/4' | '4/3' | 'video';
  exploreCardTone?: 'default' | 'butter' | 'pink' | 'espresso' | 'cream-low';
  myGuidesTone?: 'default' | 'butter' | 'cream-low';
  language: NarrationLanguage;
  languageDisplay: string;
  videoFileName: string;
  videoFileSizeLabel: string;
  videoResolution: string;
  extractedFrames?: ExtractedVideoFrame[];
  /** Planning-pass output used to extract frames and ground the final guide. */
  plan?: GuidePlan;
  cookbook?: CookbookGuideContent;
  leetcode?: LeetCodeGuideContent;
  tutorial?: TutorialGuideContent;
  /** Presigned S3 (or local asset) URL for the playable video. */
  videoUrl?: string;
  /** Owner user ID (added for backend access control). */
  ownerId?: string;
  /** ISO timestamp of creation (added for backend sorting). */
  createdAt?: string;
}

/** Internal stored record; `s3Key` and `notes` are never returned by the API. */
export interface StoredGuideRecord extends GuideRecord {
  ownerId: string;
  createdAt: string;
  s3Key: string;
  notes?: string;
}

export function toApiGuide(stored: StoredGuideRecord): GuideRecord {
  const { s3Key: _s3Key, notes: _notes, ...record } = stored;
  return record;
}

export const TEMPLATE_CATEGORY: Record<GuideTemplate, GuideCategory> = {
  cookbook: 'cooking',
  leetcode: 'programming',
  tutorial: 'general',
};

export const TEMPLATE_PLACEHOLDER_FILE: Record<GuideTemplate, string> = {
  cookbook: 'cookbook.jpg',
  leetcode: 'leetcode.jpg',
  tutorial: 'tutorial.jpg',
};

export const STATUS_LABELS: Record<GuideStatus, string> = {
  uploaded: 'Uploaded',
  transcribing: 'Transcribing',
  planning: 'Planning Moments',
  extracting_frames: 'Extracting Frames',
  generating: 'Generating',
  completed: 'Completed',
  failed: 'Failed',
};

export const LANGUAGE_LABELS: Record<NarrationLanguage, string> = {
  'en-US': 'English (US)',
  'en-IN': 'English (India)',
  'hi-IN': 'Hindi (India)',
};

export const ACTIVE_STATUSES: GuideStatus[] = [
  'uploaded',
  'transcribing',
  'planning',
  'extracting_frames',
  'generating',
];
