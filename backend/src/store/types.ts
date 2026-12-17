import type { StoredGuideRecord } from '../types.js';

export interface StartPipelineOptions {
  baseUrl: string;
  from?: 'uploaded' | 'transcribing';
}

export interface PipelineRunner {
  start(guideId: string, options: StartPipelineOptions): void | Promise<void>;
}

export interface GuideRepository {
  list(): Promise<StoredGuideRecord[]>;
  get(id: string): Promise<StoredGuideRecord | undefined>;
  create(guide: StoredGuideRecord): Promise<void>;
  update(
    id: string,
    patch: Partial<StoredGuideRecord>
  ): Promise<StoredGuideRecord | undefined>;
  delete(id: string): Promise<boolean>;
  /** Marks non-terminal guides as failed after a server restart. */
  recoverInterrupted(): Promise<number>;
}
