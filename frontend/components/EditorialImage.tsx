'use client';

import { useState } from 'react';
import Image from 'next/image';
import { Film } from 'lucide-react';

interface EditorialImageProps {
  src: string;
  alt: string;
  className?: string;
  fallbackTitle?: string;
}

const API_BASE_URL = (
  process.env.NEXT_PUBLIC_API_BASE_URL?.trim() || 'http://localhost:3001'
).replace(/\/+$/, '');

const ASSETS_BASE_URL = (
  process.env.NEXT_PUBLIC_ASSETS_BASE_URL?.trim() || ''
).replace(/\/+$/, '');

/**
 * Local backend assets (frames/placeholders), CloudFront-delivered AWS assets,
 * and data URLs are rendered with a plain <img> so they work on any local API
 * port, with the AWS CloudFront distribution domain, and without depending on
 * the Next.js image optimizer. Local `/images/*` and other remote assets still
 * go through next/image.
 */
function isDirectImageSource(src: string): boolean {
  if (src.startsWith('data:') || src.startsWith('blob:')) return true;
  if (src.startsWith(API_BASE_URL)) return true;
  if (ASSETS_BASE_URL && src.startsWith(ASSETS_BASE_URL)) return true;
  if (/^https:\/\/[^/]+\.cloudfront\.net(\/|$)/i.test(src)) return true;
  if (/^https:\/\/[^/]+\.amazonaws\.com(\/|$)/i.test(src)) return true;
  return /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/i.test(src);
}

export function EditorialImage({
  src,
  alt,
  className = 'w-full h-full object-cover',
  fallbackTitle,
}: EditorialImageProps) {
  const [hasError, setHasError] = useState(false);

  if (!src || hasError) {
    return (
      <div className="w-full h-full bg-light-surface-container flex flex-col items-center justify-center p-4 text-center gap-2">
        <Film className="w-6 h-6 text-light-outline" aria-hidden="true" />
        {fallbackTitle ? (
          <span className="font-headline text-sm text-light-on-surface-variant">
            {fallbackTitle}
          </span>
        ) : null}
      </div>
    );
  }

  if (isDirectImageSource(src)) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={src}
        alt={alt}
        referrerPolicy="no-referrer"
        loading="lazy"
        onError={() => setHasError(true)}
        className={className}
      />
    );
  }

  return (
    <Image
      src={src}
      alt={alt}
      width={1200}
      height={900}
      referrerPolicy="no-referrer"
      onError={() => setHasError(true)}
      className={className}
    />
  );
}
