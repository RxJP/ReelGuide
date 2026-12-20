import { STATUS_LABELS } from '../../types.js';
import type { GuideRepository } from '../../store/types.js';
import type { GeneratedContent } from '../../pipeline/content.js';
import {
  createStageRuntime,
  errorMessageOf,
  loadGuideOrThrow,
  type BaseStageEvent,
} from '../stage-common.js';

export interface FinalizeLambdaEvent extends BaseStageEvent {
  guideId: string;
  generated: GeneratedContent;
  usedFallback?: boolean;
}

export interface FinalizeHandlerDeps {
  store: GuideRepository;
}

export function createFinalizeHandler(
  loadDeps: () => FinalizeHandlerDeps | Promise<FinalizeHandlerDeps> = () => ({
    store: createStageRuntime().store,
  })
) {
  let depsPromise: Promise<FinalizeHandlerDeps> | null = null;

  return async (
    event: FinalizeLambdaEvent
  ): Promise<{ guideId: string; status: 'completed' }> => {
    depsPromise ??= Promise.resolve(loadDeps());
    const deps = await depsPromise;
    try {
      const guide = await loadGuideOrThrow(deps.store, event.guideId);
      if (!event.generated) {
        throw new Error('Finalize stage requires generated guide content');
      }
      await deps.store.update(guide.id, {
        status: 'completed',
        statusLabel: STATUS_LABELS.completed,
        summary: event.generated.summary,
        cookbook: event.generated.cookbook,
        leetcode: event.generated.leetcode,
        tutorial: event.generated.tutorial,
        errorMessage: undefined,
      });
      return { guideId: guide.id, status: 'completed' };
    } catch (error) {
      throw new Error(errorMessageOf(error));
    }
  };
}

export const handler = createFinalizeHandler();
