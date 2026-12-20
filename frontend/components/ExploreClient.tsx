'use client';

import { useState } from 'react';
import Link from 'next/link';
import { motion } from 'motion/react';
import { ArrowRight, Play } from 'lucide-react';
import { getErrorMessage } from '@/lib/api-client';
import { useExploreGuides } from '@/lib/use-guides';
import type { ExploreCategoryFilter, GuideRecord } from '@/lib/types';
import { EditorialImage } from './EditorialImage';

type FilterValue = ExploreCategoryFilter;

function getAspectClass(aspect?: GuideRecord['exploreAspect']) {
  if (aspect === '3/4') return 'aspect-[3/4]';
  if (aspect === 'video') return 'aspect-video';
  return 'aspect-[4/3]';
}

function getCategoryLabel(category: GuideRecord['category']) {
  if (category === 'cooking') return 'Cooking';
  if (category === 'programming') return 'Programming';
  return 'General';
}

function getCategoryPillClass(category: GuideRecord['category']) {
  if (category === 'cooking') {
    return 'bg-light-surface-butter text-light-on-surface-butter';
  }
  if (category === 'programming') {
    return 'bg-light-accent-olive text-light-on-accent-olive';
  }
  return 'bg-light-accent-pink text-light-on-accent-pink border border-light-primary';
}

function HeroCollageSkeleton() {
  return (
    <div
      role="status"
      aria-label="Loading featured guides"
      className="grid grid-cols-12 gap-4 items-start animate-pulse"
    >
      <div className="col-span-12 sm:col-span-7 bg-light-surface-container-low border border-light-outline-variant rounded-lg overflow-hidden">
        <div className="h-9 bg-light-surface border-b border-light-outline-variant" />
        <div className="aspect-[3/4] bg-light-surface-container" />
        <div className="p-4 bg-light-surface flex flex-col gap-2">
          <div className="h-5 w-3/4 bg-light-surface-container rounded-sm" />
          <div className="h-3 w-1/2 bg-light-surface-container rounded-sm" />
        </div>
      </div>
      <div className="col-span-12 sm:col-span-5 flex flex-col gap-4 lg:mt-8">
        <div className="bg-light-surface-container-low border border-light-outline-variant rounded-lg overflow-hidden">
          <div className="h-9 bg-light-surface border-b border-light-outline-variant" />
          <div className="aspect-[4/3] bg-light-surface-container" />
          <div className="p-4 bg-light-surface">
            <div className="h-5 w-2/3 bg-light-surface-container rounded-sm" />
          </div>
        </div>
        <div className="bg-light-surface-container-low border border-light-outline-variant rounded-lg p-4 flex flex-col gap-3">
          <div className="flex items-center justify-between">
            <div className="h-3 w-24 bg-light-surface-container rounded-sm" />
            <div className="h-5 w-12 bg-light-surface-container rounded-sm" />
          </div>
          <div className="h-6 w-full bg-light-surface-container rounded-sm" />
          <div className="h-6 w-4/5 bg-light-surface-container rounded-sm" />
          <div className="h-3 w-40 bg-light-surface-container rounded-sm" />
        </div>
      </div>
    </div>
  );
}

function ExploreMasonryCard({ guide }: { guide: GuideRecord }) {
  const tone = guide.exploreCardTone || 'default';
  const aspectClass = getAspectClass(guide.exploreAspect);
  const categoryLabel = getCategoryLabel(guide.category);
  const categoryPillClass = getCategoryPillClass(guide.category);

  if (tone === 'butter') {
    return (
      <article className="break-inside-avoid">
        <Link
          href={`/guides/${guide.id}`}
          className="group block bg-light-surface-butter border border-light-primary rounded-lg overflow-hidden transition-colors duration-150"
        >
          <div className="p-6 flex flex-col gap-2 border-b border-light-primary">
            <div className="flex items-center justify-between gap-2">
              <span className={`px-2.5 py-0.5 rounded-sm font-label text-xs font-semibold uppercase tracking-wider ${categoryPillClass}`}>
                {categoryLabel}
              </span>
              <span className="font-mono text-xs font-medium text-light-accent-orange tabular-nums">
                {guide.duration}
              </span>
            </div>
            <h3 className="font-headline text-2xl leading-[30px] tracking-[-0.25px] font-semibold text-light-on-surface-butter">
              {guide.title}
            </h3>
            <p className="font-body text-[15px] leading-6 text-light-on-surface-butter">
              {guide.summary}
            </p>
          </div>
          <div className={`overflow-hidden ${aspectClass}`}>
            <EditorialImage
              src={guide.coverImage}
              alt={guide.title}
              fallbackTitle={guide.title}
              className="w-full h-full object-cover group-hover:scale-[1.03] transition-transform duration-300"
            />
          </div>
        </Link>
      </article>
    );
  }

  if (tone === 'pink') {
    return (
      <article className="break-inside-avoid">
        <Link
          href={`/guides/${guide.id}`}
          className="group block bg-light-accent-pink border border-light-primary rounded-lg overflow-hidden transition-colors duration-150"
        >
          <div className="p-6 flex flex-col gap-4">
            <div className="flex items-center justify-between gap-2">
              <span className="px-2.5 py-0.5 rounded-sm bg-light-primary text-light-on-primary font-label text-xs font-semibold uppercase tracking-wider">
                {categoryLabel}
              </span>
              <span className="font-mono text-xs font-medium text-light-on-accent-pink tabular-nums">
                {guide.duration}
              </span>
            </div>
            <h3 className="font-headline text-[26px] leading-8 tracking-[-0.25px] font-semibold text-light-on-accent-pink">
              {guide.title}
            </h3>
            <p className="font-body text-[15px] leading-6 text-light-on-accent-pink">
              {guide.summary}
            </p>
            <div className={`overflow-hidden ${aspectClass} rounded-sm border border-light-primary`}>
              <EditorialImage
                src={guide.coverImage}
                alt={guide.title}
                fallbackTitle={guide.title}
                className="w-full h-full object-cover group-hover:scale-[1.03] transition-transform duration-300"
              />
            </div>
          </div>
        </Link>
      </article>
    );
  }

  if (tone === 'espresso') {
    return (
      <article className="break-inside-avoid">
        <Link
          href={`/guides/${guide.id}`}
          className="group block bg-light-primary text-light-on-primary border border-light-primary rounded-lg overflow-hidden transition-colors duration-150"
        >
          <div className={`overflow-hidden ${aspectClass} border-b border-light-outline`}>
            <EditorialImage
              src={guide.coverImage}
              alt={guide.title}
              fallbackTitle={guide.title}
              className="w-full h-full object-cover group-hover:scale-[1.03] transition-transform duration-300"
            />
          </div>
          <div className="p-6 flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <span className={`px-2.5 py-0.5 rounded-sm font-label text-xs font-semibold uppercase tracking-wider ${categoryPillClass}`}>
                {categoryLabel}
              </span>
              <span className="font-mono text-xs font-medium text-light-on-accent-pink tabular-nums">
                {guide.duration}
              </span>
            </div>
            <h3 className="font-headline text-2xl leading-[30px] tracking-[-0.25px] font-semibold text-light-on-primary">
              {guide.title}
            </h3>
            <p className="font-body text-[15px] leading-6 text-light-outline-variant">
              {guide.summary}
            </p>
          </div>
        </Link>
      </article>
    );
  }

  const containerBg =
    tone === 'cream-low' ? 'bg-light-surface-container-low' : 'bg-light-surface';

  return (
    <article className="break-inside-avoid">
      <Link
        href={`/guides/${guide.id}`}
        className={`group block ${containerBg} border border-light-outline-variant hover:border-light-primary rounded-lg overflow-hidden transition-colors duration-150`}
      >
        <div
          className={`overflow-hidden ${aspectClass} border-b border-light-outline-variant`}
        >
          <EditorialImage
            src={guide.coverImage}
            alt={guide.title}
            fallbackTitle={guide.title}
            className="w-full h-full object-cover group-hover:scale-[1.03] transition-transform duration-300"
          />
        </div>
        <div className="p-6 flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2">
            <span className={`px-2.5 py-0.5 rounded-sm font-label text-xs font-semibold uppercase tracking-wider ${categoryPillClass}`}>
              {categoryLabel}
            </span>
            <span className="font-mono text-xs font-medium text-light-on-surface-variant tabular-nums">
              {guide.duration}
            </span>
          </div>
          <h3 className="font-headline text-2xl leading-[30px] tracking-[-0.25px] font-semibold text-light-on-surface">
            {guide.title}
          </h3>
          <p className="font-body text-[15px] leading-6 text-light-on-surface-variant">
            {guide.summary}
          </p>
        </div>
      </Link>
    </article>
  );
}

export function ExploreClient() {
  const [filter, setFilter] = useState<FilterValue>('all');
  const {
    items: allGuides,
    loading,
    error,
    refetch,
  } = useExploreGuides('all');

  const publicGuides =
    filter === 'all'
      ? allGuides
      : allGuides.filter((guide) => guide.category === filter);

  const heroCookbook = allGuides.find((g) => g.category === 'cooking');
  const heroLeetcode = allGuides.find((g) => g.category === 'programming');
  const heroCookbookHref = heroCookbook
    ? `/guides/${heroCookbook.id}`
    : '/upload';
  const heroLeetcodeHref = heroLeetcode
    ? `/guides/${heroLeetcode.id}`
    : '/upload';
  const featuredStep = heroCookbook?.cookbook?.steps?.[0];
  const featuredMomentTime =
    featuredStep?.seekTime ?? heroCookbook?.duration ?? '—';
  const featuredMomentQuote =
    heroCookbook?.cookbook?.chefQuote?.trim() ||
    featuredStep?.title ||
    heroCookbook?.summary ||
    'Upload a cookbook video to preview its extracted moments.';
  const isHeroLoading = loading && allGuides.length === 0;

  return (
    <main className="flex-1">
      {/* Asymmetric Split Editorial Hero */}
      <section className="max-w-[1360px] mx-auto px-4 md:px-8 pt-8 pb-16 border-b border-light-outline-variant">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-center">
          {/* Left Column: Oversized Editorial Headline & CTAs */}
          <motion.div
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.28, ease: [0.16, 1, 0.3, 1] }}
            className="lg:col-span-6 flex flex-col gap-6"
          >
            <div className="inline-flex items-center gap-2">
              <span className="px-2.5 py-1 rounded-sm bg-light-accent-orange text-light-on-accent-orange border border-light-primary font-label text-xs font-semibold uppercase tracking-wider">
                Issue 04 — Visual Knowledge Archive
              </span>
            </div>

            <h1 className="font-headline text-[36px] leading-[40px] lg:text-[64px] lg:leading-[68px] tracking-[-1.5px] font-bold text-light-on-surface text-balance">
              Videos are great.
              <br />
              <span className="italic text-light-accent-burgundy">
                Guides are better.
              </span>
            </h1>

            <p className="font-body text-lg leading-7 text-light-on-surface-variant max-w-prose text-pretty">
              Turn the videos you watch into beautiful, structured guides you
              can actually use.
            </p>

            <div className="flex flex-wrap items-center gap-4 pt-2">
              <Link
                href="/upload"
                className="inline-flex items-center justify-center gap-2 px-6 py-3 rounded-sm bg-light-primary text-light-on-primary border border-light-primary hover:bg-light-accent-burgundy hover:border-light-accent-burgundy transition-colors duration-150 whitespace-nowrap shrink-0"
              >
                <span className="font-label text-sm font-semibold">
                  Make a guide
                </span>
                <ArrowRight className="w-4 h-4" aria-hidden="true" />
              </Link>
              <a
                href="#explore-gallery"
                className="inline-flex items-center justify-center gap-2 px-6 py-3 rounded-sm bg-light-surface text-light-on-surface border border-light-primary hover:bg-light-surface-container transition-colors duration-150 whitespace-nowrap shrink-0"
              >
                <span className="font-label text-sm font-semibold">
                  Explore the library
                </span>
              </a>
            </div>
          </motion.div>

          {/* Right Column: Asymmetric Overlapping Magazine Collage */}
          <motion.div
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.32, delay: 0.06, ease: [0.16, 1, 0.3, 1] }}
            className="lg:col-span-6"
          >
            {isHeroLoading ? (
              <HeroCollageSkeleton />
            ) : (
              <div className="grid grid-cols-12 gap-4 items-start">
                {/* Tall Cooking Plate */}
                <Link
                  href={heroCookbookHref}
                  className="col-span-12 sm:col-span-7 group block bg-light-surface-container-low border border-light-primary rounded-lg overflow-hidden"
                >
                  <div className="px-4 py-2 border-b border-light-outline-variant flex items-center justify-between bg-light-surface">
                    <span className="font-label text-xs font-semibold uppercase tracking-wider text-light-accent-orange">
                      {heroCookbook?.cookbook?.plateLabel
                        ? `${heroCookbook.cookbook.plateLabel} · Cookbook`
                        : 'Cookbook'}
                    </span>
                    <span className="font-mono text-xs font-medium text-light-accent-orange tabular-nums">
                      {heroCookbook?.duration ?? '—'}
                    </span>
                  </div>
                  <div className="overflow-hidden aspect-[3/4]">
                    <EditorialImage
                      src={heroCookbook?.coverImage ?? ''}
                      alt={
                        heroCookbook
                          ? `Cover image for ${heroCookbook.title}`
                          : 'Featured cookbook guide'
                      }
                      fallbackTitle={heroCookbook?.title ?? 'No cookbook guides yet'}
                      className="w-full h-full object-cover group-hover:scale-[1.03] transition-transform duration-300"
                    />
                  </div>
                  <div className="p-4 bg-light-surface">
                    <p className="font-headline text-xl font-semibold text-light-on-surface">
                      {heroCookbook?.title ?? 'No cookbook guides yet'}
                    </p>
                    <p className="font-mono text-xs font-medium text-light-on-surface-variant mt-1">
                      {heroCookbook?.cookbook
                        ? `${heroCookbook.cookbook.steps.length} timestamped steps · ${heroCookbook.cookbook.ingredients.length} ingredients`
                        : heroCookbook?.summary ??
                          'Upload a cooking video to feature it here'}
                    </p>
                  </div>
                </Link>

                {/* Stacked Right Column: Programming Plate + Extracted Guide Card */}
                <div className="col-span-12 sm:col-span-5 flex flex-col gap-4 lg:mt-8">
                  <Link
                    href={heroLeetcodeHref}
                    className="group block bg-light-surface-butter border border-light-primary rounded-lg overflow-hidden"
                  >
                    <div className="px-4 py-2 border-b border-light-primary flex items-center justify-between">
                      <span className="font-label text-xs font-semibold uppercase tracking-wider text-light-on-surface">
                        Plate 02 · LeetCode
                      </span>
                      <span className="font-mono text-xs font-medium text-light-accent-orange tabular-nums">
                        {heroLeetcode?.duration ?? '—'}
                      </span>
                    </div>
                    <div className="overflow-hidden aspect-[4/3] border-b border-light-primary">
                      <EditorialImage
                        src={heroLeetcode?.coverImage ?? ''}
                        alt={
                          heroLeetcode
                            ? `Cover image for ${heroLeetcode.title}`
                            : 'Featured programming guide'
                        }
                        fallbackTitle={heroLeetcode?.title ?? 'No programming guides yet'}
                        className="w-full h-full object-cover group-hover:scale-[1.03] transition-transform duration-300"
                      />
                    </div>
                    <div className="p-4">
                      <p className="font-headline text-xl font-semibold text-light-on-surface-butter">
                        {heroLeetcode?.title ?? 'No programming guides yet'}
                      </p>
                    </div>
                  </Link>

                  {/* Mini Guide Preview Card */}
                  <Link
                    href={heroCookbookHref}
                    className="bg-light-accent-pink border border-light-primary rounded-lg p-4 flex flex-col gap-2 hover:bg-light-surface-butter transition-colors duration-150"
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-label text-xs font-semibold uppercase tracking-wider text-light-on-accent-pink">
                        Extracted Moment
                      </span>
                      <span className="px-2 py-0.5 rounded-sm bg-light-surface text-light-on-surface border border-light-primary font-mono text-xs font-medium tabular-nums">
                        {featuredMomentTime}
                      </span>
                    </div>
                    <p className="font-headline text-2xl leading-[30px] font-semibold text-light-on-accent-pink">
                      {featuredMomentQuote}
                    </p>
                    <div className="flex items-center gap-1.5 text-xs font-semibold font-label text-light-on-accent-pink">
                      <Play className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>
                        {heroCookbook
                          ? 'Click any step to jump to frame'
                          : 'Upload a cookbook video to get started'}
                      </span>
                    </div>
                  </Link>
                </div>
              </div>
            )}
          </motion.div>
        </div>
      </section>

      {/* Explore Gallery: Pinterest-Inspired Masonry Archive */}
      <section
        id="explore-gallery"
        className="max-w-[1360px] mx-auto px-4 md:px-8 py-16"
      >
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-6 mb-8 pb-6 border-b border-light-outline-variant">
          <div className="flex items-baseline gap-4">
            <span className="font-headline text-[30px] lg:text-[48px] leading-none font-semibold text-light-accent-orange tabular-nums">
              01
            </span>
            <div>
              <h2 className="font-headline text-[26px] lg:text-[36px] leading-[1.16] tracking-[-0.5px] font-semibold text-light-on-surface">
                Explore the Archive
              </h2>
              <p className="font-body text-[15px] leading-6 text-light-on-surface-variant">
                Curated video walkthroughs distilled into step-by-step editorial
                guides.
              </p>
            </div>
          </div>

          {/* Category Filters */}
          <div
            role="tablist"
            aria-label="Guide categories"
            className="inline-flex flex-wrap items-center gap-2"
          >
            {(
              [
                { value: 'all', label: 'All' },
                { value: 'cooking', label: 'Cooking' },
                { value: 'programming', label: 'Programming' },
                { value: 'general', label: 'General' },
              ] as const
            ).map((tab) => {
              const active = filter === tab.value;
              return (
                <button
                  key={tab.value}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setFilter(tab.value)}
                  className={`px-4 py-2 rounded-sm font-label text-sm font-semibold border transition-colors duration-150 whitespace-nowrap shrink-0 cursor-pointer ${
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

        {error ? (
          <div
            role="alert"
            className="bg-light-error-container border border-light-error rounded-lg p-10 text-center flex flex-col items-center gap-3"
          >
            <p className="font-headline text-2xl text-light-on-error-container">
              Couldn&apos;t load the archive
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
          <div
            role="status"
            aria-label="Loading guides"
            className="columns-1 md:columns-2 lg:columns-3 gap-6 space-y-6"
          >
            {[0, 1, 2, 3, 4, 5].map((placeholder) => (
              <div
                key={placeholder}
                className="break-inside-avoid bg-light-surface border border-light-outline-variant rounded-lg overflow-hidden animate-pulse"
              >
                <div className="aspect-[4/3] bg-light-surface-container" />
                <div className="p-6 flex flex-col gap-3">
                  <div className="h-4 w-20 bg-light-surface-container rounded-sm" />
                  <div className="h-6 w-3/4 bg-light-surface-container rounded-sm" />
                  <div className="h-4 w-full bg-light-surface-container rounded-sm" />
                </div>
              </div>
            ))}
          </div>
        ) : publicGuides.length === 0 ? (
          <div className="bg-light-surface-container-low border border-light-outline-variant rounded-lg p-12 text-center flex flex-col items-center gap-3">
            <p className="font-headline text-2xl text-light-on-surface">
              {filter === 'all'
                ? 'No public guides yet'
                : 'No public guides in this category yet'}
            </p>
            <p className="font-body text-[15px] text-light-on-surface-variant max-w-md">
              Upload a cooking clip, LeetCode walkthrough, or general tutorial
              to publish your own editorial guide.
            </p>
            <Link
              href="/upload"
              className="mt-2 px-5 py-2.5 rounded-sm bg-light-accent-orange text-light-on-accent-orange border border-light-primary font-label text-sm font-semibold"
            >
              Upload Video
            </Link>
          </div>
        ) : (
          <div className="columns-1 md:columns-2 lg:columns-3 gap-6 space-y-6">
            {publicGuides.map((guide) => (
              <ExploreMasonryCard key={guide.id} guide={guide} />
            ))}
          </div>
        )}
      </section>
    </main>
  );
}
