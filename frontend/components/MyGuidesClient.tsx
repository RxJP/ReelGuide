'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowRight, RotateCcw, Trash2 } from 'lucide-react';
import {
  deleteGuide,
  getErrorMessage,
  retryGuide,
} from '@/lib/api-client';
import { useMyGuides } from '@/lib/use-guides';
import type { GuideFilterGroup, GuideRecord, GuideStatus } from '@/lib/types';
import { EditorialImage } from './EditorialImage';

function StatusStamp({
  status,
  label,
}: {
  status: GuideStatus;
  label: string;
}) {
  if (status === 'completed') {
    return (
      <span className="px-2 py-0.5 rounded-sm bg-light-success-container text-light-on-success-container border border-light-success font-label text-xs font-semibold whitespace-nowrap">
        {label}
      </span>
    );
  }
  if (status === 'extracting_frames' || status === 'planning') {
    return (
      <span className="px-2 py-0.5 rounded-sm bg-light-warning-container text-light-on-warning-container border border-light-warning font-label text-xs font-semibold whitespace-nowrap">
        {label}
      </span>
    );
  }
  if (status === 'generating') {
    return (
      <span className="px-2 py-0.5 rounded-sm bg-light-surface-butter text-light-on-surface-butter border border-light-primary font-label text-xs font-semibold whitespace-nowrap">
        {label}
      </span>
    );
  }
  if (status === 'failed') {
    return (
      <span className="px-2 py-0.5 rounded-sm bg-light-error-container text-light-on-error-container border border-light-error font-label text-xs font-semibold whitespace-nowrap">
        {label}
      </span>
    );
  }
  return (
    <span className="px-2 py-0.5 rounded-sm bg-light-surface-container text-light-on-surface border border-light-outline-variant font-label text-xs font-semibold whitespace-nowrap">
      {label}
    </span>
  );
}

interface LibraryCardProps {
  guide: GuideRecord;
  busy: boolean;
  onRetry: (id: string) => void;
  onDelete: (id: string) => void;
}

function LibraryCard({ guide, busy, onRetry, onDelete }: LibraryCardProps) {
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
  const isFailed = guide.status === 'failed';
  const isButter = guide.myGuidesTone === 'butter' && !isFailed;
  const isCreamLow = guide.myGuidesTone === 'cream-low' && !isFailed;

  if (isFailed) {
    return (
      <article className="bg-light-surface border border-light-error rounded-lg overflow-hidden flex flex-col justify-between">
        <div>
          <div className="overflow-hidden aspect-[4/3] border-b border-light-error">
            <EditorialImage
              src={guide.coverImage}
              alt={guide.title}
              fallbackTitle={guide.title}
              className="w-full h-full object-cover opacity-85"
            />
          </div>
          <div className="p-6 flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <span className="px-2 py-0.5 rounded-sm bg-light-accent-burgundy text-light-on-accent-burgundy font-label text-xs font-semibold uppercase tracking-wider">
                {templateLabel}
              </span>
              <StatusStamp status={guide.status} label={guide.statusLabel} />
            </div>
            <h2 className="font-headline text-2xl leading-[30px] font-semibold text-light-on-surface">
              {guide.title}
            </h2>
            <p className="font-body text-[15px] text-light-error">
              {guide.errorMessage ||
                'Processing failed. Retry to run the pipeline again.'}
            </p>
          </div>
        </div>
        <div className="px-6 py-4 border-t border-light-error bg-light-error-container flex items-center justify-between gap-2">
          <span className="font-mono text-xs font-medium text-light-on-error-container tabular-nums">
            {guide.createdAtLabel}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => onDelete(guide.id)}
              disabled={busy}
              aria-label={`Delete ${guide.title}`}
              className="inline-flex items-center justify-center p-1.5 rounded-sm text-light-on-error-container border border-transparent hover:border-light-error disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => onRetry(guide.id)}
              disabled={busy}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-sm bg-light-error text-light-on-error font-label text-xs font-semibold hover:bg-light-primary transition-colors duration-150 whitespace-nowrap disabled:opacity-60 disabled:cursor-not-allowed cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
              <span>{busy ? 'Retrying…' : 'Retry'}</span>
            </button>
          </div>
        </div>
      </article>
    );
  }

  const cardSurfaceClass = isButter
    ? 'bg-light-surface-butter border border-light-primary'
    : isCreamLow
      ? 'bg-light-surface-container-low border border-light-outline-variant hover:border-light-primary'
      : 'bg-light-surface border border-light-outline-variant hover:border-light-primary';

  const destinationHref =
    guide.status === 'completed'
      ? `/guides/${guide.id}`
      : `/processing/${guide.id}`;

  return (
    <article
      className={`${cardSurfaceClass} rounded-lg overflow-hidden flex flex-col justify-between transition-colors duration-150`}
    >
      <div>
        <Link
          href={destinationHref}
          className={`block overflow-hidden aspect-[4/3] border-b group ${
            isButter ? 'border-light-primary' : 'border-light-outline-variant'
          }`}
        >
          <EditorialImage
            src={guide.coverImage}
            alt={guide.title}
            fallbackTitle={guide.title}
            className="w-full h-full object-cover group-hover:scale-[1.03] transition-transform duration-300"
          />
        </Link>
        <div className="p-6 flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2">
            <span
              className={`px-2 py-0.5 rounded-sm font-label text-xs font-semibold uppercase tracking-wider ${templatePillClass}`}
            >
              {templateLabel}
            </span>
            <StatusStamp status={guide.status} label={guide.statusLabel} />
          </div>
          <h2
            className={`font-headline text-2xl leading-[30px] font-semibold ${
              isButter
                ? 'text-light-on-surface-butter'
                : 'text-light-on-surface'
            }`}
          >
            <Link
              href={destinationHref}
              className="hover:underline underline-offset-4"
            >
              {guide.title}
            </Link>
          </h2>
        </div>
      </div>

      <div
        className={`px-6 py-4 border-t flex items-center justify-between gap-2 ${
          isButter
            ? 'border-light-primary'
            : isCreamLow
              ? 'border-light-outline-variant'
              : 'border-light-outline-variant bg-light-surface-container-low'
        }`}
      >
        <span
          className={`font-mono text-xs font-medium tabular-nums ${
            isButter
              ? 'text-light-on-surface-butter'
              : 'text-light-on-surface-variant'
          }`}
        >
          {guide.createdAtLabel}
        </span>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => onDelete(guide.id)}
            disabled={busy}
            aria-label={`Delete ${guide.title}`}
            className={`inline-flex items-center justify-center p-1.5 rounded-sm border border-transparent hover:border-light-error disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer ${
              isButter
                ? 'text-light-on-surface-butter hover:text-light-error'
                : 'text-light-on-surface-variant hover:text-light-error'
            }`}
          >
            <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
          </button>

          {guide.status === 'completed' ? (
            <Link
              href={`/guides/${guide.id}`}
              className={`font-label text-xs font-semibold inline-flex items-center gap-1 whitespace-nowrap ${
                isButter
                  ? 'text-light-on-surface-butter hover:underline'
                  : 'text-light-on-surface hover:text-light-accent-burgundy'
              }`}
            >
              <span>Read guide</span>
              <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
            </Link>
          ) : guide.status === 'transcribing' ||
            guide.status === 'uploaded' ? (
            <Link
              href={`/processing/${guide.id}`}
              className={`font-label text-xs font-semibold whitespace-nowrap hover:underline ${
                isButter
                  ? 'text-light-on-surface-butter'
                  : 'text-light-on-surface-variant hover:text-light-on-surface'
              }`}
            >
              {busy ? 'Working…' : guide.uploadedAgoLabel || 'In queue'}
            </Link>
          ) : (
            <Link
              href={`/processing/${guide.id}`}
              className="font-label text-xs font-semibold text-light-accent-burgundy inline-flex items-center gap-1 hover:underline whitespace-nowrap"
            >
              <span>View progress</span>
              <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
            </Link>
          )}
        </div>
      </div>
    </article>
  );
}

function LibrarySkeleton() {
  return (
    <div
      role="status"
      aria-label="Loading your guides"
      className="mt-8 grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6 items-stretch"
    >
      {[0, 1, 2].map((placeholder) => (
        <div
          key={placeholder}
          className="bg-light-surface border border-light-outline-variant rounded-lg overflow-hidden animate-pulse"
        >
          <div className="aspect-[4/3] bg-light-surface-container" />
          <div className="p-6 flex flex-col gap-3">
            <div className="h-4 w-20 bg-light-surface-container rounded-sm" />
            <div className="h-6 w-2/3 bg-light-surface-container rounded-sm" />
          </div>
        </div>
      ))}
    </div>
  );
}

export function MyGuidesClient() {
  const router = useRouter();
  const [statusFilter, setStatusFilter] = useState<GuideFilterGroup>('all');
  const {
    items: guides,
    loading,
    error,
    refetch,
  } = useMyGuides(statusFilter);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const handleRetry = async (id: string) => {
    if (pendingId) return;
    setPendingId(id);
    setActionError(null);
    try {
      await retryGuide(id);
      router.push(`/processing/${id}`);
    } catch (err) {
      setActionError(getErrorMessage(err));
      setPendingId(null);
    }
  };

  const handleDelete = async (id: string) => {
    if (pendingId) return;
    if (
      typeof window !== 'undefined' &&
      !window.confirm(
        'Delete this guide, its uploaded video, and its extracted frames?'
      )
    ) {
      return;
    }
    setPendingId(id);
    setActionError(null);
    try {
      await deleteGuide(id);
      refetch();
    } catch (err) {
      setActionError(getErrorMessage(err));
    } finally {
      setPendingId(null);
    }
  };

  return (
    <main className="flex-1 max-w-[1360px] w-full mx-auto px-4 md:px-8 py-8 md:py-16">
      {/* Editorial Library Header + Status Filters */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-6 pb-8 border-b border-light-outline-variant">
        <div className="flex items-baseline gap-4">
          <span className="font-headline text-[30px] lg:text-[48px] leading-none font-semibold text-light-accent-burgundy tabular-nums">
            {String(guides.length).padStart(2, '0')}
          </span>
          <div>
            <h1 className="font-headline text-[30px] lg:text-[36px] leading-[1.16] tracking-[-0.5px] font-semibold text-light-on-surface">
              My Guides
            </h1>
            <p className="font-body text-[15px] text-light-on-surface-variant">
              Your personal studio archive of uploaded videos and typeset
              guides.
            </p>
          </div>
        </div>

        {/* Status Filters */}
        <div
          role="tablist"
          aria-label="Filter library by status"
          className="inline-flex flex-wrap items-center gap-2"
        >
          {(
            [
              { value: 'all', label: 'All' },
              { value: 'completed', label: 'Completed' },
              { value: 'processing', label: 'Processing' },
              { value: 'failed', label: 'Failed' },
            ] as const
          ).map((tab) => {
            const active = statusFilter === tab.value;
            return (
              <button
                key={tab.value}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setStatusFilter(tab.value)}
                className={`px-4 py-2 rounded-sm font-label text-sm font-semibold border transition-colors duration-150 cursor-pointer whitespace-nowrap shrink-0 ${
                  active
                    ? 'bg-light-primary text-light-on-primary border-light-primary'
                    : 'bg-light-surface text-light-on-surface border-light-outline-variant hover:border-light-primary'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>
      </div>

      {actionError ? (
        <div
          role="alert"
          className="mt-6 px-4 py-3 rounded-sm bg-light-error-container border border-light-error font-body text-sm text-light-on-error-container"
        >
          {actionError}
        </div>
      ) : null}

      {/* Library Grid */}
      {error ? (
        <div
          role="alert"
          className="mt-8 bg-light-error-container border border-light-error rounded-lg p-10 text-center flex flex-col items-center gap-3"
        >
          <p className="font-headline text-2xl text-light-on-error-container">
            Couldn&apos;t load your guides
          </p>
          <p className="font-body text-[15px] text-light-on-error-container max-w-md">
            {getErrorMessage(error)}
          </p>
          <button
            type="button"
            onClick={refetch}
            className="mt-2 px-5 py-2.5 rounded-sm bg-light-error text-light-on-error border border-light-error hover:bg-light-primary font-label text-sm font-semibold cursor-pointer"
          >
            Try again
          </button>
        </div>
      ) : loading ? (
        <LibrarySkeleton />
      ) : guides.length === 0 ? (
        <div className="mt-8 bg-light-surface-container-low border border-light-outline-variant rounded-lg p-12 text-center flex flex-col items-center gap-3">
          <p className="font-headline text-2xl text-light-on-surface">
            No guides match this status
          </p>
          <p className="font-body text-[15px] text-light-on-surface-variant max-w-md">
            Switch filters or upload a new narrated video to start another
            guide.
          </p>
          <Link
            href="/upload"
            className="mt-2 px-5 py-2.5 rounded-sm bg-light-accent-orange text-light-on-accent-orange border border-light-primary font-label text-sm font-semibold"
          >
            Upload Video
          </Link>
        </div>
      ) : (
        <div className="mt-8 grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6 items-stretch">
          {guides.map((guide) => (
            <LibraryCard
              key={guide.id}
              guide={guide}
              busy={pendingId === guide.id}
              onRetry={handleRetry}
              onDelete={handleDelete}
            />
          ))}
        </div>
      )}
    </main>
  );
}
