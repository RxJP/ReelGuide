'use client';

import { useEffect, useState } from 'react';
import { ArrowDown, Play } from 'lucide-react';
import type { GuideRecord } from '@/lib/types';
import { formatSecondsToMMSS } from '@/lib/video-utils';
import { EditorialImage } from './EditorialImage';
import { GuideToolbar } from './GuideToolbar';
import {
  VideoCompanionPlayer,
  type CompanionSeekTarget,
} from './VideoCompanionPlayer';

interface TutorialGuideViewProps {
  guide: GuideRecord;
  initialSeconds?: number;
  canEdit: boolean;
  onToggleVisibility: () => void;
  onDelete: () => void;
  isVisibilityBusy?: boolean;
  isDeleteBusy?: boolean;
  actionError?: string | null;
}

export function TutorialGuideView({
  guide,
  initialSeconds,
  canEdit,
  onToggleVisibility,
  onDelete,
  isVisibilityBusy,
  isDeleteBusy,
  actionError,
}: TutorialGuideViewProps) {
  const tutorial = guide.tutorial!;
  const firstStep = tutorial.steps[0];
  const defaultTarget: CompanionSeekTarget =
    typeof initialSeconds === 'number' && initialSeconds > 0
      ? {
          seekSeconds: initialSeconds,
          seekTime: formatSecondsToMMSS(initialSeconds),
          frameUrl: firstStep?.frameUrl || guide.coverImage,
          progressPct: Math.min(
            100,
            Math.round(
              (initialSeconds / Math.max(1, guide.durationSeconds)) * 100
            )
          ),
          chapter: firstStep?.chapter ?? 'Overview',
        }
      : {
          seekSeconds: firstStep?.seekSeconds ?? 0,
          seekTime: firstStep?.seekTime ?? '00:00',
          frameUrl: firstStep?.frameUrl || guide.coverImage,
          progressPct: firstStep?.progressPct ?? 2,
          chapter: firstStep?.chapter ?? '01 · Overview',
        };

  const [activeTarget, setActiveTarget] =
    useState<CompanionSeekTarget>(defaultTarget);
  const [seekNonce, setSeekNonce] = useState(0);
  const [readingPct, setReadingPct] = useState(8);
  const [activeSection, setActiveSection] = useState('overview');

  useEffect(() => {
    const handleScroll = () => {
      const docHeight =
        document.documentElement.scrollHeight - window.innerHeight;
      if (docHeight > 0) {
        const pct = Math.min(
          100,
          Math.max(8, Math.round((window.scrollY / docHeight) * 100))
        );
        setReadingPct(pct);
      }

      const ids = ['overview', 'takeaways', 'walkthrough', 'notes'];
      for (const id of [...ids].reverse()) {
        const el = document.getElementById(id);
        if (el && el.getBoundingClientRect().top <= 180) {
          setActiveSection(id);
          break;
        }
      }
    };

    window.addEventListener('scroll', handleScroll, { passive: true });
    return () => window.removeEventListener('scroll', handleScroll);
  }, []);

  const triggerSeek = (target: CompanionSeekTarget) => {
    setActiveTarget(target);
    setSeekNonce((n) => n + 1);
  };

  return (
    <main className="flex-1 max-w-[1360px] w-full mx-auto px-4 md:px-8 py-6">
      <GuideToolbar
        backHref="/"
        backLabel="Back to Explore"
        isPublic={guide.isPublic}
        canEdit={canEdit}
        onToggleVisibility={onToggleVisibility}
        onDelete={onDelete}
        isVisibilityBusy={isVisibilityBusy}
        isDeleteBusy={isDeleteBusy}
        actionError={actionError}
        variant="tutorial"
      />

      {/* Sticky Tutorial Chapter Navigation + Reading Progress */}
      <nav
        aria-label="Tutorial sections"
        className="sticky top-16 z-20 bg-light-surface border-b border-light-outline-variant mb-8 no-print"
      >
        <div className="flex items-center justify-between gap-4 py-2 overflow-x-auto">
          <div className="flex items-center gap-6">
            {[
              { id: 'overview', label: 'Overview' },
              { id: 'takeaways', label: 'Takeaways' },
              { id: 'walkthrough', label: 'Walkthrough' },
              { id: 'notes', label: 'Notes' },
            ].map((item) => {
              const active = activeSection === item.id;
              return (
                <a
                  key={item.id}
                  href={`#${item.id}`}
                  onClick={() => setActiveSection(item.id)}
                  className={`font-label text-xs font-semibold uppercase tracking-wider pb-0.5 whitespace-nowrap transition-colors duration-150 ${
                    active
                      ? 'text-light-on-surface border-b-2 border-light-accent-burgundy'
                      : 'text-light-on-surface-variant hover:text-light-on-surface'
                  }`}
                >
                  {item.label}
                </a>
              );
            })}
          </div>
          <span className="hidden sm:inline font-mono text-xs font-medium text-light-on-surface-variant whitespace-nowrap">
            {tutorial.editionNumber}
          </span>
        </div>
        <div className="w-full h-0.5 bg-light-surface-container">
          <div
            className="h-full bg-light-accent-pink transition-all duration-150"
            style={{ width: `${readingPct}%` }}
          />
        </div>
      </nav>

      {/* 12-Column Field Guide Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
        {/* 1. TUTORIAL COVER SPREAD */}
        <section
          id="overview"
          className="lg:col-span-8 print-full bg-light-surface-container-low border border-light-primary rounded-lg overflow-hidden"
        >
          <div className="grid grid-cols-1 md:grid-cols-12">
            {/* Asymmetric Typography Column */}
            <div className="md:col-span-7 p-8 flex flex-col justify-between gap-6 border-b md:border-b-0 md:border-r border-light-primary">
              <div className="flex flex-col gap-4">
                <div className="flex items-center justify-between gap-2">
                  <span className="px-2.5 py-1 rounded-sm bg-light-accent-pink text-light-on-accent-pink border border-light-primary font-label text-xs font-semibold uppercase tracking-wider">
                    {tutorial.kicker}
                  </span>
                  <span className="font-mono text-xs font-medium text-light-on-surface-variant">
                    {tutorial.editionNumber}
                  </span>
                </div>

                <h1 className="font-headline text-[32px] leading-[36px] lg:text-[48px] lg:leading-[54px] tracking-[-1px] font-semibold text-light-on-surface text-balance">
                  {tutorial.headlinePrefix} <br />
                  <span className="italic text-light-accent-burgundy">
                    {tutorial.headlineItalic}
                  </span>
                </h1>

                <p className="font-body text-lg leading-7 text-light-on-surface-variant text-pretty max-w-prose">
                  {tutorial.summary}
                </p>
              </div>

              <div className="flex flex-col gap-4 pt-4 border-t border-light-outline-variant">
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <span className="font-label text-xs font-semibold uppercase tracking-wider text-light-on-surface-variant block">
                      Estimated Time
                    </span>
                    <span className="font-headline text-xl font-semibold text-light-on-surface tabular-nums">
                      {tutorial.estimatedTime}
                    </span>
                  </div>
                  <div>
                    <span className="font-label text-xs font-semibold uppercase tracking-wider text-light-on-surface-variant block">
                      Level
                    </span>
                    <span className="font-headline text-xl font-semibold text-light-on-surface">
                      {tutorial.level}
                    </span>
                  </div>
                </div>

                <div className="pt-1 no-print">
                  <a
                    href="#walkthrough"
                    className="inline-flex items-center gap-2 px-5 py-2.5 rounded-sm bg-light-primary text-light-on-primary border border-light-primary hover:bg-light-accent-burgundy hover:border-light-accent-burgundy font-label text-sm font-semibold transition-colors duration-150"
                  >
                    <span>Start Walkthrough</span>
                    <ArrowDown className="w-4 h-4" aria-hidden="true" />
                  </a>
                </div>
              </div>
            </div>

            {/* Hero Photograph Column */}
            <div className="md:col-span-5 relative group overflow-hidden min-h-[300px] md:min-h-full">
              <EditorialImage
                src={guide.coverImage}
                alt={guide.title}
                fallbackTitle={guide.title}
                className="w-full h-full object-cover group-hover:scale-[1.03] transition-transform duration-300"
              />
            </div>
          </div>
        </section>

        {/* 2. STICKY COMPANION VIDEO PLAYER */}
        <aside className="lg:col-span-4 lg:row-span-4 lg:sticky lg:top-28 flex flex-col gap-4 no-print">
          <VideoCompanionPlayer
            guideId={guide.id}
            videoUrl={guide.videoUrl}
            title={guide.title}
            duration={guide.duration}
            durationSeconds={guide.durationSeconds}
            variant="tutorial"
            activeTarget={activeTarget}
            seekNonce={seekNonce}
          />

          <div className="bg-light-surface-container-low border border-light-outline-variant rounded-lg p-4 grid grid-cols-2 gap-4">
            <div>
              <span className="font-label text-xs font-semibold uppercase tracking-wider text-light-on-surface-variant block">
                Steps
              </span>
              <span className="font-mono text-sm text-light-on-surface font-bold mt-1 block tabular-nums">
                {tutorial.steps.length}
              </span>
            </div>
            <div>
              <span className="font-label text-xs font-semibold uppercase tracking-wider text-light-on-surface-variant block">
                Takeaways
              </span>
              <span className="font-mono text-sm text-light-on-surface font-bold mt-1 block tabular-nums">
                {tutorial.keyTakeaways.length}
              </span>
            </div>
          </div>
        </aside>

        {/* 3. KEY TAKEAWAYS */}
        <section
          id="takeaways"
          aria-labelledby="takeaways-heading"
          className="lg:col-span-8 print-full bg-light-accent-pink border border-light-primary rounded-lg p-6 md:p-8 flex flex-col gap-6"
        >
          <div className="flex items-baseline justify-between gap-2 border-b border-light-primary pb-4">
            <div className="flex items-baseline gap-4">
              <span className="font-headline text-[30px] leading-none font-semibold text-light-accent-burgundy tabular-nums">
                I.
              </span>
              <div>
                <span className="font-label text-xs font-semibold uppercase tracking-wider text-light-accent-burgundy block">
                  Before You Begin
                </span>
                <h2
                  id="takeaways-heading"
                  className="font-headline text-[26px] lg:text-[36px] leading-[1.16] font-semibold text-light-on-accent-pink"
                >
                  Key Takeaways
                </h2>
              </div>
            </div>
            <span className="hidden sm:inline font-mono text-xs font-medium text-light-on-accent-pink tabular-nums">
              {tutorial.keyTakeaways.length} points
            </span>
          </div>

          <ol className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {tutorial.keyTakeaways.map((takeaway, idx) => (
              <li
                key={idx}
                className="bg-light-surface border border-light-primary rounded-sm p-4 flex flex-col gap-2"
              >
                <span className="font-headline text-2xl leading-none font-semibold text-light-accent-burgundy tabular-nums">
                  {String(idx + 1).padStart(2, '0')}
                </span>
                <p className="font-body text-[15px] leading-6 text-light-on-surface">
                  {takeaway}
                </p>
              </li>
            ))}
          </ol>
        </section>

        {/* 4. STEP-BY-STEP WALKTHROUGH */}
        <section
          id="walkthrough"
          aria-labelledby="walkthrough-heading"
          className="lg:col-span-8 print-full flex flex-col gap-6"
        >
          <div className="flex items-baseline gap-4 pb-4 border-b border-light-primary">
            <span className="font-headline text-[30px] leading-none font-semibold text-light-accent-orange tabular-nums">
              II.
            </span>
            <div>
              <span className="font-label text-xs font-semibold uppercase tracking-wider text-light-accent-burgundy block">
                Follow Along
              </span>
              <h2
                id="walkthrough-heading"
                className="font-headline text-[26px] lg:text-[36px] leading-[1.16] font-semibold text-light-on-surface"
              >
                Step-by-Step Walkthrough
              </h2>
            </div>
          </div>

          <div className="flex flex-col gap-6">
            {tutorial.steps.map((step, idx) => {
              const isReversed = idx % 2 === 1;
              const seekTarget: CompanionSeekTarget = {
                seekSeconds: step.seekSeconds,
                seekTime: step.seekTime,
                frameUrl: step.frameUrl,
                progressPct: step.progressPct,
                chapter: step.chapter,
              };

              return (
                <article
                  key={step.stepNumber}
                  className="bg-light-surface border border-light-outline-variant rounded-lg p-6 md:p-8 flex flex-col gap-5"
                >
                  <div className="flex flex-wrap items-start justify-between gap-4">
                    <div className="flex items-start gap-4">
                      <span className="w-11 h-11 rounded-full bg-light-accent-pink text-light-on-accent-pink border border-light-primary flex items-center justify-center font-headline text-lg font-semibold tabular-nums shrink-0">
                        {step.stepNumber}
                      </span>
                      <div className="flex flex-col gap-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="px-2 py-0.5 rounded-sm bg-light-surface-butter text-light-on-surface-butter border border-light-primary font-label text-xs font-semibold uppercase tracking-wider">
                            {step.sectionTag}
                          </span>
                          <span className="font-mono text-xs font-medium text-light-on-surface-variant">
                            {step.chapter}
                          </span>
                        </div>
                        <h3 className="font-headline text-2xl leading-[30px] font-semibold text-light-on-surface">
                          {step.title}
                        </h3>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => triggerSeek(seekTarget)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-sm bg-light-surface-butter border border-light-primary font-mono text-xs font-medium text-light-on-surface-butter tabular-nums shrink-0 hover:bg-light-accent-pink transition-colors duration-150 cursor-pointer no-print"
                    >
                      <Play className="w-3 h-3" aria-hidden="true" />
                      <span>{step.seekTime}</span>
                    </button>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-12 gap-5 items-center">
                    <div
                      className={`md:col-span-6 flex flex-col gap-4 ${
                        isReversed ? 'md:order-2' : ''
                      }`}
                    >
                      <p className="font-body text-[15px] leading-6 text-light-on-surface-variant max-w-prose">
                        {step.description}
                      </p>
                      <div className="no-print">
                        <button
                          type="button"
                          onClick={() => triggerSeek(seekTarget)}
                          className="inline-flex items-center gap-2 px-4 py-2 rounded-sm bg-light-surface-butter border border-light-primary hover:bg-light-accent-pink font-label text-xs font-semibold text-light-on-surface-butter transition-colors duration-150 cursor-pointer"
                        >
                          <span>WATCH THIS STEP →</span>
                          <span className="font-mono text-xs font-medium tabular-nums">
                            {step.seekTime}
                          </span>
                        </button>
                      </div>
                    </div>

                    <div
                      className={`md:col-span-6 group overflow-hidden rounded-sm border border-light-primary ${
                        isReversed ? 'md:order-1' : ''
                      }`}
                    >
                      <EditorialImage
                        src={step.frameUrl}
                        alt={step.title}
                        fallbackTitle={step.title}
                        className="w-full aspect-video object-cover group-hover:scale-[1.03] transition-transform duration-300"
                      />
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        </section>

        {/* 5. TIPS & NOTES */}
        <section
          id="notes"
          aria-labelledby="notes-heading"
          className="lg:col-span-8 print-full bg-light-primary text-light-on-primary border border-light-primary rounded-lg p-6 md:p-8 flex flex-col gap-6"
        >
          <div className="flex items-baseline justify-between gap-2 border-b border-light-outline pb-4">
            <div>
              <span className="font-label text-xs font-semibold uppercase tracking-wider text-light-accent-pink block">
                Margin Annotations
              </span>
              <h2
                id="notes-heading"
                className="font-headline text-[26px] lg:text-[36px] leading-[1.16] font-semibold text-light-on-primary"
              >
                Tips &amp; Notes
              </h2>
            </div>
            <span className="font-mono text-xs font-medium text-light-outline-variant">
              Field Notes
            </span>
          </div>

          <blockquote className="font-headline italic text-2xl leading-[32px] text-light-surface-butter py-4 border-y border-light-outline">
            {tutorial.tipQuote}
          </blockquote>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {tutorial.notes.map((note) => (
              <div
                key={note.label}
                className={`border rounded-sm p-4 flex flex-col gap-1 ${
                  note.tone === 'pink'
                    ? 'bg-light-accent-pink text-light-on-accent-pink border-light-primary'
                    : 'bg-light-surface text-light-on-surface border-light-primary'
                }`}
              >
                <span
                  className={`font-label text-xs font-semibold uppercase tracking-wider ${
                    note.tone === 'pink'
                      ? 'text-light-on-accent-pink'
                      : 'text-light-accent-burgundy'
                  }`}
                >
                  {note.label}
                </span>
                <p className="font-body text-[15px] leading-6">{note.text}</p>
              </div>
            ))}
          </div>
        </section>
      </div>
    </main>
  );
}
