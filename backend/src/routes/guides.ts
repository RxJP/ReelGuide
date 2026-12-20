import path from 'node:path';
import type { Hono } from 'hono';
import {
  optionalUserId,
  readJsonBody,
  requireUserId,
} from '../auth.js';
import { resolveBaseUrl, type AppDeps } from '../deps.js';
import {
  badRequest,
  conflict,
  forbidden,
  HttpError,
  notFound,
  unauthorized,
} from '../errors.js';
import {
  presentGuideForApi,
  type AssetUrlResolver,
} from '../guide-presenter.js';
import {
  LANGUAGE_LABELS,
  STATUS_LABELS,
  TEMPLATE_CATEGORY,
  TEMPLATE_PLACEHOLDER_FILE,
  type GuideTemplate,
  type StoredGuideRecord,
} from '../types.js';
import {
  extensionOf,
  formatBytes,
  formatDateLabel,
  formatSecondsToMMSS,
} from '../utils.js';
import {
  createGuideSchema,
  exploreQuerySchema,
  myGuidesQuerySchema,
  validate,
  visibilitySchema,
} from '../validation.js';

function sortNewestFirst(guides: StoredGuideRecord[]): StoredGuideRecord[] {
  return [...guides].sort((a, b) =>
    (b.createdAt ?? '').localeCompare(a.createdAt ?? '')
  );
}

function assetResolverFor(deps: AppDeps): AssetUrlResolver | undefined {
  const resolve = deps.storage.resolveAssetUrl;
  return resolve ? (url) => resolve.call(deps.storage, url) : undefined;
}

function requireOwnedGuide(
  guide: StoredGuideRecord | undefined,
  userId: string
): StoredGuideRecord {
  if (!guide) {
    throw notFound('GUIDE_NOT_FOUND', 'Guide not found');
  }
  if (guide.ownerId !== userId) {
    throw forbidden('You do not own this guide');
  }
  return guide;
}

async function startPipelineOrFail(
  deps: AppDeps,
  guideId: string,
  baseUrl: string,
  from: 'uploaded' | 'transcribing'
): Promise<void> {
  try {
    await deps.pipeline.start(guideId, { baseUrl, from });
  } catch (error) {
    console.error(`[pipeline] failed to start for ${guideId}:`, error);
    await deps.store
      .update(guideId, {
        status: 'failed',
        statusLabel: STATUS_LABELS.failed,
        errorMessage: 'Failed to start the processing pipeline. Retry to try again.',
      })
      .catch(() => undefined);
    throw new HttpError(
      503,
      'PIPELINE_START_FAILED',
      'Failed to start processing pipeline'
    );
  }
}

const TEMPLATE_CARD_STYLE: Record<
  GuideTemplate,
  Pick<
    StoredGuideRecord,
    'exploreAspect' | 'exploreCardTone' | 'myGuidesTone'
  >
> = {
  cookbook: {
    exploreAspect: '3/4',
    exploreCardTone: 'default',
    myGuidesTone: 'default',
  },
  leetcode: {
    exploreAspect: '4/3',
    exploreCardTone: 'butter',
    myGuidesTone: 'butter',
  },
  tutorial: {
    exploreAspect: '4/3',
    exploreCardTone: 'pink',
    myGuidesTone: 'cream-low',
  },
};

function defaultSummary(
  template: GuideTemplate,
  videoFileName: string
): string {
  switch (template) {
    case 'cookbook':
      return `Extracted from ${videoFileName} — timestamped ingredients, culinary prep stages, and chef margin notes.`;
    case 'leetcode':
      return `Extracted from ${videoFileName} — structured problem statement, algorithm intuition, extracted code, and complexity analysis.`;
    case 'tutorial':
      return `Extracted from ${videoFileName} — clear overview, key takeaways, timestamped walkthrough steps, and practical tips.`;
  }
}

export function registerGuideRoutes(app: Hono, deps: AppDeps): void {
  // Public explore gallery (only completed public guides).
  app.get('/api/guides/explore', async (c) => {
    const query = validate(exploreQuerySchema, {
      category: c.req.query('category') || 'all',
    });
    const guides = await deps.store.list();
    const resolver = assetResolverFor(deps);
    const cache = new Map<string, Promise<string>>();
    const items = await Promise.all(
      sortNewestFirst(guides)
        .filter(
          (guide) =>
            guide.isPublic &&
            guide.status === 'completed' &&
            (query.category === 'all' || guide.category === query.category)
        )
        .map((guide) => presentGuideForApi(guide, resolver, cache))
    );
    return c.json({ items });
  });

  // User library.
  app.get('/api/guides', async (c) => {
    const userId = await requireUserId(c, deps);
    const query = validate(myGuidesQuerySchema, {
      status: c.req.query('status') || 'all',
    });
    const guides = await deps.store.list();
    const resolver = assetResolverFor(deps);
    const cache = new Map<string, Promise<string>>();
    const items = await Promise.all(
      sortNewestFirst(guides)
        .filter((guide) => guide.ownerId === userId)
        .filter((guide) => {
          if (query.status === 'all') return true;
          if (query.status === 'completed') return guide.status === 'completed';
          if (query.status === 'failed') return guide.status === 'failed';
          return (
            guide.status !== 'completed' && guide.status !== 'failed'
          );
        })
        .map((guide) => presentGuideForApi(guide, resolver, cache))
    );
    return c.json({ items });
  });

  // Create processing job.
  app.post('/api/guides', async (c) => {
    const userId = await requireUserId(c, deps);
    const body = validate(createGuideSchema, await readJsonBody(c));

    const expectedPrefix = `uploads/${userId}/${body.guideId}/`;
    if (!body.s3Key.startsWith(expectedPrefix)) {
      throw forbidden('s3Key does not belong to this user and guide');
    }

    if (!(await deps.storage.rawFileExists(body.s3Key))) {
      throw badRequest(
        'UPLOAD_NOT_FOUND',
        'No uploaded file was found for the provided s3Key'
      );
    }

    const existing = await deps.store.get(body.guideId);
    if (existing) {
      throw conflict('GUIDE_EXISTS', 'A guide with this guideId already exists');
    }

    const metadata = await deps.storage.probeRawVideo(body.s3Key);
    const videoFileName = body.videoFileName || path.basename(body.s3Key);
    const ext = extensionOf(videoFileName);
    const actualSize = await deps.storage.rawFileSize(body.s3Key);
    const videoFileSizeLabel =
      actualSize !== undefined
        ? formatBytes(actualSize)
        : body.videoFileSizeLabel || '0 KB';

    const durationSeconds =
      metadata?.durationSeconds ?? body.durationSeconds ?? 200;
    const durationLabel = metadata
      ? formatSecondsToMMSS(metadata.durationSeconds)
      : body.duration || formatSecondsToMMSS(durationSeconds);
    const videoResolution =
      metadata?.width && metadata.height
        ? `${metadata.width}×${metadata.height} ${ext}`
        : body.videoResolution || `1280×720 ${ext}`;

    const category = TEMPLATE_CATEGORY[body.template];
    const placeholderFile = TEMPLATE_PLACEHOLDER_FILE[body.template];
    const cardStyle = TEMPLATE_CARD_STYLE[body.template];
    const baseUrl = resolveBaseUrl(c, deps.config);
    const now = new Date();

    const record: StoredGuideRecord = {
      id: body.guideId,
      title: body.title,
      summary: body.notes?.trim() || defaultSummary(body.template, videoFileName),
      template: body.template,
      category,
      status: 'uploaded',
      statusLabel: STATUS_LABELS.uploaded,
      isPublic: body.isPublic ?? true,
      duration: durationLabel,
      durationSeconds,
      createdAtLabel: formatDateLabel(now),
      uploadedAgoLabel: 'Just now',
      coverImage: deps.storage.placeholderUrl(baseUrl, placeholderFile),
      ...cardStyle,
      language: body.language,
      languageDisplay: LANGUAGE_LABELS[body.language],
      videoFileName,
      videoFileSizeLabel,
      videoResolution,
      extractedFrames: [],
      ownerId: userId,
      createdAt: now.toISOString(),
      s3Key: body.s3Key,
      notes: body.notes?.trim() || undefined,
    };

    await deps.store.create(record);
    await startPipelineOrFail(deps, record.id, baseUrl, 'uploaded');

    return c.json(
      await presentGuideForApi(record, assetResolverFor(deps)),
      202
    );
  });

  // Get single guide (public if isPublic, otherwise owner only).
  app.get('/api/guides/:id', async (c) => {
    const id = c.req.param('id');
    const guide = await deps.store.get(id);
    if (!guide) {
      throw notFound('GUIDE_NOT_FOUND', 'Guide not found');
    }
    if (!guide.isPublic) {
      const userId = await optionalUserId(c, deps);
      if (!userId) {
        throw unauthorized('Authentication required to view this private guide');
      }
      if (guide.ownerId !== userId) {
        throw forbidden('You do not have access to this private guide');
      }
    }
    return c.json(await presentGuideForApi(guide, assetResolverFor(deps)));
  });

  // Toggle visibility.
  app.patch('/api/guides/:id/visibility', async (c) => {
    const userId = await requireUserId(c, deps);
    const id = c.req.param('id');
    const guide = requireOwnedGuide(await deps.store.get(id), userId);
    const body = validate(visibilitySchema, await readJsonBody(c));
    const updated = await deps.store.update(guide.id, {
      isPublic: body.isPublic,
    });
    return c.json({ id: guide.id, isPublic: updated?.isPublic ?? body.isPublic });
  });

  // Retry failed processing job.
  app.post('/api/guides/:id/retry', async (c) => {
    const userId = await requireUserId(c, deps);
    const id = c.req.param('id');
    const guide = requireOwnedGuide(await deps.store.get(id), userId);
    if (guide.status !== 'failed') {
      throw conflict(
        'GUIDE_NOT_FAILED',
        `Only failed guides can be retried (current status: ${guide.status})`
      );
    }

    await deps.store.update(guide.id, {
      status: 'transcribing',
      statusLabel: STATUS_LABELS.transcribing,
      errorMessage: undefined,
    });
    const baseUrl = resolveBaseUrl(c, deps.config);
    await startPipelineOrFail(deps, guide.id, baseUrl, 'transcribing');

    return c.json({
      id: guide.id,
      status: 'transcribing',
      statusLabel: STATUS_LABELS.transcribing,
    });
  });

  // Delete guide + associated objects.
  app.delete('/api/guides/:id', async (c) => {
    const userId = await requireUserId(c, deps);
    const id = c.req.param('id');
    const guide = requireOwnedGuide(await deps.store.get(id), userId);
    await deps.store.delete(guide.id);
    await deps.storage.deleteRaw(guide.s3Key);
    await deps.storage.deleteAssets(guide.id);
    return c.body(null, 204);
  });
}
