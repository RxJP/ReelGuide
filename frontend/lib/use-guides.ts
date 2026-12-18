'use client';

import {
  useCallback,
  useEffect,
  useState,
  type Dispatch,
  type SetStateAction,
} from 'react';
import {
  fetchExploreGuides,
  fetchGuide,
  fetchMyGuides,
} from './api-client';
import type {
  ExploreCategoryFilter,
  GuideFilterGroup,
  GuideRecord,
} from './types';

function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error('Unexpected error');
}

function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError';
}

export interface GuidesListState {
  items: GuideRecord[];
  loading: boolean;
  error: Error | null;
  refetch: () => void;
}

function useGuideList(
  requestKey: string,
  load: (signal: AbortSignal) => Promise<GuideRecord[]>,
  deps: [string]
): GuidesListState {
  const [state, setState] = useState<{
    key: string;
    items: GuideRecord[];
    error: Error | null;
  }>({ key: '', items: [], error: null });
  const [reloadNonce, setReloadNonce] = useState(0);
  const activeKey = `${requestKey}:${reloadNonce}`;

  useEffect(() => {
    const controller = new AbortController();
    load(controller.signal)
      .then((nextItems) => {
        if (controller.signal.aborted) return;
        setState({ key: activeKey, items: nextItems, error: null });
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted || isAbortError(err)) return;
        setState((prev) => ({
          key: activeKey,
          items: prev.items,
          error: toError(err),
        }));
      });
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeKey, ...deps]);

  const refetch = useCallback(() => {
    setReloadNonce((n) => n + 1);
  }, []);

  const isStale = state.key !== activeKey;
  return {
    items: state.items,
    loading: isStale,
    error: isStale ? null : state.error,
    refetch,
  };
}

export function useExploreGuides(
  category: ExploreCategoryFilter
): GuidesListState {
  return useGuideList(
    `explore:${category}`,
    (signal) => fetchExploreGuides(category, signal),
    [category]
  );
}

export function useMyGuides(status: GuideFilterGroup): GuidesListState {
  return useGuideList(
    `mine:${status}`,
    (signal) => fetchMyGuides(status, signal),
    [status]
  );
}

export interface GuideState {
  guide: GuideRecord | null;
  setGuide: Dispatch<SetStateAction<GuideRecord | null>>;
  loading: boolean;
  error: Error | null;
  refetch: () => void;
}

export function useGuide(id: string): GuideState {
  const [state, setState] = useState<{
    key: string;
    guide: GuideRecord | null;
    error: Error | null;
  }>({ key: '', guide: null, error: null });
  const [reloadNonce, setReloadNonce] = useState(0);
  const activeKey = `${id}:${reloadNonce}`;

  useEffect(() => {
    const controller = new AbortController();
    fetchGuide(id, controller.signal)
      .then((nextGuide) => {
        if (controller.signal.aborted) return;
        setState({ key: activeKey, guide: nextGuide, error: null });
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted || isAbortError(err)) return;
        setState({
          key: activeKey,
          guide: null,
          error: toError(err),
        });
      });
    return () => controller.abort();
  }, [id, activeKey]);

  const refetch = useCallback(() => {
    setReloadNonce((n) => n + 1);
  }, []);

  const setGuide = useCallback<Dispatch<SetStateAction<GuideRecord | null>>>(
    (updater) => {
      setState((prev) => {
        const nextGuide =
          typeof updater === 'function' ? updater(prev.guide) : updater;
        return { ...prev, guide: nextGuide };
      });
    },
    []
  );

  const isStale = state.key !== activeKey;
  return {
    guide: isStale ? null : state.guide,
    setGuide,
    loading: isStale,
    error: isStale ? null : state.error,
    refetch,
  };
}
