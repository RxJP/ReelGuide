'use client';

import { useEffect, useState } from 'react';
import { ArrowDown } from 'lucide-react';
import type { GuideRecord } from '@/lib/types';
import { formatSecondsToMMSS } from '@/lib/video-utils';
import { EditorialImage } from './EditorialImage';
import { GuideToolbar } from './GuideToolbar';
import {
  VideoCompanionPlayer,
  type CompanionSeekTarget,
} from './VideoCompanionPlayer';

interface CookbookGuideViewProps {
  guide: GuideRecord;
  initialSeconds?: number;
  canEdit: boolean;
  onToggleVisibility: () => void;
  onDelete: () => void;
  isVisibilityBusy?: boolean;
  isDeleteBusy?: boolean;
  actionError?: string | null;
}

export function CookbookGuideView({
  guide,
  initialSeconds,
  canEdit,
  onToggleVisibility,
  onDelete,
  isVisibilityBusy,
  isDeleteBusy,
  actionError,
}: CookbookGuideViewProps) {
  const cookbook = guide.cookbook!;
  const defaultTarget: CompanionSeekTarget =
    typeof initialSeconds === 'number' && initialSeconds > 0
      ? {
          seekSeconds: initialSeconds,
          seekTime: formatSecondsToMMSS(initialSeconds),
          frameUrl: cookbook.steps[0]?.frameUrl || guide.coverImage,
          progressPct: Math.min(
            100,
            Math.round(
              (initialSeconds / Math.max(1, guide.durationSeconds)) * 100
            )
          ),
          chapter: '02 · Shoyu Tare',
        }
      : {
          seekSeconds: cookbook.steps[0]?.seekSeconds ?? 135,
          seekTime: cookbook.steps[0]?.seekTime ?? '02:15',
          frameUrl: cookbook.steps[0]?.frameUrl || guide.coverImage,
          progressPct: cookbook.steps[0]?.progressPct ?? 18,
          chapter: cookbook.steps[0]?.chapter ?? '01 · Preparation',
        };

  const [activeTarget, setActiveTarget] =
    useState<CompanionSeekTarget>(defaultTarget);
  const [seekNonce, setSeekNonce] = useState(0);
  const [readingPct, setReadingPct] = useState(18);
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

      const ids = ['overview', 'ingredients', 'instructions', 'notes'];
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
        variant="cookbook"
      />

      {/* Sticky Recipe Chapter Navigation + Reading Progress */}
      <nav
        aria-label="Recipe sections"
        className="sticky top-16 z-20 bg-light-surface border-b border-light-outline-variant mb-8 no-print"
      >
        <div className="flex items-center justify-between gap-4 py-2 overflow-x-auto">
          <div className="flex items-center gap-6">
            {[
              { id: 'overview', label: 'Overview' },
              { id: 'ingredients', label: 'Ingredients' },
              { id: 'instructions', label: 'Instructions' },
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
                      ? 'text-light-on-surface border-b-2 border-light-accent-orange'
                      : 'text-light-on-surface-variant hover:text-light-on-surface'
                  }`}
                >
                  {item.label}
                </a>
              );
            })}
          </div>
          <span className="hidden sm:inline font-mono text-xs font-medium text-light-on-surface-variant whitespace-nowrap">
            {cookbook.editionNumber}
          </span>
        </div>
        <div className="w-full h-0.5 bg-light-surface-container">
          <div
            className="h-full bg-light-accent-orange transition-all duration-150"
            style={{ width: `${readingPct}%` }}
          />
        </div>
      </nav>

      {/* 12-Column Editorial Book Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
        {/* 1. RECIPE COVER SPREAD */}
        <section
          id="overview"
          className="lg:col-span-8 print-full bg-light-surface-container-low border border-light-primary rounded-lg overflow-hidden"
        >
          <div className="grid grid-cols-1 md:grid-cols-12">
            {/* Asymmetric Typography Column */}
            <div className="md:col-span-7 p-8 flex flex-col justify-between gap-6 border-b md:border-b-0 md:border-r border-light-primary">
              <div className="flex flex-col gap-4">
                <div className="flex items-center justify-between gap-2">
                  <span className="px-2.5 py-1 rounded-sm bg-light-surface-butter text-light-on-surface-butter border border-light-primary font-label text-xs font-semibold uppercase tracking-wider">
                    {cookbook.kicker}
                  </span>
                  <span className="font-mono text-xs font-medium text-light-on-surface-variant">
                    {cookbook.plateLabel}
                  </span>
                </div>

                <h1 className="font-headline text-[32px] leading-[36px] lg:text-[48px] lg:leading-[54px] tracking-[-1px] font-semibold text-light-on-surface text-balance">
                  {cookbook.headlinePrefix} <br />
                  <span className="italic text-light-accent-burgundy">
                    {cookbook.headlineItalic}
                  </span>
                </h1>

                <p className="font-body text-lg leading-7 text-light-on-surface-variant text-pretty max-w-prose">
                  {cookbook.summary}
                </p>
              </div>

              <div className="flex flex-col gap-4 pt-4 border-t border-light-outline-variant">
                <div className="grid grid-cols-3 gap-2">
                  <div>
                    <span className="font-label text-xs font-semibold uppercase tracking-wider text-light-on-surface-variant block">
                      Prep
                    </span>
                    <span className="font-headline text-xl font-semibold text-light-on-surface tabular-nums">
                      {cookbook.prepTime}
                    </span>
                  </div>
                  <div>
                    <span className="font-label text-xs font-semibold uppercase tracking-wider text-light-on-surface-variant block">
                      Cook
                    </span>
                    <span className="font-headline text-xl font-semibold text-light-on-surface tabular-nums">
                      {cookbook.cookTime}
                    </span>
                  </div>
                  <div>
                    <span className="font-label text-xs font-semibold uppercase tracking-wider text-light-on-surface-variant block">
                      Servings
                    </span>
                    <span className="font-headline text-xl font-semibold text-light-on-surface tabular-nums">
                      {cookbook.servings}
                    </span>
                  </div>
                </div>

                <div className="pt-1 no-print">
                  <a
                    href="#ingredients"
                    className="inline-flex items-center gap-2 px-5 py-2.5 rounded-sm bg-light-primary text-light-on-primary border border-light-primary hover:bg-light-accent-burgundy hover:border-light-accent-burgundy font-label text-sm font-semibold transition-colors duration-150"
                  >
                    <span>Read Recipe</span>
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
            variant="cookbook"
            activeTarget={activeTarget}
            seekNonce={seekNonce}
          />
        </aside>

        {/* 3. INGREDIENTS SPREAD */}
        <section
          id="ingredients"
          aria-labelledby="ingredients-heading"
          className="lg:col-span-8 print-full bg-light-surface border border-light-primary rounded-lg p-6 md:p-8 flex flex-col gap-6"
        >
          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-2 pb-4 border-b border-light-primary">
            <div className="flex items-baseline gap-4">
              <span className="font-headline text-[30px] leading-none font-semibold text-light-accent-orange tabular-nums">
                I.
              </span>
              <div>
                <span className="font-label text-xs font-semibold uppercase tracking-wider text-light-accent-burgundy block">
                  Mise en Place
                </span>
                <h2
                  id="ingredients-heading"
                  className="font-headline text-[26px] lg:text-[36px] leading-[1.16] font-semibold text-light-on-surface"
                >
                  The Ingredients
                </h2>
              </div>
            </div>
            <span className="font-mono text-xs font-medium text-light-on-surface-variant">
              {cookbook.yieldNote}
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-12 gap-6 items-start">
            <div className="md:col-span-8 grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-4">
              {cookbook.ingredients.map((ing) => (
                <button
                  key={`${ing.name}-${ing.seekTime}`}
                  type="button"
                  onClick={() =>
                    triggerSeek({
                      seekSeconds: ing.seekSeconds,
                      seekTime: ing.seekTime,
                      frameUrl: ing.frameUrl,
                      progressPct: ing.progressPct,
                      chapter: ing.chapter,
                    })
                  }
                  className="group text-left pb-2 border-b border-light-outline-variant hover:border-light-primary transition-colors duration-150 cursor-pointer"
                >
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="font-headline text-2xl font-semibold text-light-on-surface tabular-nums">
                      {ing.quantity}{' '}
                      <span className="text-xl font-normal">{ing.unit}</span>
                    </span>
                    <span className="font-mono text-xs font-medium text-light-accent-burgundy group-hover:underline tabular-nums">
                      {ing.seekTime} →
                    </span>
                  </div>
                  <p className="font-body text-[15px] font-medium text-light-on-surface mt-1">
                    {ing.name}
                  </p>
                  <p className="font-body text-xs text-light-on-surface-variant">
                    {ing.note}
                  </p>
                </button>
              ))}
            </div>

            {/* Editorial Ingredient Frame Plate */}
            <div className="md:col-span-4 bg-light-accent-orange border border-light-primary rounded-sm overflow-hidden">
              <div className="aspect-[4/3] overflow-hidden border-b border-light-primary">
                <EditorialImage
                  src={cookbook.keyComponentFrameUrl}
                  alt="Key recipe component frame"
                  fallbackTitle="Key Component"
                  className="w-full h-full object-cover"
                />
              </div>
              <div className="p-4">
                <span className="font-label text-xs font-semibold uppercase tracking-wider text-light-on-accent-orange block">
                  Key Component
                </span>
                <p className="font-body text-[15px] text-light-on-accent-orange mt-1">
                  {cookbook.keyComponentNote}
                </p>
              </div>
            </div>
          </div>
        </section>

        {/* 4. INSTRUCTIONS */}
        <section
          id="instructions"
          aria-labelledby="instructions-heading"
          className="lg:col-span-8 print-full flex flex-col gap-8"
        >
          <div className="flex items-baseline gap-4 pb-4 border-b border-light-primary">
            <span className="font-headline text-[30px] leading-none font-semibold text-light-accent-orange tabular-nums">
              II.
            </span>
            <div>
              <span className="font-label text-xs font-semibold uppercase tracking-wider text-light-accent-burgundy block">
                Step-by-Step Method
              </span>
              <h2
                id="instructions-heading"
                className="font-headline text-[26px] lg:text-[36px] leading-[1.16] font-semibold text-light-on-surface"
              >
                In the Kitchen
              </h2>
            </div>
          </div>

          {cookbook.steps.map((step) => {
            if (step.layout === 'full-plate') {
              return (
                <article
                  key={step.stepNumber}
                  className="flex flex-col gap-6 pb-8 border-b border-light-outline-variant"
                >
                  <div className="group overflow-hidden rounded-lg border border-light-primary">
                    <EditorialImage
                      src={step.frameUrl}
                      alt={step.title}
                      fallbackTitle={step.title}
                      className="w-full aspect-video object-cover group-hover:scale-[1.03] transition-transform duration-300"
                    />
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-12 gap-6 items-start">
                    <div className="md:col-span-5 flex flex-col gap-1">
                      <div className="flex items-center gap-2">
                        <span className="font-headline text-[30px] leading-none font-semibold text-light-accent-orange tabular-nums">
                          {step.stepNumber}
                        </span>
                        <span className="font-label text-xs font-semibold uppercase tracking-wider text-light-accent-burgundy">
                          — {step.sectionTag}
                        </span>
                      </div>
                      <h3 className="font-headline text-2xl leading-[30px] font-semibold text-light-on-surface">
                        {step.title}
                      </h3>
                    </div>

                    <div className="md:col-span-7 flex flex-col gap-4">
                      <p className="font-body text-[15px] leading-6 text-light-on-surface-variant max-w-prose">
                        {step.description}
                      </p>
                      <div className="no-print">
                        <button
                          type="button"
                          onClick={() =>
                            triggerSeek({
                              seekSeconds: step.seekSeconds,
                              seekTime: step.seekTime,
                              frameUrl: step.frameUrl,
                              progressPct: step.progressPct,
                              chapter: step.chapter,
                            })
                          }
                          className="inline-flex items-center gap-2 px-4 py-2 rounded-sm bg-light-surface-butter border border-light-primary hover:bg-light-accent-orange hover:text-light-on-accent-orange font-label text-xs font-semibold text-light-on-surface-butter transition-colors duration-150 cursor-pointer"
                        >
                          <span>WATCH THIS MOMENT →</span>
                          <span className="font-mono text-xs font-medium tabular-nums">
                            {step.seekTime}
                          </span>
                        </button>
                      </div>
                    </div>
                  </div>
                </article>
              );
            }

            const isReversed = step.layout === 'frame-left';

            return (
              <article
                key={step.stepNumber}
                className="grid grid-cols-1 md:grid-cols-12 gap-6 items-center pb-8 border-b border-light-outline-variant"
              >
                <div
                  className={`md:col-span-6 flex flex-col gap-4 ${
                    isReversed ? 'order-1 md:order-2' : ''
                  }`}
                >
                  <div className="flex items-center gap-2">
                    <span className="font-headline text-[30px] leading-none font-semibold text-light-accent-orange tabular-nums">
                      {step.stepNumber}
                    </span>
                    <span className="font-label text-xs font-semibold uppercase tracking-wider text-light-accent-burgundy">
                      — {step.sectionTag}
                    </span>
                  </div>
                  <h3 className="font-headline text-2xl leading-[30px] font-semibold text-light-on-surface">
                    {step.title}
                  </h3>
                  <p className="font-body text-[15px] leading-6 text-light-on-surface-variant max-w-prose">
                    {step.description}
                  </p>
                  <div className="pt-1 no-print">
                    <button
                      type="button"
                      onClick={() =>
                        triggerSeek({
                          seekSeconds: step.seekSeconds,
                          seekTime: step.seekTime,
                          frameUrl: step.frameUrl,
                          progressPct: step.progressPct,
                          chapter: step.chapter,
                        })
                      }
                      className="inline-flex items-center gap-2 px-4 py-2 rounded-sm bg-light-surface-butter border border-light-primary hover:bg-light-accent-orange hover:text-light-on-accent-orange font-label text-xs font-semibold text-light-on-surface-butter transition-colors duration-150 cursor-pointer"
                    >
                      <span>WATCH THIS MOMENT →</span>
                      <span className="font-mono text-xs font-medium tabular-nums">
                        {step.seekTime}
                      </span>
                    </button>
                  </div>
                </div>

                <div
                  className={`md:col-span-6 group overflow-hidden rounded-lg border border-light-primary ${
                    isReversed ? 'order-2 md:order-1' : ''
                  }`}
                >
                  <EditorialImage
                    src={step.frameUrl}
                    alt={step.title}
                    fallbackTitle={step.title}
                    className="w-full aspect-[4/3] object-cover group-hover:scale-[1.03] transition-transform duration-300"
                  />
                </div>
              </article>
            );
          })}
        </section>

        {/* 5. THE CHEF'S NOTE */}
        <section
          id="notes"
          aria-labelledby="notes-heading"
          className="lg:col-span-8 print-full bg-light-accent-olive text-light-on-accent-olive border border-light-primary rounded-lg p-6 md:p-8 flex flex-col gap-6"
        >
          <div className="flex items-baseline justify-between border-b border-light-primary pb-4">
            <div>
              <span className="font-label text-xs font-semibold uppercase tracking-wider text-light-on-accent-olive block">
                Margin Annotations
              </span>
              <h2
                id="notes-heading"
                className="font-headline text-[26px] lg:text-[36px] leading-[1.16] font-semibold text-light-on-accent-olive"
              >
                The Chef&apos;s Note
              </h2>
            </div>
            <span className="font-mono text-xs font-medium text-light-on-accent-olive">
              Substitutions &amp; Storage
            </span>
          </div>

          <blockquote className="font-headline italic text-2xl leading-[32px] text-light-on-accent-olive py-4 border-y border-light-on-accent-olive/40">
            {cookbook.chefQuote}
          </blockquote>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {cookbook.chefNotes.map((note) => (
              <div
                key={note.label}
                className={`border border-light-outline-variant rounded-sm p-4 flex flex-col gap-1 ${
                  note.tone === 'pink'
                    ? 'bg-light-accent-pink text-light-on-accent-pink'
                    : 'bg-light-surface text-light-on-surface'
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
