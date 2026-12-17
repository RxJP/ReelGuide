import type { Hono } from 'hono';
import { readJsonBody, requireUserId } from '../auth.js';
import { resolveBaseUrl, type AppDeps } from '../deps.js';
import { badRequest, HttpError } from '../errors.js';
import { generateGuideId } from '../utils.js';
import { presignSchema, validate } from '../validation.js';

export function registerUploadRoutes(app: Hono, deps: AppDeps): void {
  app.post('/api/uploads/presign', async (c) => {
    const userId = await requireUserId(c, deps);
    const body = validate(presignSchema, await readJsonBody(c));

    if (body.fileSizeBytes > deps.config.maxUploadBytes) {
      throw new HttpError(
        413,
        'PAYLOAD_TOO_LARGE',
        `File exceeds maximum size of ${deps.config.maxUploadBytes} bytes`
      );
    }

    const guideId = generateGuideId();
    const baseUrl = resolveBaseUrl(c, deps.config);
    const result = await deps.storage.createPresignedUpload({
      userId,
      guideId,
      fileName: body.fileName,
      contentType: body.contentType,
      fileSizeBytes: body.fileSizeBytes,
      baseUrl,
    });

    return c.json(result, 200);
  });

  // Local stand-in for S3 presigned PUT. The signed token carries s3Key,
  // expected content type, max size, and expiry.
  if (
    deps.storage.kind !== 'local' ||
    !deps.storage.verifyUploadToken ||
    !deps.storage.writeRawBody
  ) {
    return;
  }

  app.put('/api/local-uploads/:token', async (c) => {
    const token = c.req.param('token');
    const payload = deps.storage.verifyUploadToken!(token);

    const requestContentType =
      (c.req.header('content-type') || '')
        .split(';')[0]
        ?.trim()
        .toLowerCase() ?? '';
    if (requestContentType !== payload.contentType) {
      throw badRequest(
        'CONTENT_TYPE_MISMATCH',
        `Expected Content-Type ${payload.contentType}`
      );
    }

    const contentLengthRaw = c.req.header('content-length');
    if (contentLengthRaw !== undefined) {
      const contentLength = Number(contentLengthRaw);
      if (!Number.isFinite(contentLength) || contentLength < 0) {
        throw badRequest('INVALID_CONTENT_LENGTH', 'Invalid Content-Length');
      }
      if (contentLength > payload.maxBytes) {
        throw new HttpError(
          413,
          'PAYLOAD_TOO_LARGE',
          `Upload exceeds maximum size of ${payload.maxBytes} bytes`
        );
      }
    }

    const bytes = await deps.storage.writeRawBody!(
      payload.s3Key,
      c.req.raw.body,
      payload.maxBytes
    );

    return c.json({ ok: true, s3Key: payload.s3Key, bytes }, 200);
  });
}
