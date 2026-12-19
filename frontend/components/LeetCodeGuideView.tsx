'use client';

import { useState } from 'react';
import { Check, Copy, Play } from 'lucide-react';
import type { GuideRecord } from '@/lib/types';
import { formatSecondsToMMSS } from '@/lib/video-utils';
import { EditorialImage } from './EditorialImage';
import { GuideToolbar } from './GuideToolbar';
import {
  VideoCompanionPlayer,
  type CompanionSeekTarget,
} from './VideoCompanionPlayer';

interface LeetCodeGuideViewProps {
  guide: GuideRecord;
  initialSeconds?: number;
  canEdit: boolean;
  onToggleVisibility: () => void;
  onDelete: () => void;
  isVisibilityBusy?: boolean;
  isDeleteBusy?: boolean;
  actionError?: string | null;
}

function renderInlineCodeProse(text: string) {
  const parts = text.split(/(`[^`]+`)/g);
  return parts.map((part, idx) => {
    if (part.startsWith('`') && part.endsWith('`')) {
      return (
        <code
          key={idx}
          className="font-mono text-xs bg-light-surface-container-low px-1.5 py-0.5 rounded-sm border border-light-outline-variant"
        >
          {part.slice(1, -1)}
        </code>
      );
    }
    return <span key={idx}>{part}</span>;
  });
}

function renderHighlightedPython(code: string) {
  const keywords = new Set([
    'def',
    'for',
    'in',
    'if',
    'else',
    'elif',
    'return',
    'while',
    'and',
    'or',
    'not',
  ]);
  return code.split('\n').map((line, lineIdx) => {
    const tokens = line.split(/(\b[a-zA-Z_][a-zA-Z0-9_]*\b)/g);
    return (
      <div key={lineIdx}>
        {tokens.map((token, idx) => {
          if (keywords.has(token)) {
            return (
              <span key={idx} className="text-light-accent-pink">
                {token}
              </span>
            );
          }
          if (
            line.trimStart().startsWith('def ') &&
            idx > 0 &&
            tokens[idx - 2] === 'def'
          ) {
            return (
              <span key={idx} className="text-light-surface-butter">
                {token}
              </span>
            );
          }
          return <span key={idx}>{token}</span>;
        })}
      </div>
    );
  });
}

export function LeetCodeGuideView({
  guide,
  initialSeconds,
  canEdit,
  onToggleVisibility,
  onDelete,
  isVisibilityBusy,
  isDeleteBusy,
  actionError,
}: LeetCodeGuideViewProps) {
  const lc = guide.leetcode!;
  const defaultTarget: CompanionSeekTarget =
    typeof initialSeconds === 'number' && initialSeconds > 0
      ? {
          seekSeconds: initialSeconds,
          seekTime: formatSecondsToMMSS(initialSeconds),
          frameUrl: guide.coverImage,
          progressPct: Math.min(
            100,
            Math.round(
              (initialSeconds / Math.max(1, guide.durationSeconds)) * 100
            )
          ),
        }
      : {
          seekSeconds: lc.steps[1]?.seekSeconds ?? lc.steps[0]?.seekSeconds ?? 135,
          seekTime: lc.steps[1]?.seekTime ?? lc.steps[0]?.seekTime ?? '02:15',
          frameUrl: guide.coverImage,
          progressPct: lc.steps[1]?.progressPct ?? 28,
        };

  const [activeTarget, setActiveTarget] =
    useState<CompanionSeekTarget>(defaultTarget);
  const [seekNonce, setSeekNonce] = useState(0);
  const [copiedCode, setCopiedCode] = useState(false);

  const handleCopyCode = () => {
    if (typeof window !== 'undefined' && navigator.clipboard) {
      navigator.clipboard.writeText(lc.codeSnippet).catch(() => {});
    }
    setCopiedCode(true);
    window.setTimeout(() => setCopiedCode(false), 1600);
  };

  const triggerSeek = (target: CompanionSeekTarget) => {
    setActiveTarget(target);
    setSeekNonce((n) => n + 1);
  };

  return (
    <main className="flex-1 max-w-[1360px] w-full mx-auto px-4 md:px-8 py-8">
      <GuideToolbar
        backHref="/"
        backLabel="Back to Archive"
        isPublic={guide.isPublic}
        canEdit={canEdit}
        onToggleVisibility={onToggleVisibility}
        onDelete={onDelete}
        isVisibilityBusy={isVisibilityBusy}
        isDeleteBusy={isDeleteBusy}
        actionError={actionError}
        variant="leetcode"
      />

      {/* Two-Column Detail Layout */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
        {/* Left Column: Sticky Original Video Player */}
        <aside className="lg:col-span-5 lg:sticky lg:top-24 flex flex-col gap-4 no-print">
          <VideoCompanionPlayer
            guideId={guide.id}
            videoUrl={guide.videoUrl}
            title={guide.title}
            duration={guide.duration}
            durationSeconds={guide.durationSeconds}
            variant="leetcode"
            activeTarget={activeTarget}
            seekNonce={seekNonce}
          />

          {/* Complexity Quick-Ref Card */}
          <div className="bg-light-surface-container-low border border-light-outline-variant rounded-lg p-4 grid grid-cols-2 gap-4">
            <div>
              <span className="font-label text-xs font-semibold uppercase tracking-wider text-light-on-surface-variant block">
                Time Complexity
              </span>
              <span className="font-mono text-sm text-light-on-surface font-bold mt-1 block tabular-nums">
                {lc.timeComplexity}
              </span>
            </div>
            <div>
              <span className="font-label text-xs font-semibold uppercase tracking-wider text-light-on-surface-variant block">
                Space Complexity
              </span>
              <span className="font-mono text-sm text-light-on-surface font-bold mt-1 block tabular-nums">
                {lc.spaceComplexity}
              </span>
            </div>
          </div>
        </aside>

        {/* Right Column: Structured LeetCode Report */}
        <article className="lg:col-span-7 print-full flex flex-col gap-8">
          {/* Problem Masthead */}
          <header className="flex flex-col gap-4 pb-8 border-b border-light-outline-variant">
            <div className="flex flex-wrap items-center gap-2">
              <span className="px-2.5 py-0.5 rounded-sm bg-light-success-container text-light-on-success-container border border-light-success font-label text-xs font-semibold uppercase tracking-wider">
                {lc.difficulty}
              </span>
              <span className="font-mono text-xs font-medium text-light-on-surface-variant">
                {lc.topicTag} · {lc.languageLabel}
              </span>
            </div>

            <h1 className="font-headline text-[30px] leading-[34px] lg:text-[48px] lg:leading-[54px] tracking-[-1px] font-semibold text-light-on-surface">
              {lc.problemNumberTitle}
            </h1>

            <div className="bg-light-surface-container-low border border-light-outline-variant rounded-lg p-6">
              <span className="font-label text-xs font-semibold uppercase tracking-wider text-light-accent-burgundy block mb-1">
                Problem Statement
              </span>
              <p className="font-body text-[15px] leading-6 text-light-on-surface max-w-prose">
                {renderInlineCodeProse(lc.problemStatement)}
              </p>
            </div>
          </header>

          {/* Approach Summary & Key Insight */}
          <section className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="bg-light-surface border border-light-outline-variant rounded-lg p-6 flex flex-col gap-1">
              <span className="font-label text-xs font-semibold uppercase tracking-wider text-light-success">
                Approach Summary
              </span>
              <p className="font-body text-[15px] leading-6 text-light-on-surface-variant">
                {renderInlineCodeProse(lc.approachSummary)}
              </p>
            </div>

            <div className="bg-light-surface-butter border border-light-primary rounded-lg p-6 flex flex-col gap-1">
              <span className="font-label text-xs font-semibold uppercase tracking-wider text-light-on-surface-butter">
                Key Insight
              </span>
              <p className="font-headline text-xl leading-[26px] font-semibold text-light-on-surface-butter">
                {lc.keyInsight}
              </p>
            </div>
          </section>

          {/* Step-by-Step Explanation */}
          <section
            aria-labelledby="explanation-heading"
            className="flex flex-col gap-6"
          >
            <div className="flex items-baseline justify-between border-b border-light-outline-variant pb-2">
              <h2
                id="explanation-heading"
                className="font-headline text-[26px] lg:text-[36px] leading-[1.16] font-semibold text-light-on-surface"
              >
                Step-by-Step Walkthrough
              </h2>
              <span className="font-mono text-xs font-medium text-light-on-surface-variant tabular-nums">
                {lc.steps.length + 1} moments
              </span>
            </div>

            {lc.steps.map((step) => (
              <div
                key={step.stepNumber}
                className="bg-light-surface border border-light-outline-variant rounded-lg p-6 flex flex-col gap-4"
              >
                <div className="flex items-start justify-between gap-4">
                  <div className="flex items-baseline gap-4">
                    <span className="font-headline text-[30px] leading-none font-semibold text-light-accent-olive tabular-nums">
                      {step.stepNumber}
                    </span>
                    <h3 className="font-headline text-2xl leading-[30px] font-semibold text-light-on-surface">
                      {step.title}
                    </h3>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      triggerSeek({
                        seekSeconds: step.seekSeconds,
                        seekTime: step.seekTime,
                        frameUrl: step.frameUrl,
                        progressPct: step.progressPct,
                      })
                    }
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-sm bg-light-surface-butter border border-light-primary font-mono text-xs font-medium text-light-on-surface-butter tabular-nums shrink-0 hover:bg-light-accent-orange hover:text-light-on-accent-orange transition-colors duration-150 cursor-pointer no-print"
                  >
                    <Play className="w-3 h-3" aria-hidden="true" />
                    <span>{step.seekTime}</span>
                  </button>
                </div>

                <p className="font-body text-[15px] leading-6 text-light-on-surface-variant max-w-prose">
                  {renderInlineCodeProse(step.description)}
                </p>

                <div className="overflow-hidden rounded-sm border border-light-outline-variant aspect-video">
                  <EditorialImage
                    src={step.frameUrl}
                    alt={step.title}
                    fallbackTitle={step.title}
                    className="w-full h-full object-cover"
                  />
                </div>
              </div>
            ))}
          </section>

          {/* Extracted Code Block */}
          <section
            aria-labelledby="code-heading"
            className="flex flex-col gap-4"
          >
            <div className="flex items-center justify-between">
              <h2
                id="code-heading"
                className="font-headline text-2xl font-semibold text-light-on-surface"
              >
                Extracted Code
              </h2>
              <span className="px-2.5 py-0.5 rounded-sm bg-light-surface-container border border-light-outline-variant font-mono text-xs font-medium text-light-on-surface">
                {lc.languageLabel}
              </span>
            </div>

            <div className="bg-light-primary text-light-on-primary border border-light-primary rounded-lg overflow-hidden">
              <div className="px-4 py-2 border-b border-light-outline flex items-center justify-between">
                <span className="font-mono text-xs font-medium text-light-outline-variant tabular-nums">
                  {lc.codeFileName} · {lc.codeTimestamp}
                </span>
                <button
                  type="button"
                  onClick={handleCopyCode}
                  className="inline-flex items-center gap-1 px-3 py-1 rounded-sm bg-light-surface text-light-on-surface font-label text-xs font-semibold hover:bg-light-surface-butter transition-colors duration-150 cursor-pointer no-print"
                >
                  {copiedCode ? (
                    <Check className="w-3.5 h-3.5" aria-hidden="true" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                  )}
                  <span>{copiedCode ? 'Copied' : 'Copy'}</span>
                </button>
              </div>
              <pre className="p-6 overflow-x-auto font-mono text-sm leading-relaxed">
                <code>{renderHighlightedPython(lc.codeSnippet)}</code>
              </pre>
            </div>
          </section>

          {/* Edge Cases & Common Pitfalls */}
          <section className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="bg-light-surface-container-low border border-light-outline-variant rounded-lg p-6 flex flex-col gap-2">
              <h3 className="font-headline text-xl font-semibold text-light-on-surface">
                Edge Cases
              </h3>
              <ul className="list-disc pl-5 flex flex-col gap-1 font-body text-[15px] leading-6 text-light-on-surface-variant">
                {lc.edgeCases.map((item, idx) => (
                  <li key={idx}>{renderInlineCodeProse(item)}</li>
                ))}
              </ul>
            </div>

            <div className="bg-light-accent-pink border border-light-primary rounded-lg p-6 flex flex-col gap-2">
              <h3 className="font-headline text-xl font-semibold text-light-on-accent-pink">
                Common Pitfalls
              </h3>
              <ul className="list-disc pl-5 flex flex-col gap-1 font-body text-[15px] leading-6 text-light-on-accent-pink">
                {lc.pitfalls.map((item, idx) => (
                  <li key={idx}>{renderInlineCodeProse(item)}</li>
                ))}
              </ul>
            </div>
          </section>
        </article>
      </div>
    </main>
  );
}
