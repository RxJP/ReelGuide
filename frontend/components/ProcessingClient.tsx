'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { AlertTriangle, ArrowRight, Check, RotateCcw } from 'lucide-react';
import {
  ApiError,
  fetchGuide,
  getErrorMessage,
  retryGuide,
} from '@/lib/api-client';
import type { GuideRecord, GuideStatus } from '@/lib/types';
import { EditorialImage } from './EditorialImage';

const POLL_INTERVAL_MS = 2000;

function statusToStage(status: GuideStatus): number {
  switch (status) {
    case 'uploaded':
      return 1;
    case 'transcribing':
      return 2;
    case 'planning':
      return 3;
    case 'extracting_frames':
      return 4;
    case 'generating':
      return 5;
    case 'completed':
      return 5;
    case 'failed':
      return 2;
    default:
      return 1;
  }
}

function ProcessingNotFound({
  title,
  description,
  actionLabel,
  actionHref,
}: {
  title: string;
  description: string;
  actionLabel?: string;
  actionHref?: string;
}) {
  return (
    <main className="flex-1 max-w-[1120px] w-full mx-auto px-4 md:px-8 py-16 text-center flex flex-col items-center gap-4">
      <h1 className="font-headline text-3xl text-light-on-surface">{title}</h1>
      <p className="font-body text-[15px] text-light-on-surface-variant max-w-md">
        {description}
      </p>
      {actionLabel && actionHref ? (
        <Link
          href={actionHref}
          className="mt-2 px-5 py-2.5 rounded-sm bg-light-primary text-light-on-primary font-label text-sm font-semibold"
        >
          {actionLabel}
        </Link>
      ) : null}
      <Link
        href="/my-guides"
        className="font-label text-sm font-semibold text-light-on-surface-variant hover:text-light-on-surface underline underline-offset-4"
      >
        Back to My Guides
      </Link>
    </main>
  );
}

export function ProcessingClient({ guideId }: { guideId?: string }) {
  const router = useRouter();
  const [guide, setGuide] = useState<GuideRecord | null>(null);
  const [loading, setLoading] = useState<boolean>(Boolean(guideId));
  const [loadError, setLoadError] = useState<Error | null>(null);
  const [lastActiveStage, setLastActiveStage] = useState<number>(2);
  const [pollNonce, setPollNonce] = useState(0);
  const [isRetrying, setIsRetrying] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const redirectedRef = useRef(false);

  useEffect(() => {
    redirectedRef.current = false;
  }, [guideId]);

  // Poll the guide status every 2s until it reaches a terminal state.
  useEffect(() => {
    if (!guideId) return;

    let cancelled = false;
    let timer: number | undefined;

    const scheduleNext = () => {
      if (cancelled) return;
      timer = window.setTimeout(() => {
        void poll();
      }, POLL_INTERVAL_MS);
    };

    const poll = async () => {
      try {
        const next = await fetchGuide(guideId);
        if (cancelled) return;
        setGuide(next);
        setLoadError(null);
        setLoading(false);
        if (next.status !== 'failed') {
          setLastActiveStage(statusToStage(next.status));
        }
        if (next.status === 'completed' || next.status === 'failed') {
          return;
        }
        scheduleNext();
      } catch (err) {
        if (cancelled) return;
        const error =
          err instanceof Error ? err : new Error('Failed to load guide');
        setLoadError(error);
        setLoading(false);
        if (
          error instanceof ApiError &&
          [401, 403, 404].includes(error.status)
        ) {
          return;
        }
        scheduleNext();
      }
    };

    void poll();
    return () => {
      cancelled = true;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [guideId, pollNonce]);

  // Redirect to the finished guide once processing completes.
  useEffect(() => {
    if (!guide || guide.status !== 'completed' || redirectedRef.current) {
      return;
    }
    redirectedRef.current = true;
    const timer = window.setTimeout(() => {
      router.replace(`/guides/${guide.id}`);
    }, 700);
    return () => window.clearTimeout(timer);
  }, [guide, router]);

  const handleReload = () => {
    setLoadError(null);
    setLoading(true);
    setPollNonce((n) => n + 1);
  };

  const handleRetry = async () => {
    if (!guide || isRetrying) return;
    setIsRetrying(true);
    setActionError(null);
    try {
      const result = await retryGuide(guide.id);
      setGuide((prev) =>
        prev
          ? {
              ...prev,
              status: result.status,
              statusLabel: result.statusLabel,
              errorMessage: undefined,
            }
          : prev
      );
      setLastActiveStage(statusToStage(result.status));
      setPollNonce((n) => n + 1);
    } catch (err) {
      setActionError(getErrorMessage(err));
      setPollNonce((n) => n + 1);
    } finally {
      setIsRetrying(false);
    }
  };

  if (!guideId) {
    return (
      <ProcessingNotFound
        title="Guide job not found"
        description="No processing job was specified. Upload a video to start a new guide."
        actionLabel="Upload Video"
        actionHref="/upload"
      />
    );
  }

  if (!guide && loading) {
    return (
      <main
        role="status"
        aria-label="Loading guide job"
        className="flex-1 max-w-[1120px] w-full mx-auto px-4 md:px-8 py-8 md:py-16 animate-pulse"
      >
        <div className="pb-8 border-b border-light-outline-variant flex flex-col gap-3">
          <div className="h-5 w-48 bg-light-surface-container rounded-sm" />
          <div className="h-10 w-1/2 bg-light-surface-container rounded-sm" />
        </div>
        <div className="mt-8 grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
          <div className="lg:col-span-5 h-80 bg-light-surface-container-low border border-light-outline-variant rounded-lg" />
          <div className="lg:col-span-7 flex flex-col gap-4">
            {[0, 1, 2, 3, 4].map((placeholder) => (
              <div
                key={placeholder}
                className="h-24 bg-light-surface-container-low border border-light-outline-variant rounded-lg"
              />
            ))}
          </div>
        </div>
      </main>
    );
  }

  if (!guide) {
    const apiError = loadError instanceof ApiError ? loadError : null;
    const isForbidden =
      apiError?.status === 401 || apiError?.status === 403;
    const isMissing = !loadError || apiError?.status === 404;

    if (isForbidden) {
      return (
        <ProcessingNotFound
          title="You don't have access to this guide job"
          description="This processing job belongs to another account. Switch to its owner account and try again."
        />
      );
    }

    if (isMissing) {
      return (
        <ProcessingNotFound
          title="Guide job not found"
          description="This guide job may have been deleted, or the link is incorrect."
          actionLabel="Upload Video"
          actionHref="/upload"
        />
      );
    }

    return (
      <main className="flex-1 max-w-[1120px] w-full mx-auto px-4 md:px-8 py-16 text-center flex flex-col items-center gap-4">
        <h1 className="font-headline text-3xl text-light-on-surface">
          Couldn&apos;t load this guide job
        </h1>
        <p className="font-body text-[15px] text-light-on-surface-variant max-w-md">
          {getErrorMessage(loadError)}
        </p>
        <button
          type="button"
          onClick={handleReload}
          className="mt-2 inline-flex items-center gap-2 px-5 py-2.5 rounded-sm bg-light-primary text-light-on-primary font-label text-sm font-semibold cursor-pointer"
        >
          <RotateCcw className="w-4 h-4" aria-hidden="true" />
          <span>Try again</span>
        </button>
        <Link
          href="/my-guides"
          className="font-label text-sm font-semibold text-light-on-surface-variant hover:text-light-on-surface underline underline-offset-4"
        >
          Back to My Guides
        </Link>
      </main>
    );
  }

  const isComplete = guide.status === 'completed';
  const isFailed = guide.status === 'failed';
  const activeStage = isComplete
    ? 5
    : isFailed
      ? lastActiveStage
      : statusToStage(guide.status);

  const templateLabel =
    guide.template === 'cookbook'
      ? 'Cookbook'
      : guide.template === 'leetcode'
        ? 'LeetCode'
        : 'General';
  const templatePillClass =
    guide.template === 'cookbook'
      ? 'bg-light-surface-butter text-light-on-surface-butter border border-light-primary'
      : guide.template === 'leetcode'
        ? 'bg-light-accent-olive text-light-on-accent-olive'
        : 'bg-light-accent-pink text-light-on-accent-pink border border-light-primary';

  const extractionDescription =
    guide.template === 'cookbook'
      ? 'Capturing crisp frames for each cooking stage and a cover shot.'
      : guide.template === 'leetcode'
        ? 'Capturing diagram, code, and walkthrough frames at the planned timestamps.'
        : 'Capturing demonstration, example, and walkthrough frames at the planned timestamps.';
  const compositionDescription =
    guide.template === 'cookbook'
      ? 'Combining the frames with narration into ingredients, steps, and chef notes.'
      : guide.template === 'leetcode'
        ? 'Combining the frames with narration into insights, code blocks, and complexity notes.'
        : 'Combining the frames with narration into an overview, key takeaways, steps, and tips.';

  const stages = [
    {
      num: 1,
      code: '01',
      title: 'Video uploaded',
      desc: `${guide.videoFileSizeLabel} verified and stored safely.`,
      doneTime: 'Done',
    },
    {
      num: 2,
      code: '02',
      title: 'Transcribing audio',
      desc: `Spoken ${guide.languageDisplay} narration aligned to exact timestamps.`,
      doneTime: 'Done',
    },
    {
      num: 3,
      code: '03',
      title: 'Planning key moments',
      desc: 'Reviewing the timestamped transcript to select the moments that need visual frames.',
      doneTime: 'Done',
    },
    {
      num: 4,
      code: '04',
      title: 'Extracting key frames',
      desc: extractionDescription,
      doneTime: 'Done',
    },
    {
      num: 5,
      code: '05',
      title: 'Composing your final guide',
      desc: compositionDescription,
      doneTime: 'Done',
    },
  ];

  return (
    <main className="flex-1 max-w-[1120px] w-full mx-auto px-4 md:px-8 py-8 md:py-16">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 pb-8 border-b border-light-outline-variant">
        <div className="flex flex-col gap-2">
          <div className="inline-flex items-center gap-2">
            <span className="px-2.5 py-0.5 rounded-sm bg-light-accent-orange text-light-on-accent-orange border border-light-primary font-label text-xs font-semibold uppercase tracking-wider">
              Editorial Pipeline
            </span>
            <span className="font-mono text-xs font-medium text-light-on-surface-variant tabular-nums">
              Stage {activeStage} of 5
            </span>
          </div>
          <h1 className="font-headline text-[30px] leading-[34px] lg:text-[48px] lg:leading-[54px] tracking-[-1px] font-semibold text-light-on-surface">
            {isComplete
              ? 'Your guide is ready.'
              : isFailed
                ? 'Processing paused.'
                : 'Working on your guide...'}
          </h1>
        </div>
      </div>

      {loadError && !isFailed ? (
        <div
          role="status"
          className="mt-6 px-4 py-3 rounded-sm bg-light-surface-butter border border-light-primary font-body text-sm text-light-on-surface-butter"
        >
          Connection issue while refreshing status: {getErrorMessage(loadError)}
          . Retrying…
        </div>
      ) : null}

      {/* Two-Column Processing Layout */}
      <div className="mt-8 grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
        {/* Left: Video Preview Card */}
        <div className="lg:col-span-5 bg-light-surface-container-low border border-light-primary rounded-lg overflow-hidden">
          <div className="aspect-[4/3] overflow-hidden border-b border-light-primary">
            <EditorialImage
              src={guide.coverImage}
              alt={`Video thumbnail for ${guide.title}`}
              fallbackTitle={guide.title}
              className="w-full h-full object-cover"
            />
          </div>
          <div className="p-6 flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <span
                className={`px-2.5 py-0.5 rounded-sm font-label text-xs font-semibold uppercase tracking-wider ${templatePillClass}`}
              >
                {templateLabel}
              </span>
              <span className="font-mono text-xs font-medium text-light-on-surface-variant tabular-nums">
                {guide.duration}
              </span>
            </div>
            <h2 className="font-headline text-2xl leading-[30px] font-semibold text-light-on-surface">
              {guide.title}
            </h2>
            <p className="font-body text-[15px] text-light-on-surface-variant">
              Audio track: {guide.languageDisplay} · {guide.videoResolution}
            </p>
            <div className="pt-2 border-t border-light-outline-variant flex items-center justify-between">
              <span className="font-label text-xs font-semibold text-light-on-surface-variant">
                Pipeline status
              </span>
              <span className="font-mono text-xs font-medium text-light-on-surface tabular-nums">
                {guide.statusLabel}
              </span>
            </div>
          </div>
        </div>

        {/* Right: Vertical Editorial Progress Timeline */}
        <div className="lg:col-span-7 flex flex-col gap-6">
          {isFailed ? (
            <div
              role="alert"
              className="bg-light-error-container border border-light-error rounded-lg p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
            >
              <div className="flex items-start gap-4">
                <AlertTriangle
                  className="w-5 h-5 text-light-error shrink-0 mt-0.5"
                  aria-hidden="true"
                />
                <div className="flex flex-col gap-1">
                  <p className="font-title text-base font-bold text-light-on-error-container">
                    Processing hit a snag
                  </p>
                  <p className="font-body text-[15px] text-light-on-error-container">
                    {guide.errorMessage ||
                      'The pipeline stopped before the guide could be completed. You can retry this job cleanly.'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => void handleRetry()}
                disabled={isRetrying}
                className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-sm bg-light-error text-light-on-error font-label text-sm font-semibold shrink-0 cursor-pointer hover:bg-light-primary transition-colors duration-150 disabled:opacity-60 disabled:cursor-not-allowed"
              >
                <RotateCcw className="w-4 h-4" aria-hidden="true" />
                <span>{isRetrying ? 'Retrying…' : 'Retry'}</span>
              </button>
            </div>
          ) : null}

          {actionError ? (
            <div
              role="alert"
              className="px-4 py-3 rounded-sm bg-light-error-container border border-light-error font-body text-sm text-light-on-error-container"
            >
              {actionError}
            </div>
          ) : null}

          <ol className="flex flex-col gap-4">
            {stages.map((stage) => {
              const isDone = isComplete || stage.num < activeStage;
              const isActive =
                !isComplete && !isFailed && stage.num === activeStage;
              const isFailedStage = isFailed && stage.num === activeStage;

              if (isDone) {
                return (
                  <li
                    key={stage.num}
                    className="bg-light-surface-container-low border border-light-outline-variant rounded-lg p-6 flex items-start gap-4"
                  >
                    <div className="w-8 h-8 rounded-sm bg-light-success-container text-light-on-success-container border border-light-success flex items-center justify-center shrink-0">
                      <Check className="w-4 h-4" aria-hidden="true" />
                    </div>
                    <div className="flex-1 flex flex-col sm:flex-row sm:items-center justify-between gap-1">
                      <div>
                        <h3 className="font-headline text-xl font-semibold text-light-on-surface">
                          {stage.title}
                        </h3>
                        <p className="font-body text-[15px] text-light-on-surface-variant">
                          {stage.desc}
                        </p>
                      </div>
                      <span className="font-mono text-xs font-medium text-light-success tabular-nums shrink-0">
                        {stage.doneTime}
                      </span>
                    </div>
                  </li>
                );
              }

              if (isActive) {
                return (
                  <li
                    key={stage.num}
                    className="bg-light-surface-butter border-2 border-light-primary rounded-lg p-6 flex items-start gap-4"
                  >
                    <div className="w-8 h-8 rounded-sm bg-light-accent-orange text-light-on-accent-orange border border-light-primary flex items-center justify-center shrink-0 font-mono text-xs font-bold tabular-nums">
                      {stage.code}
                    </div>
                    <div className="flex-1 flex flex-col gap-2">
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1">
                        <div>
                          <h3 className="font-headline text-xl font-semibold text-light-on-surface-butter">
                            {stage.title}
                          </h3>
                          <p className="font-body text-[15px] text-light-on-surface-butter">
                            {stage.desc}
                          </p>
                        </div>
                        <span className="px-2.5 py-0.5 rounded-sm bg-light-accent-orange text-light-on-accent-orange border border-light-primary font-label text-xs font-semibold uppercase tracking-wider self-start whitespace-nowrap">
                          In Progress
                        </span>
                      </div>
                      <div
                        role="progressbar"
                        aria-label={`${stage.title} in progress`}
                        className="w-full h-2 bg-light-surface rounded-sm border border-light-primary overflow-hidden"
                      >
                        <div className="h-full w-full bg-light-accent-orange animate-pulse" />
                      </div>
                    </div>
                  </li>
                );
              }

              if (isFailedStage) {
                return (
                  <li
                    key={stage.num}
                    className="bg-light-error-container border-2 border-light-error rounded-lg p-6 flex items-start gap-4"
                  >
                    <div className="w-8 h-8 rounded-sm bg-light-error text-light-on-error border border-light-error flex items-center justify-center shrink-0 font-mono text-xs font-bold tabular-nums">
                      {stage.code}
                    </div>
                    <div className="flex-1 flex flex-col gap-2">
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1">
                        <div>
                          <h3 className="font-headline text-xl font-semibold text-light-on-error-container">
                            {stage.title}
                          </h3>
                          <p className="font-body text-[15px] text-light-on-error-container">
                            {stage.desc}
                          </p>
                        </div>
                        <span className="px-2.5 py-0.5 rounded-sm bg-light-error text-light-on-error border border-light-error font-label text-xs font-semibold uppercase tracking-wider self-start whitespace-nowrap">
                          Failed
                        </span>
                      </div>
                    </div>
                  </li>
                );
              }

              return (
                <li
                  key={stage.num}
                  className="bg-light-surface border border-light-outline-variant rounded-lg p-6 flex items-start gap-4"
                >
                  <div className="w-8 h-8 rounded-sm bg-light-surface-container text-light-on-surface border border-light-outline-variant flex items-center justify-center shrink-0 font-mono text-xs font-medium tabular-nums">
                    {stage.code}
                  </div>
                  <div className="flex-1 flex flex-col sm:flex-row sm:items-center justify-between gap-1">
                    <div>
                      <h3 className="font-headline text-xl font-semibold text-light-on-surface">
                        {stage.title}
                      </h3>
                      <p className="font-body text-[15px] text-light-on-surface-variant">
                        {stage.desc}
                      </p>
                    </div>
                    <span className="font-mono text-xs font-medium text-light-on-surface-variant shrink-0">
                      Queued
                    </span>
                  </div>
                </li>
              );
            })}
          </ol>

          <div className="pt-2 flex flex-wrap items-center justify-between gap-4">
            <Link
              href="/my-guides"
              className="font-label text-sm font-semibold text-light-on-surface-variant hover:text-light-on-surface underline underline-offset-4"
            >
              Back to My Guides
            </Link>
            {isComplete ? (
              <Link
                href={`/guides/${guide.id}`}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-sm bg-light-primary text-light-on-primary font-label text-sm font-semibold hover:bg-light-accent-burgundy transition-colors duration-150 whitespace-nowrap"
              >
                <span>Open Completed Guide</span>
                <ArrowRight className="w-4 h-4" aria-hidden="true" />
              </Link>
            ) : null}
          </div>
        </div>
      </div>
    </main>
  );
}
