import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  STATUS_LABELS,
  type ExtractedVideoFrame,
  type GuidePlan,
} from '../../types.js';
import type { GuideRepository } from '../../store/types.js';
import type { GuideStorage } from '../../storage/types.js';
import { extractFrameJpeg } from '../../pipeline/frames.js';
import { fallbackPlan } from '../../pipeline/plan.js';
import type { TranscriptResult } from '../transcribe.js';
import {
  createStageRuntime,
  defaultPlaceholderDir,
  errorMessageOf,
  loadGuideOrThrow,
  placeholderFileFor,
  type BaseStageEvent,
} from '../stage-common.js';

export interface ExtractFramesLambdaEvent extends BaseStageEvent {
  guideId: string;
  transcript?: TranscriptResult;
  plan?: GuidePlan;
}

export interface ExtractFramesLambdaOutput {
  guideId: string;
  baseUrl?: string;
  transcript?: TranscriptResult;
  plan: GuidePlan;
  frames: ExtractedVideoFrame[];
  coverUrl: string;
  videoUrl: string;
}

export interface ExtractFramesHandlerDeps {
  store: GuideRepository;
  storage: GuideStorage;
  maxFrames: number;
  placeholderDir?: string;
}

async function resolveFallbackJpeg(
  storage: GuideStorage,
  placeholderDir: string,
  fileName: string,
  tempDir: string
): Promise<string> {
  const candidate = path.join(placeholderDir, fileName);
  if (existsSync(candidate)) return candidate;
  if (storage.getPlaceholderBytes) {
    const bytes = await storage.getPlaceholderBytes(fileName);
    const target = path.join(tempDir, `fallback-${fileName}`);
    await writeFile(target, bytes);
    return target;
  }
  throw new Error(
    `Placeholder ${fileName} is unavailable locally and in the assets bucket`
  );
}

/**
 * FFmpeg container handler: downloads the raw upload, extracts one frame per
 * planned moment plus a cover/anchor frame, uploads JPEGs, and copies the
 * playable video into the CDN bucket.
 */
export function createExtractFramesHandler(
  loadDeps: () => ExtractFramesHandlerDeps | Promise<ExtractFramesHandlerDeps> = () => {
    const runtime = createStageRuntime();
    return {
      store: runtime.store,
      storage: runtime.storage,
      maxFrames: runtime.config.maxExtractFrames,
      placeholderDir: defaultPlaceholderDir(),
    };
  }
) {
  let depsPromise: Promise<ExtractFramesHandlerDeps> | null = null;

  return async (
    event: ExtractFramesLambdaEvent
  ): Promise<ExtractFramesLambdaOutput> => {
    depsPromise ??= Promise.resolve(loadDeps());
    const deps = await depsPromise;
    const tempDir = await mkdtemp(path.join(tmpdir(), 'reelguide-extract-'));
    try {
      const guide = await loadGuideOrThrow(deps.store, event.guideId);
      const { storage } = deps;
      if (
        !storage.getRawBytes ||
        !storage.putFrame ||
        !storage.putVideoFromRaw
      ) {
        throw new Error('Extract-frames stage requires S3 storage methods');
      }

      await deps.store.update(guide.id, {
        status: 'extracting_frames',
        statusLabel: STATUS_LABELS.extracting_frames,
        errorMessage: undefined,
      });

      const requestedPlan =
        event.plan ?? guide.plan ?? fallbackPlan(guide.durationSeconds, guide.template);
      const maxMoments = Math.max(1, deps.maxFrames - 1);
      const plan: GuidePlan = {
        outline: requestedPlan.outline,
        moments: requestedPlan.moments.slice(0, maxMoments),
      };
      if (plan.moments.length === 0) {
        plan.moments = fallbackPlan(guide.durationSeconds, guide.template, 1).moments;
      }

      // Materialize raw upload for ffmpeg extraction.
      const rawBytes = await storage.getRawBytes(guide.s3Key);
      const rawExt = path.extname(guide.videoFileName) || '.mp4';
      const rawPath = path.join(tempDir, `raw${rawExt}`);
      await writeFile(rawPath, rawBytes);

      const placeholderFile = placeholderFileFor(guide.template);
      const fallbackJpeg = await resolveFallbackJpeg(
        storage,
        deps.placeholderDir ?? defaultPlaceholderDir(),
        placeholderFile,
        tempDir
      );
      const baseUrl = event.baseUrl ?? '';

      const frames: ExtractedVideoFrame[] = [];
      for (let index = 0; index < plan.moments.length; index += 1) {
        const moment = plan.moments[index];
        if (!moment) continue;
        const fileName = `frame-${index + 1}.jpg`;
        const outputPath = path.join(tempDir, fileName);
        await extractFrameJpeg({
          videoPath: rawPath,
          outputPath,
          seconds: moment.seconds,
          fallbackJpegPath: fallbackJpeg,
        });
        const jpeg = await readFile(outputPath);
        await storage.putFrame(guide.id, fileName, new Uint8Array(jpeg));
        frames.push({
          time: moment.time,
          seconds: moment.seconds,
          dataUrl: storage.frameUrl(baseUrl, guide.id, fileName),
          momentId: moment.id,
          label: moment.label,
          anchor: index === 0,
        });
      }

      // Always extract an explicit cover/anchor frame in addition to moments.
      const coverSeconds = Math.round(
        Math.max(
          0,
          Math.min(
            Math.max(0, guide.durationSeconds - 0.2),
            Math.min(0.5, guide.durationSeconds * 0.05)
          )
        ) * 100
      ) / 100;
      const coverPath = path.join(tempDir, 'cover.jpg');
      await extractFrameJpeg({
        videoPath: rawPath,
        outputPath: coverPath,
        seconds: coverSeconds,
        fallbackJpegPath: fallbackJpeg,
      });
      const coverBytes = await readFile(coverPath);
      await storage.putFrame(guide.id, 'cover.jpg', new Uint8Array(coverBytes));
      const coverUrl = storage.frameUrl(baseUrl, guide.id, 'cover.jpg');

      await storage.putVideoFromRaw(guide.s3Key, guide.id);
      const videoUrl = storage.videoUrl(baseUrl, guide.id);

      await deps.store.update(guide.id, {
        plan,
        extractedFrames: frames,
        coverImage: coverUrl,
        videoUrl,
        errorMessage: undefined,
      });

      return {
        guideId: guide.id,
        ...(event.baseUrl ? { baseUrl: event.baseUrl } : {}),
        ...(event.transcript ? { transcript: event.transcript } : {}),
        plan,
        frames,
        coverUrl,
        videoUrl,
      };
    } catch (error) {
      throw new Error(errorMessageOf(error));
    } finally {
      await rm(tempDir, { recursive: true, force: true }).catch(() => {});
    }
  };
}

export const handler = createExtractFramesHandler();
