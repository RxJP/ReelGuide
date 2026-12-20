import {
  toApiGuide,
  type GuideRecord,
  type StoredGuideRecord,
} from './types.js';

export type AssetUrlResolver = (url: string) => Promise<string>;

/**
 * Converts a stored guide record into the API response shape, resolving any
 * stored asset URLs (direct S3 asset URLs) with fresh browser-accessible
 * presigned URLs.
 */
export async function presentGuideForApi(
  stored: StoredGuideRecord,
  resolveAssetUrl?: AssetUrlResolver,
  cache: Map<string, Promise<string>> = new Map()
): Promise<GuideRecord> {
  const base = toApiGuide(stored);
  if (!resolveAssetUrl) return base;

  const resolve = (url: string): Promise<string> => {
    const existing = cache.get(url);
    if (existing) return existing;
    const pending = resolveAssetUrl(url).catch(() => url);
    cache.set(url, pending);
    return pending;
  };

  const coverImage = await resolve(base.coverImage);
  const videoUrl = base.videoUrl ? await resolve(base.videoUrl) : undefined;
  const extractedFrames = base.extractedFrames
    ? await Promise.all(
        base.extractedFrames.map(async (frame) => ({
          ...frame,
          dataUrl: await resolve(frame.dataUrl),
        }))
      )
    : undefined;
  const cookbook = base.cookbook
    ? {
        ...base.cookbook,
        keyComponentFrameUrl: await resolve(base.cookbook.keyComponentFrameUrl),
        ingredients: await Promise.all(
          base.cookbook.ingredients.map(async (ingredient) => ({
            ...ingredient,
            frameUrl: await resolve(ingredient.frameUrl),
          }))
        ),
        steps: await Promise.all(
          base.cookbook.steps.map(async (step) => ({
            ...step,
            frameUrl: await resolve(step.frameUrl),
          }))
        ),
      }
    : undefined;
  const leetcode = base.leetcode
    ? {
        ...base.leetcode,
        steps: await Promise.all(
          base.leetcode.steps.map(async (step) => ({
            ...step,
            frameUrl: await resolve(step.frameUrl),
          }))
        ),
      }
    : undefined;
  const tutorial = base.tutorial
    ? {
        ...base.tutorial,
        steps: await Promise.all(
          base.tutorial.steps.map(async (step) => ({
            ...step,
            frameUrl: await resolve(step.frameUrl),
          }))
        ),
      }
    : undefined;

  return {
    ...base,
    coverImage,
    ...(videoUrl !== undefined ? { videoUrl } : {}),
    ...(extractedFrames ? { extractedFrames } : {}),
    ...(cookbook ? { cookbook } : {}),
    ...(leetcode ? { leetcode } : {}),
    ...(tutorial ? { tutorial } : {}),
  };
}
