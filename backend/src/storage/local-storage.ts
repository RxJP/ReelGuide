import { createHmac, timingSafeEqual } from 'node:crypto';
import { once } from 'node:events';
import {
  createWriteStream,
  mkdirSync,
  rmSync,
  statSync,
} from 'node:fs';
import path from 'node:path';
import { badRequest, HttpError } from '../errors.js';
import { probeVideoMetadata } from '../pipeline/metadata.js';
import { sanitizeFileName } from '../utils.js';
import type {
  GuideStorage,
  PresignInput,
  PresignResult,
  UploadTokenPayload,
} from './types.js';

export type { PresignInput, PresignResult, UploadTokenPayload };

export interface LocalStorageOptions {
  dataDir: string;
  secret: string;
  uploadUrlTtlMs: number;
  maxUploadBytes: number;
}

function sanitizeUserSegment(userId: string): string {
  const cleaned = userId.replace(/[^A-Za-z0-9._@-]/g, '_').slice(0, 64);
  return cleaned || 'local-user';
}

/**
 * Local filesystem stand-in for private S3 storage.
 *
 * - Raw uploads live under `<dataDir>/raw/<s3Key>` (private bucket analogue).
 * - Frames live under `<dataDir>/assets/<guideId>/frames/` (CDN asset analogue).
 * - Presigned PUT URLs are HMAC-signed local endpoints.
 */
export class LocalStorage implements GuideStorage {
  readonly kind = 'local' as const;
  readonly rawRoot: string;
  readonly assetsRoot: string;

  constructor(private readonly options: LocalStorageOptions) {
    this.rawRoot = path.join(options.dataDir, 'raw');
    this.assetsRoot = path.join(options.dataDir, 'assets');
    mkdirSync(this.rawRoot, { recursive: true });
    mkdirSync(this.assetsRoot, { recursive: true });
  }

  buildS3Key(userId: string, guideId: string, fileName: string): string {
    const safeUser = sanitizeUserSegment(userId);
    const safeName = sanitizeFileName(fileName);
    return `uploads/${safeUser}/${guideId}/${safeName}`;
  }

  private sign(encodedPayload: string): string {
    return createHmac('sha256', this.options.secret)
      .update(encodedPayload)
      .digest('base64url');
  }

  async createPresignedUpload(input: PresignInput): Promise<PresignResult> {
    const s3Key = this.buildS3Key(input.userId, input.guideId, input.fileName);
    const payload: UploadTokenPayload = {
      s3Key,
      contentType: input.contentType.toLowerCase(),
      maxBytes: this.options.maxUploadBytes,
      exp: Date.now() + this.options.uploadUrlTtlMs,
    };
    const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString(
      'base64url'
    );
    const token = `${encoded}.${this.sign(encoded)}`;
    return {
      uploadUrl: `${input.baseUrl}/api/local-uploads/${token}`,
      s3Key,
      guideId: input.guideId,
    };
  }

  verifyUploadToken(token: string): UploadTokenPayload {
    const parts = token.split('.');
    if (parts.length !== 2 || !parts[0] || !parts[1]) {
      throw new HttpError(403, 'INVALID_UPLOAD_TOKEN', 'Invalid upload token');
    }
    const [encoded, signature] = parts as [string, string];
    const expected = this.sign(encoded);
    const provided = Buffer.from(signature);
    const expectedBuf = Buffer.from(expected);
    if (
      provided.length !== expectedBuf.length ||
      !timingSafeEqual(provided, expectedBuf)
    ) {
      throw new HttpError(403, 'INVALID_UPLOAD_TOKEN', 'Invalid upload token');
    }

    let payload: UploadTokenPayload;
    try {
      payload = JSON.parse(
        Buffer.from(encoded, 'base64url').toString('utf8')
      ) as UploadTokenPayload;
    } catch {
      throw new HttpError(403, 'INVALID_UPLOAD_TOKEN', 'Invalid upload token');
    }
    if (
      typeof payload.s3Key !== 'string' ||
      typeof payload.contentType !== 'string' ||
      typeof payload.maxBytes !== 'number' ||
      typeof payload.exp !== 'number'
    ) {
      throw new HttpError(403, 'INVALID_UPLOAD_TOKEN', 'Invalid upload token');
    }
    if (Date.now() > payload.exp) {
      throw new HttpError(
        403,
        'UPLOAD_URL_EXPIRED',
        'Upload URL has expired. Request a new presigned URL.'
      );
    }
    return payload;
  }

  rawFilePath(s3Key: string): string {
    const cleaned = s3Key.replace(/^\/+/, '');
    if (!cleaned) throw badRequest('INVALID_S3_KEY', 'Invalid s3Key');
    const full = path.resolve(this.rawRoot, cleaned);
    if (!full.startsWith(this.rawRoot + path.sep)) {
      throw badRequest('INVALID_S3_KEY', 'Invalid s3Key');
    }
    return full;
  }

  async rawFileExists(s3Key: string): Promise<boolean> {
    try {
      return statSync(this.rawFilePath(s3Key)).isFile();
    } catch {
      return false;
    }
  }

  async rawFileSize(s3Key: string): Promise<number | undefined> {
    try {
      return statSync(this.rawFilePath(s3Key)).size;
    } catch {
      return undefined;
    }
  }

  async probeRawVideo(s3Key: string) {
    return probeVideoMetadata(this.rawFilePath(s3Key));
  }

  async writeRawBody(
    s3Key: string,
    body: ReadableStream<Uint8Array> | null,
    maxBytes: number
  ): Promise<number> {
    if (!body) {
      throw badRequest('EMPTY_BODY', 'Upload body is required');
    }
    const destination = this.rawFilePath(s3Key);
    mkdirSync(path.dirname(destination), { recursive: true });
    const writeStream = createWriteStream(destination);
    let bytes = 0;
    try {
      const iterable = body as unknown as AsyncIterable<Uint8Array>;
      for await (const chunk of iterable) {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        bytes += buffer.byteLength;
        if (bytes > maxBytes) {
          throw new HttpError(
            413,
            'PAYLOAD_TOO_LARGE',
            `Upload exceeds maximum size of ${maxBytes} bytes`
          );
        }
        if (!writeStream.write(buffer)) {
          await once(writeStream, 'drain');
        }
      }
      if (bytes === 0) {
        throw badRequest('EMPTY_UPLOAD', 'Uploaded file is empty');
      }
      await new Promise<void>((resolve, reject) => {
        writeStream.once('error', reject);
        writeStream.end(() => resolve());
      });
      return bytes;
    } catch (error) {
      writeStream.destroy();
      if (!writeStream.closed) {
        await once(writeStream, 'close').catch(() => {});
      }
      rmSync(destination, { force: true });
      throw error;
    }
  }

  async deleteRaw(s3Key: string): Promise<void> {
    try {
      rmSync(this.rawFilePath(s3Key), { force: true });
    } catch {
      // Ignore cleanup errors for invalid/missing keys.
    }
  }

  framesDir(guideId: string): string {
    return path.join(this.assetsRoot, guideId, 'frames');
  }

  ensureFramesDir(guideId: string): string {
    const dir = this.framesDir(guideId);
    mkdirSync(dir, { recursive: true });
    return dir;
  }

  framePath(guideId: string, fileName: string): string {
    const safeName = path.basename(fileName);
    return path.join(this.framesDir(guideId), safeName);
  }

  frameUrl(baseUrl: string, guideId: string, fileName: string): string {
    return `${baseUrl}/api/assets/${guideId}/frames/${encodeURIComponent(fileName)}`;
  }

  videoUrl(baseUrl: string, guideId: string): string {
    return `${baseUrl}/api/assets/${guideId}/video`;
  }

  placeholderUrl(baseUrl: string, file: string): string {
    return `${baseUrl}/api/assets/placeholders/${encodeURIComponent(file)}`;
  }

  frameFilePath(guideId: string, fileName: string): string {
    return this.framePath(guideId, fileName);
  }

  async deleteAssets(guideId: string): Promise<void> {
    try {
      rmSync(path.join(this.assetsRoot, guideId), {
        recursive: true,
        force: true,
      });
    } catch {
      // Ignore cleanup errors.
    }
  }
}
