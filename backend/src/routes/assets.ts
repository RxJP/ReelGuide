import {
  createReadStream,
  existsSync,
  readFileSync,
  statSync,
} from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import type { Context, Hono } from 'hono';
import type { AppDeps } from '../deps.js';
import { notFound } from '../errors.js';
import { contentTypeForExtension } from '../utils.js';

const PLACEHOLDER_FILES = new Set([
  'cookbook.jpg',
  'leetcode.jpg',
  'tutorial.jpg',
]);
const FRAME_FILE_PATTERN = /^[A-Za-z0-9._-]+$/;

function serveImageFile(filePath: string): Response {
  if (!existsSync(filePath)) {
    throw notFound('ASSET_NOT_FOUND', 'Asset not found');
  }
  const data = readFileSync(filePath);
  return new Response(new Uint8Array(data), {
    status: 200,
    headers: {
      'Content-Type': contentTypeForExtension(filePath),
      'Cache-Control': 'public, max-age=3600',
    },
  });
}

function serveVideoFile(c: Context, filePath: string, contentType: string): Response {
  const size = statSync(filePath).size;
  const baseHeaders: Record<string, string> = {
    'Content-Type': contentType,
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-store',
  };

  const rangeHeader = c.req.header('range');
  if (rangeHeader) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
    if (match) {
      const startRaw = match[1] ?? '';
      const endRaw = match[2] ?? '';
      let start: number;
      let end: number;
      if (startRaw === '' && endRaw !== '') {
        const suffixLength = Number.parseInt(endRaw, 10);
        start = Math.max(0, size - suffixLength);
        end = size - 1;
      } else {
        start = startRaw === '' ? 0 : Number.parseInt(startRaw, 10);
        end = endRaw === '' ? size - 1 : Number.parseInt(endRaw, 10);
      }

      if (
        !Number.isFinite(start) ||
        !Number.isFinite(end) ||
        start < 0 ||
        start > end ||
        start >= size
      ) {
        return new Response(null, {
          status: 416,
          headers: { ...baseHeaders, 'Content-Range': `bytes */${size}` },
        });
      }

      end = Math.min(end, size - 1);
      const webStream = Readable.toWeb(
        createReadStream(filePath, { start, end })
      ) as unknown as ReadableStream<Uint8Array>;
      return new Response(webStream, {
        status: 206,
        headers: {
          ...baseHeaders,
          'Content-Range': `bytes ${start}-${end}/${size}`,
          'Content-Length': String(end - start + 1),
        },
      });
    }
  }

  const webStream = Readable.toWeb(
    createReadStream(filePath)
  ) as unknown as ReadableStream<Uint8Array>;
  return new Response(webStream, {
    status: 200,
    headers: {
      ...baseHeaders,
      'Content-Length': String(size),
    },
  });
}

/**
 * Local asset serving. In AWS mode frames/video/placeholders are served
 * directly from S3 via presigned URLs, so these routes are not registered.
 */
export function registerAssetRoutes(app: Hono, deps: AppDeps): void {
  if (deps.storage.kind !== 'local') return;

  app.get('/api/assets/placeholders/:file', (c) => {
    const file = c.req.param('file');
    if (!PLACEHOLDER_FILES.has(file)) {
      throw notFound('ASSET_NOT_FOUND', 'Placeholder not found');
    }
    const filePath = path.join(deps.config.placeholdersDir, file);
    return serveImageFile(filePath);
  });

  app.get('/api/assets/:id/frames/:file', (c) => {
    const id = c.req.param('id');
    const file = c.req.param('file');
    if (!FRAME_FILE_PATTERN.test(file)) {
      throw notFound('ASSET_NOT_FOUND', 'Frame not found');
    }
    const filePath = deps.storage.frameFilePath?.(id, file);
    if (!filePath) {
      throw notFound('ASSET_NOT_FOUND', 'Frame not found');
    }
    return serveImageFile(filePath);
  });

  app.get('/api/assets/:id/video', async (c) => {
    const id = c.req.param('id');
    const guide = await deps.store.get(id);
    if (!guide) {
      throw notFound('GUIDE_NOT_FOUND', 'Guide not found');
    }
    const rawPath = deps.storage.rawFilePath?.(guide.s3Key);
    if (!rawPath || !existsSync(rawPath)) {
      throw notFound('ASSET_NOT_FOUND', 'Video not found');
    }
    return serveVideoFile(
      c,
      rawPath,
      contentTypeForExtension(guide.videoFileName || rawPath)
    );
  });
}
