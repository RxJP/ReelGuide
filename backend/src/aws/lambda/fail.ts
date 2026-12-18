import { STATUS_LABELS } from '../../types.js';
import type { GuideRepository } from '../../store/types.js';
import { createStageRuntime } from '../stage-common.js';

export interface FailLambdaEvent {
  guideId?: string;
  error?: unknown;
}

export interface FailHandlerDeps {
  store: GuideRepository;
}

function parseCause(cause: string): string | undefined {
  try {
    const parsed = JSON.parse(cause) as {
      errorMessage?: unknown;
      message?: unknown;
    };
    if (typeof parsed.errorMessage === 'string' && parsed.errorMessage.trim()) {
      return parsed.errorMessage.trim();
    }
    if (typeof parsed.message === 'string' && parsed.message.trim()) {
      return parsed.message.trim();
    }
  } catch {
    // Cause is plain text.
  }
  return cause.trim() || undefined;
}

export function extractFailureMessage(error: unknown): string {
  if (typeof error === 'string') return error.slice(0, 500);
  if (error && typeof error === 'object') {
    const record = error as { Error?: unknown; Cause?: unknown; message?: unknown };
    if (typeof record.Cause === 'string') {
      const parsed = parseCause(record.Cause);
      if (parsed) return parsed.slice(0, 500);
    }
    if (typeof record.message === 'string' && record.message.trim()) {
      return record.message.trim().slice(0, 500);
    }
    if (typeof record.Error === 'string' && record.Error.trim()) {
      return record.Error.trim().slice(0, 500);
    }
  }
  return 'Processing failed in the pipeline';
}

export function createFailHandler(
  loadDeps: () => FailHandlerDeps | Promise<FailHandlerDeps> = () => ({
    store: createStageRuntime().store,
  })
) {
  let depsPromise: Promise<FailHandlerDeps> | null = null;

  return async (
    event: FailLambdaEvent
  ): Promise<{ guideId?: string; status: 'failed' | 'ignored' }> => {
    if (!event.guideId) {
      return { status: 'ignored' };
    }
    try {
      depsPromise ??= Promise.resolve(loadDeps());
      const deps = await depsPromise;
      const guide = await deps.store.get(event.guideId);
      if (!guide) {
        return { guideId: event.guideId, status: 'ignored' };
      }
      const message = extractFailureMessage(event.error);
      await deps.store.update(guide.id, {
        status: 'failed',
        statusLabel: STATUS_LABELS.failed,
        errorMessage: message,
      });
      return { guideId: guide.id, status: 'failed' };
    } catch (error) {
      console.error('[pipeline] failed to persist failure state', error);
      return { guideId: event.guideId, status: 'ignored' };
    }
  };
}

export const handler = createFailHandler();
