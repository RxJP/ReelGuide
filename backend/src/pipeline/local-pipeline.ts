import path from 'node:path';
import type { AppConfig } from '../config.js';
import type { GuideRepository } from '../store/types.js';
import type { LocalStorage } from '../storage/local-storage.js';
import {
  STATUS_LABELS,
  TEMPLATE_PLACEHOLDER_FILE,
  type ExtractedVideoFrame,
  type GuidePlan,
  type StoredGuideRecord,
} from '../types.js';
import { sleep } from '../utils.js';
import { buildGeneratedContent } from './content.js';
import { extractFrameJpeg } from './frames.js';
import { fallbackPlan } from './plan.js';

export interface PipelineDeps {
  store: GuideRepository;
  storage: LocalStorage;
  config: AppConfig;
  placeholdersDir: string;
}

export interface StartPipelineOptions {
  baseUrl: string;
  from?: 'uploaded' | 'transcribing';
}

/**
 * Local async pipeline mirroring the AWS Step Functions two-phase flow:
 *
 *   uploaded → transcribing → planning → extracting_frames → generating → completed
 *
 * Transcription uses a deterministic local plan (no external model calls), then
 * real frames are extracted with ffmpeg at the planned timestamps, and the
 * final structured guide is generated from the text context + extracted frames.
 */
export class LocalPipeline {
  constructor(private readonly deps: PipelineDeps) {}

  start(guideId: string, options: StartPipelineOptions): void {
    void this.run(guideId, options).catch((error) => {
      console.error(`[pipeline] Unexpected error for ${guideId}:`, error);
    });
  }

  private async run(
    guideId: string,
    options: StartPipelineOptions
  ): Promise<void> {
    const { store, config } = this.deps;
    const delay = config.pipelineStageDelayMs;
    const from = options.from ?? 'uploaded';

    try {
      if (from === 'uploaded') {
        await sleep(delay);
        if (!(await store.get(guideId))) return;
        await store.update(guideId, {
          status: 'transcribing',
          statusLabel: STATUS_LABELS.transcribing,
        });
      }

      // Phase 0: transcription is complete here (fixture/fallback locally).
      await sleep(delay);
      let guide = await store.get(guideId);
      if (!guide) return;

      // Phase 1: planning pass selects key moments from the timestamped text.
      const plan: GuidePlan = fallbackPlan(
        guide.durationSeconds,
        guide.template
      );
      await store.update(guideId, {
        status: 'planning',
        statusLabel: STATUS_LABELS.planning,
        plan,
      });

      await sleep(delay);
      guide = await store.get(guideId);
      if (!guide) return;

      // Phase 2a: extract frames at the planned moments.
      await store.update(guideId, {
        status: 'extracting_frames',
        statusLabel: STATUS_LABELS.extracting_frames,
      });
      const frames = await this.extractFrames(guide, options.baseUrl, plan);

      await sleep(delay);
      guide = await store.get(guideId);
      if (!guide) return;

      // Phase 2b: synthesize the final guide from plan, transcript context, frames.
      await store.update(guideId, {
        status: 'generating',
        statusLabel: STATUS_LABELS.generating,
      });

      const placeholderFile = TEMPLATE_PLACEHOLDER_FILE[guide.template];
      const placeholderUrl = this.deps.storage.placeholderUrl(
        options.baseUrl,
        placeholderFile
      );
      const generated = buildGeneratedContent({
        title: guide.title,
        template: guide.template,
        notes: guide.notes,
        durationSeconds: guide.durationSeconds,
        videoFileName: guide.videoFileName,
        videoResolution: guide.videoResolution,
        languageDisplay: guide.languageDisplay,
        frames,
        placeholderUrl,
      });

      await sleep(delay);
      const current = await store.get(guideId);
      if (!current) return;

      await store.update(guideId, {
        status: 'completed',
        statusLabel: STATUS_LABELS.completed,
        summary: generated.summary,
        coverImage: frames[0]?.dataUrl || placeholderUrl,
        extractedFrames: frames,
        videoUrl: this.deps.storage.videoUrl(options.baseUrl, guide.id),
        cookbook: generated.cookbook,
        leetcode: generated.leetcode,
        tutorial: generated.tutorial,
        errorMessage: undefined,
      });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Unknown processing error';
      const current = await store.get(guideId);
      if (!current) return;
      await store.update(guideId, {
        status: 'failed',
        statusLabel: STATUS_LABELS.failed,
        errorMessage: message,
      });
    }
  }

  private async extractFrames(
    guide: StoredGuideRecord,
    baseUrl: string,
    plan: GuidePlan
  ): Promise<ExtractedVideoFrame[]> {
    const { storage, placeholdersDir } = this.deps;
    storage.ensureFramesDir(guide.id);
    const fallbackJpeg = path.join(
      placeholdersDir,
      TEMPLATE_PLACEHOLDER_FILE[guide.template]
    );
    const rawPath = storage.rawFilePath(guide.s3Key);
    const frames: ExtractedVideoFrame[] = [];

    for (let index = 0; index < plan.moments.length; index += 1) {
      const moment = plan.moments[index];
      if (!moment) continue;
      const fileName = `frame-${index + 1}.jpg`;
      const outputPath = storage.framePath(guide.id, fileName);
      await extractFrameJpeg({
        videoPath: rawPath,
        outputPath,
        seconds: moment.seconds,
        fallbackJpegPath: fallbackJpeg,
      });
      frames.push({
        time: moment.time,
        seconds: moment.seconds,
        dataUrl: storage.frameUrl(baseUrl, guide.id, fileName),
        momentId: moment.id,
        label: moment.label,
        anchor: index === 0,
      });
    }

    return frames;
  }
}
