'use client';

import { useState } from 'react';
import Link from 'next/link';
import {
  ArrowLeft,
  Check,
  Eye,
  Globe,
  Lock,
  Printer,
  Share2,
  Trash2,
} from 'lucide-react';

interface GuideToolbarProps {
  backHref?: string;
  backLabel: string;
  isPublic: boolean;
  canEdit?: boolean;
  onToggleVisibility?: () => void;
  onDelete?: () => void;
  isVisibilityBusy?: boolean;
  isDeleteBusy?: boolean;
  actionError?: string | null;
  variant: 'cookbook' | 'leetcode' | 'tutorial';
}

export function GuideToolbar({
  backHref = '/',
  backLabel,
  isPublic,
  canEdit = false,
  onToggleVisibility,
  onDelete,
  isVisibilityBusy = false,
  isDeleteBusy = false,
  actionError,
  variant,
}: GuideToolbarProps) {
  const [copied, setCopied] = useState(false);

  const handleShare = () => {
    if (typeof window !== 'undefined' && navigator.clipboard) {
      navigator.clipboard.writeText(window.location.href).catch(() => {});
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  };

  const visibilityButtonClass =
    'inline-flex items-center gap-1.5 px-3.5 py-2 rounded-sm bg-light-surface-container-low text-light-on-surface border border-light-outline-variant hover:border-light-primary font-label text-xs font-semibold transition-colors duration-150 cursor-pointer whitespace-nowrap disabled:opacity-60 disabled:cursor-not-allowed';

  const visibilityIconClass =
    variant === 'cookbook'
      ? 'text-light-success'
      : variant === 'tutorial'
        ? 'text-light-accent-burgundy'
        : 'text-light-accent-olive';

  return (
    <div className="no-print">
      <div
        className={`flex flex-wrap items-center justify-between gap-4 border-b border-light-outline-variant ${
          variant === 'cookbook' || variant === 'tutorial'
            ? 'pb-4'
            : 'pb-6 mb-8'
        }`}
      >
        <Link
          href={backHref}
          className="inline-flex items-center gap-1.5 font-label text-sm font-semibold text-light-on-surface-variant hover:text-light-on-surface whitespace-nowrap"
        >
          <ArrowLeft className="w-4 h-4" aria-hidden="true" />
          <span>{backLabel}</span>
        </Link>

        <div className="flex flex-wrap items-center gap-2">
          {canEdit && onToggleVisibility ? (
            <button
              type="button"
              onClick={onToggleVisibility}
              disabled={isVisibilityBusy || isDeleteBusy}
              aria-busy={isVisibilityBusy}
              title={
                isPublic
                  ? 'Visible in Explore. Click to make private.'
                  : 'Private draft. Click to publish to Explore.'
              }
              className={visibilityButtonClass}
            >
              {isPublic ? (
                <Globe
                  className={`w-4 h-4 ${visibilityIconClass}`}
                  aria-hidden="true"
                />
              ) : (
                <Lock
                  className="w-4 h-4 text-light-on-surface-variant"
                  aria-hidden="true"
                />
              )}
              <span>
                {isVisibilityBusy
                  ? 'Updating…'
                  : isPublic
                    ? 'Public Guide'
                    : 'Private Draft'}
              </span>
            </button>
          ) : (
            <span
              title="Only the guide owner can change visibility or delete this guide."
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-sm bg-light-surface-container-low text-light-on-surface-variant border border-light-outline-variant font-label text-xs font-semibold whitespace-nowrap"
            >
              {isPublic ? (
                <Globe className="w-4 h-4" aria-hidden="true" />
              ) : (
                <Lock className="w-4 h-4" aria-hidden="true" />
              )}
              <span>{isPublic ? 'Public Guide' : 'Private'}</span>
              <span className="inline-flex items-center gap-1 pl-1.5 ml-0.5 border-l border-light-outline-variant text-light-on-surface-variant">
                <Eye className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Read-only</span>
              </span>
            </span>
          )}

          {canEdit && onDelete ? (
            <button
              type="button"
              onClick={onDelete}
              disabled={isDeleteBusy || isVisibilityBusy}
              aria-busy={isDeleteBusy}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-sm bg-light-surface text-light-error border border-light-error hover:bg-light-error-container font-label text-xs font-semibold transition-colors duration-150 cursor-pointer whitespace-nowrap disabled:opacity-60 disabled:cursor-not-allowed"
            >
              <Trash2 className="w-4 h-4" aria-hidden="true" />
              <span>{isDeleteBusy ? 'Deleting…' : 'Delete'}</span>
            </button>
          ) : null}

          <button
            type="button"
            onClick={handleShare}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-sm bg-light-surface text-light-on-surface border border-light-outline-variant hover:border-light-primary font-label text-xs font-semibold transition-colors duration-150 cursor-pointer whitespace-nowrap"
          >
            {copied ? (
              <Check className="w-4 h-4 text-light-success" aria-hidden="true" />
            ) : (
              <Share2 className="w-4 h-4" aria-hidden="true" />
            )}
            <span>{copied ? 'Link Copied' : 'Share'}</span>
          </button>

          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-sm bg-light-accent-burgundy text-light-on-accent-burgundy border border-light-accent-burgundy hover:bg-light-primary transition-colors duration-150 cursor-pointer whitespace-nowrap"
          >
            <Printer className="w-4 h-4" aria-hidden="true" />
            <span className="font-label text-sm font-semibold">
              Print / Export PDF
            </span>
          </button>
        </div>
      </div>

      {actionError ? (
        <div
          role="alert"
          className={`${
            variant === 'cookbook' || variant === 'tutorial'
              ? 'mt-4'
              : 'mb-4'
          } px-4 py-3 rounded-sm bg-light-error-container border border-light-error font-body text-sm text-light-on-error-container`}
        >
          {actionError}
        </div>
      ) : null}
    </div>
  );
}
