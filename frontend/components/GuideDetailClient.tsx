'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { RotateCcw } from 'lucide-react';
import {
  ApiError,
  deleteGuide,
  getErrorMessage,
  updateGuideVisibility,
} from '@/lib/api-client';
import { useCurrentUser } from '@/lib/auth';
import { useGuide } from '@/lib/use-guides';
import { CookbookGuideView } from './CookbookGuideView';
import { LeetCodeGuideView } from './LeetCodeGuideView';
import { TutorialGuideView } from './TutorialGuideView';

interface GuideMessageProps {
  title: string;
  description: string;
  primaryHref?: string;
  primaryLabel?: string;
  onRetry?: () => void;
  retryingLabel?: string;
}

function GuideMessage({
  title,
  description,
  primaryHref,
  primaryLabel,
  onRetry,
}: GuideMessageProps) {
  return (
    <main className="flex-1 max-w-[1120px] w-full mx-auto px-4 md:px-8 py-16 text-center flex flex-col items-center gap-4">
      <h1 className="font-headline text-3xl text-light-on-surface">{title}</h1>
      <p className="font-body text-[15px] text-light-on-surface-variant max-w-md">
        {description}
      </p>
      <div className="mt-2 flex flex-wrap items-center justify-center gap-3">
        {onRetry ? (
          <button
            type="button"
            onClick={onRetry}
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-sm bg-light-primary text-light-on-primary font-label text-sm font-semibold cursor-pointer"
          >
            <RotateCcw className="w-4 h-4" aria-hidden="true" />
            <span>Try again</span>
          </button>
        ) : null}
        {primaryHref && primaryLabel ? (
          <Link
            href={primaryHref}
            className="px-5 py-2.5 rounded-sm bg-light-primary text-light-on-primary font-label text-sm font-semibold"
          >
            {primaryLabel}
          </Link>
        ) : null}
        <Link
          href="/"
          className="px-5 py-2.5 rounded-sm bg-light-surface text-light-on-surface border border-light-outline-variant hover:border-light-primary font-label text-sm font-semibold"
        >
          Back to Explore
        </Link>
      </div>
    </main>
  );
}

export function GuideDetailClient({ guideId }: { guideId: string }) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const user = useCurrentUser();
  const { guide, setGuide, loading, error, refetch } = useGuide(guideId);
  const [isVisibilityBusy, setIsVisibilityBusy] = useState(false);
  const [isDeleteBusy, setIsDeleteBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const tParam = searchParams.get('t');
  const initialSeconds = tParam ? Number.parseInt(tParam, 10) : undefined;

  if (loading && !guide) {
    return (
      <main
        role="status"
        aria-label="Loading guide"
        className="flex-1 max-w-[1360px] w-full mx-auto px-4 md:px-8 py-16"
      >
        <div className="animate-pulse flex flex-col gap-6">
          <div className="h-10 w-full bg-light-surface-container rounded-sm" />
          <div className="h-64 bg-light-surface-container-low border border-light-outline-variant rounded-lg" />
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
            <div className="lg:col-span-8 h-80 bg-light-surface-container-low border border-light-outline-variant rounded-lg" />
            <div className="lg:col-span-4 h-80 bg-light-surface-container-low border border-light-outline-variant rounded-lg" />
          </div>
        </div>
      </main>
    );
  }

  if (!guide) {
    const apiError = error instanceof ApiError ? error : null;
    const status = apiError?.status;

    if (status === 404) {
      return (
        <GuideMessage
          title="Guide not found"
          description="This guide may have been removed, or the link is incorrect."
          primaryHref="/"
          primaryLabel="Back to Explore"
        />
      );
    }

    if (status === 401 || status === 403) {
      return (
        <GuideMessage
          title="This guide is private"
          description="This guide is only visible to its owner. Switch to the owner account to view it."
          primaryHref="/my-guides"
          primaryLabel="Go to My Guides"
        />
      );
    }

    if (error) {
      return (
        <GuideMessage
          title="Couldn't load this guide"
          description={getErrorMessage(error)}
          onRetry={refetch}
        />
      );
    }

    return (
      <GuideMessage
        title="Guide not found"
        description="This guide may have been removed, or the link is incorrect."
        primaryHref="/"
        primaryLabel="Back to Explore"
      />
    );
  }

  if (guide.status !== 'completed') {
    const isFailed = guide.status === 'failed';
    return (
      <GuideMessage
        title={isFailed ? 'This guide is not ready yet' : 'Guide is still processing'}
        description={
          isFailed
            ? guide.errorMessage ||
              'Processing failed for this guide. Open the processing page to retry it.'
            : `This guide is currently at the "${guide.statusLabel}" stage. Open the processing page to follow its progress.`
        }
        primaryHref={`/processing/${guide.id}`}
        primaryLabel="Open processing page"
      />
    );
  }

  const hasContent =
    guide.template === 'leetcode'
      ? Boolean(guide.leetcode)
      : guide.template === 'tutorial'
        ? Boolean(guide.tutorial)
        : Boolean(guide.cookbook);

  if (!hasContent) {
    return (
      <GuideMessage
        title="Guide content unavailable"
        description="This guide record is missing its structured content. Try deleting it from My Guides and uploading the video again."
        primaryHref="/my-guides"
        primaryLabel="Back to My Guides"
      />
    );
  }

  const canEdit =
    Boolean(user?.userId) && Boolean(guide.ownerId) && user?.userId === guide.ownerId;
  const actionInFlight = isVisibilityBusy || isDeleteBusy;

  const handleToggleVisibility = async () => {
    if (!canEdit || actionInFlight) return;
    setIsVisibilityBusy(true);
    setActionError(null);
    try {
      const result = await updateGuideVisibility(guide.id, !guide.isPublic);
      setGuide((prev) =>
        prev ? { ...prev, isPublic: result.isPublic } : prev
      );
    } catch (err) {
      setActionError(getErrorMessage(err));
    } finally {
      setIsVisibilityBusy(false);
    }
  };

  const handleDelete = async () => {
    if (!canEdit || actionInFlight) return;
    const confirmed =
      typeof window !== 'undefined' &&
      window.confirm(
        `Delete "${guide.title}"? This removes the guide, its uploaded video, and its extracted frames.`
      );
    if (!confirmed) return;
    setIsDeleteBusy(true);
    setActionError(null);
    try {
      await deleteGuide(guide.id);
      router.push('/my-guides');
    } catch (err) {
      setActionError(getErrorMessage(err));
      setIsDeleteBusy(false);
    }
  };

  const sharedProps = {
    guide,
    initialSeconds: Number.isFinite(initialSeconds) ? initialSeconds : undefined,
    canEdit,
    onToggleVisibility: () => void handleToggleVisibility(),
    onDelete: () => void handleDelete(),
    isVisibilityBusy,
    isDeleteBusy,
    actionError,
  };

  if (guide.template === 'leetcode' && guide.leetcode) {
    return <LeetCodeGuideView {...sharedProps} />;
  }

  if (guide.template === 'tutorial' && guide.tutorial) {
    return <TutorialGuideView {...sharedProps} />;
  }

  return <CookbookGuideView {...sharedProps} />;
}
