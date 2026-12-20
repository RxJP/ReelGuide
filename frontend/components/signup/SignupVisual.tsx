'use client';

import Image from 'next/image';
import { useState } from 'react';
import { Bookmark, BookOpen, Code2 } from 'lucide-react';

export function SignupVisual() {
  const [imageError, setImageError] = useState(false);

  return (
    <aside className="order-2 lg:order-1 lg:col-span-5 bg-light-surface-butter border-t lg:border-t-0 lg:border-r border-light-primary p-gutter-xl flex flex-col justify-between gap-gutter-lg">
      <div className="flex flex-col gap-gutter-md">
        <div className="flex items-center justify-between gap-gutter-sm">
          <span className="px-2.5 py-0.5 rounded-sm bg-light-surface text-light-on-surface border border-light-primary font-label text-xs uppercase tracking-wider whitespace-nowrap">
            Editorial Pass
          </span>
          <span className="font-mono text-xs text-light-on-surface-butter tabular-nums">
            No. 04
          </span>
        </div>

        <h1 className="font-headline text-3xl md:text-4xl text-light-on-surface-butter text-balance leading-tight">
          Start your own{' '}
          <span className="italic text-light-accent-burgundy">
            guide archive.
          </span>
        </h1>

        <p className="font-body text-sm md:text-base leading-relaxed text-light-on-surface-butter max-w-prose">
          Turn narrated cooking clips, coding walkthroughs, and general
          tutorials into your personal, timestamped guide library.
        </p>
      </div>

      <div className="flex flex-col gap-gutter-md">
        <figure className="flex flex-col gap-2">
          <div className="relative overflow-hidden rounded-sm border border-light-primary aspect-[4/3] bg-light-surface-container-low">
            {!imageError ? (
              <Image
                src="/images/signup-editorial-collage.jpg"
                alt="Editorial collage pairing homemade ramen on the left with a mechanical keyboard and algorithm diagram on the right"
                fill
                sizes="(max-width: 1024px) 100vw, 420px"
                priority
                referrerPolicy="no-referrer"
                onError={() => setImageError(true)}
                className="object-cover transition-transform duration-300 ease-out hover:scale-[1.02]"
              />
            ) : (
              <div className="w-full h-full grid grid-cols-2 divide-x divide-light-primary bg-light-surface">
                <div className="flex flex-col items-center justify-center p-4 text-center gap-2">
                  <BookOpen
                    className="w-7 h-7 text-light-accent-burgundy"
                    aria-hidden="true"
                  />
                  <span className="font-headline font-semibold text-lg text-light-on-surface">
                    Cookbook
                  </span>
                  <span className="font-body text-xs text-light-on-surface-variant">
                    Ingredients &amp; steps
                  </span>
                </div>
                <div className="flex flex-col items-center justify-center p-4 text-center gap-2 bg-light-surface-container-low">
                  <Code2
                    className="w-7 h-7 text-light-accent-olive"
                    aria-hidden="true"
                  />
                  <span className="font-headline font-semibold text-lg text-light-on-surface">
                    LeetCode
                  </span>
                  <span className="font-body text-xs text-light-on-surface-variant">
                    Approach &amp; Big-O
                  </span>
                </div>
              </div>
            )}
          </div>
          <figcaption className="flex items-center justify-between gap-2 text-xs text-light-on-surface-butter/85 font-body">
            <span>Fig. 01 — Cookbook, Code &amp; Field Notes</span>
            <span className="font-mono text-xs tabular-nums">04:12 → PDF</span>
          </figcaption>
        </figure>

        <div className="bg-light-accent-pink border border-light-primary rounded-sm p-gutter-md flex items-start gap-gutter-sm">
          <Bookmark
            className="w-4 h-4 text-light-on-accent-pink shrink-0 mt-0.5"
            aria-hidden="true"
          />
          <p className="font-body text-sm leading-relaxed text-light-on-accent-pink">
            Keep guides private in your studio or publish them to the open
            archive.
          </p>
        </div>
      </div>
    </aside>
  );
}
