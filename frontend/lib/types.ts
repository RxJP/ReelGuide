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
  dataUrl: string;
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
  cookbook?: CookbookGuideContent;
  leetcode?: LeetCodeGuideContent;
  tutorial?: TutorialGuideContent;
  /** Presigned S3 (or local asset) URL for the playable video. */
  videoUrl?: string;
  /** Owner user ID (used for ownership-aware controls). */
  ownerId?: string;
  /** ISO timestamp of creation. */
  createdAt?: string;
}

export type ExploreCategoryFilter = 'all' | GuideCategory;

export interface GuideListResponse {
  items: GuideRecord[];
}

export interface PresignUploadPayload {
  fileName: string;
  contentType: 'video/mp4' | 'video/quicktime' | 'video/webm';
  fileSizeBytes: number;
}

export interface PresignUploadResponse {
  uploadUrl: string;
  s3Key: string;
  guideId: string;
}

export interface CreateGuidePayload {
  guideId: string;
  s3Key: string;
  title: string;
  template: GuideTemplate;
  language: NarrationLanguage;
  notes?: string;
  isPublic?: boolean;
  videoFileName?: string;
  videoFileSizeLabel?: string;
  videoResolution?: string;
  duration?: string;
  durationSeconds?: number;
}

export interface VisibilityResponse {
  id: string;
  isPublic: boolean;
}

export interface RetryGuideResponse {
  id: string;
  status: GuideStatus;
  statusLabel: string;
}
