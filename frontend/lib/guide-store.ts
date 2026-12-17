'use client';

/**
 * Guide data is now fetched from and persisted by the ReelGuide backend (see
 * `lib/api-client.ts` and `lib/use-guides.ts`). This module only keeps a tiny
 * in-memory cache of browser session video URLs as a playback fallback for
 * legacy/offline guides.
 */
const sessionVideoUrls = new Map<string, string>();

export function registerSessionVideoUrl(guideId: string, objectUrl: string) {
  sessionVideoUrls.set(guideId, objectUrl);
}

export function getSessionVideoUrl(guideId: string): string | undefined {
  return sessionVideoUrls.get(guideId);
}
