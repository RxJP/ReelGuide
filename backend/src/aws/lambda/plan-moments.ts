import { STATUS_LABELS, type GuidePlan } from '../../types.js';
import type { GuideRepository } from '../../store/types.js';
import {
  BedrockPlanner,
  createBedrockInvoker,
  type Planner,
} from '../bedrock.js';
import type { TranscriptResult } from '../transcribe.js';
import {
  createStageRuntime,
  errorMessageOf,
  loadGuideOrThrow,
  type BaseStageEvent,
} from '../stage-common.js';

export interface PlanMomentsLambdaEvent extends BaseStageEvent {
  guideId: string;
  transcript: TranscriptResult;
}

export interface PlanMomentsLambdaOutput {
  guideId: string;
  baseUrl?: string;
  transcript: TranscriptResult;
  plan: GuidePlan;
}

export interface PlanMomentsHandlerDeps {
  store: GuideRepository;
  planner: Planner;
  maxMoments: number;
}

export function createPlanMomentsHandler(
  loadDeps: () => PlanMomentsHandlerDeps | Promise<PlanMomentsHandlerDeps> = () => {
    const runtime = createStageRuntime();
    const planner = new BedrockPlanner({
      client: createBedrockInvoker(runtime.config.region),
      modelId: runtime.config.bedrockPlanModelId,
    });
    return {
      store: runtime.store,
      planner,
      maxMoments: runtime.config.planMaxMoments,
    };
  }
) {
  let depsPromise: Promise<PlanMomentsHandlerDeps> | null = null;

  return async (
    event: PlanMomentsLambdaEvent
  ): Promise<PlanMomentsLambdaOutput> => {
    depsPromise ??= Promise.resolve(loadDeps());
    const deps = await depsPromise;
    try {
      const guide = await loadGuideOrThrow(deps.store, event.guideId);
      if (!event.transcript || !Array.isArray(event.transcript.segments)) {
        throw new Error('Planning stage requires a transcript from the previous step');
      }

      await deps.store.update(guide.id, {
        status: 'planning',
        statusLabel: STATUS_LABELS.planning,
        errorMessage: undefined,
      });

      const plan = await deps.planner.plan({
        title: guide.title,
        template: guide.template,
        languageDisplay: guide.languageDisplay,
        durationSeconds: guide.durationSeconds,
        videoFileName: guide.videoFileName,
        notes: guide.notes,
        transcript: event.transcript,
        maxMoments: deps.maxMoments,
      });

      await deps.store.update(guide.id, { plan });

      return {
        guideId: guide.id,
        ...(event.baseUrl ? { baseUrl: event.baseUrl } : {}),
        transcript: event.transcript,
        plan,
      };
    } catch (error) {
      throw new Error(errorMessageOf(error));
    }
  };
}

export const handler = createPlanMomentsHandler();
