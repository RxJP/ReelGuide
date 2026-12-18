import { STATUS_LABELS } from '../../types.js';
import type { GuideRepository } from '../../store/types.js';
import type { Transcriber, TranscriptResult } from '../transcribe.js';
import {
  createStageRuntime,
  errorMessageOf,
  loadGuideOrThrow,
  type BaseStageEvent,
} from '../stage-common.js';

export interface TranscribeLambdaEvent extends BaseStageEvent {
  guideId: string;
}

export interface TranscribeLambdaOutput {
  guideId: string;
  baseUrl?: string;
  transcript: TranscriptResult;
}

export interface TranscribeHandlerDeps {
  store: GuideRepository;
  transcriber: Transcriber;
  /** Optional rawBucket/region config for default factory. */
  config?: {
    transcribeProvider?: 'aws' | 'fixture';
    region?: string;
    rawBucket?: string;
    transcribePollIntervalMs?: number;
    transcribeMaxPolls?: number;
  };
}

export function createTranscribeHandler(
  loadDeps: () => TranscribeHandlerDeps | Promise<TranscribeHandlerDeps> = async () => {
    const runtime = createStageRuntime();
    const { createTranscriber } = await import('../transcribe.js');
    return {
      store: runtime.store,
      transcriber: createTranscriber({
        provider: runtime.config.transcribeProvider,
        region: runtime.config.region,
        rawBucket: runtime.config.rawBucket,
        pollIntervalMs: runtime.config.transcribePollIntervalMs,
        maxPolls: runtime.config.transcribeMaxPolls,
      }),
      config: runtime.config,
    };
  }
) {
  let depsPromise: Promise<TranscribeHandlerDeps> | null = null;

  return async (event: TranscribeLambdaEvent): Promise<TranscribeLambdaOutput> => {
    depsPromise ??= Promise.resolve(loadDeps());
    const deps = await depsPromise;
    try {
      const guide = await loadGuideOrThrow(deps.store, event.guideId);
      await deps.store.update(guide.id, {
        status: 'transcribing',
        statusLabel: STATUS_LABELS.transcribing,
        errorMessage: undefined,
      });

      const transcript = await deps.transcriber.transcribe({
        guideId: guide.id,
        s3Key: guide.s3Key,
        videoFileName: guide.videoFileName,
        languageCode: guide.language,
        template: guide.template,
        durationSeconds: guide.durationSeconds,
        title: guide.title,
        notes: guide.notes,
      });

      return {
        guideId: guide.id,
        ...(event.baseUrl ? { baseUrl: event.baseUrl } : {}),
        transcript,
      };
    } catch (error) {
      throw new Error(errorMessageOf(error));
    }
  };
}

export const handler = createTranscribeHandler();
