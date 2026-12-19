import { execFile } from 'node:child_process';
import { mkdir, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import {
  CopyObjectCommand,
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { probeVideoMetadata, type VideoMetadata } from '../pipeline/metadata.js';
import { sanitizeFileName } from '../utils.js';
import type {
  GuideStorage,
  PresignInput,
  PresignResult,
} from '../storage/types.js';

const execFileAsync = promisify(execFile);

export interface S3StorageOptions {
  region: string;
  rawBucket: string;
  assetsBucket: string;
  assetsBaseUrl: string;
  uploadUrlTtlSeconds: number;
  /** Max object size to download for ffprobe during guide creation. */
  maxProbeBytes?: number;
  /** Lifetime of presigned S3 asset GET URLs when CloudFront is unavailable. */
  assetUrlTtlSeconds?: number;
  client?: S3Client;
  /** Test seam for presigned URL generation. */
  signUrl?: (command: PutObjectCommand | GetObjectCommand) => Promise<string>;
}

function sanitizeUserSegment(userId: string): string {
  const cleaned = userId.replace(/[^A-Za-z0-9._@-]/g, '_').slice(0, 64);
  return cleaned || 'local-user';
}

function encodeS3Path(key: string): string {
  return key
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

function errorName(error: unknown): string {
  if (error && typeof error === 'object') {
    const record = error as {
      name?: unknown;
      Code?: unknown;
      $metadata?: { httpStatusCode?: unknown };
    };
    if (record.$metadata?.httpStatusCode === 404) return 'NotFound';
    if (typeof record.name === 'string') return record.name;
    if (typeof record.Code === 'string') return record.Code;
  }
  return '';
}

function isNotFound(error: unknown): boolean {
  return ['NotFound', 'NoSuchKey', '404'].includes(errorName(error));
}

async function readBodyBytes(body: unknown): Promise<Uint8Array> {
  if (!body) {
    throw new Error('S3 response body was empty');
  }
  const candidate = body as {
    transformToByteArray?: () => Promise<Uint8Array>;
  };
  if (typeof candidate.transformToByteArray === 'function') {
    return await candidate.transformToByteArray();
  }
  const chunks: Uint8Array[] = [];
  for await (const chunk of body as AsyncIterable<Uint8Array | string>) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
  }
  return Buffer.concat(chunks);
}

/**
 * S3 + CloudFront implementation of the storage seam.
 *
 * Raw uploads live in the private raw bucket under
 * `uploads/<userId>/<guideId>/<fileName>`. Extracted frames and the playable
 * video copy live in the assets bucket under `<guideId>/...` and are served via
 * CloudFront (`ASSETS_BASE_URL`).
 */
export class S3Storage implements GuideStorage {
  readonly kind = 's3' as const;
  private readonly client: S3Client;
  private readonly options: S3StorageOptions;
  private readonly assetsBaseUrl: string;
  private readonly signUrl: (
    command: PutObjectCommand | GetObjectCommand
  ) => Promise<string>;
  private ffprobeAvailable: boolean | null = null;

  constructor(options: S3StorageOptions) {
    this.options = options;
    this.client = options.client ?? new S3Client({ region: options.region });
    this.assetsBaseUrl = options.assetsBaseUrl.replace(/\/+$/, '');
    this.signUrl =
      options.signUrl ??
      ((command) => {
        const expiresIn =
          command instanceof GetObjectCommand
            ? options.assetUrlTtlSeconds ?? 3600
            : options.uploadUrlTtlSeconds;
        return getSignedUrl(this.client, command, { expiresIn });
      });
  }

  buildS3Key(userId: string, guideId: string, fileName: string): string {
    const safeUser = sanitizeUserSegment(userId);
    const safeName = sanitizeFileName(fileName);
    return `uploads/${safeUser}/${guideId}/${safeName}`;
  }

  async createPresignedUpload(input: PresignInput): Promise<PresignResult> {
    const s3Key = this.buildS3Key(input.userId, input.guideId, input.fileName);
    const command = new PutObjectCommand({
      Bucket: this.options.rawBucket,
      Key: s3Key,
      ContentType: input.contentType.toLowerCase(),
    });
    const uploadUrl = await this.signUrl(command);
    return { uploadUrl, s3Key, guideId: input.guideId };
  }

  async rawFileExists(s3Key: string): Promise<boolean> {
    try {
      await this.client.send(
        new HeadObjectCommand({
          Bucket: this.options.rawBucket,
          Key: s3Key,
        })
      );
      return true;
    } catch (error) {
      if (isNotFound(error)) return false;
      throw error;
    }
  }

  async rawFileSize(s3Key: string): Promise<number | undefined> {
    try {
      const result = await this.client.send(
        new HeadObjectCommand({
          Bucket: this.options.rawBucket,
          Key: s3Key,
        })
      );
      return typeof result.ContentLength === 'number'
        ? result.ContentLength
        : undefined;
    } catch (error) {
      if (isNotFound(error)) return undefined;
      throw error;
    }
  }

  private async hasFfprobe(): Promise<boolean> {
    if (this.ffprobeAvailable !== null) return this.ffprobeAvailable;
    try {
      await execFileAsync(process.env.FFPROBE_PATH || 'ffprobe', ['-version'], {
        timeout: 3000,
      });
      this.ffprobeAvailable = true;
    } catch {
      this.ffprobeAvailable = false;
    }
    return this.ffprobeAvailable;
  }

  /**
   * Probes small uploads when ffprobe is available in the runtime (e.g. a
   * Lambda layer/custom image). Otherwise returns null so the route falls back
   * to client-provided metadata and pipeline-container probing.
   */
  async probeRawVideo(s3Key: string): Promise<VideoMetadata | null> {
    try {
      const head = await this.client.send(
        new HeadObjectCommand({
          Bucket: this.options.rawBucket,
          Key: s3Key,
        })
      );
      const size = head.ContentLength ?? 0;
      const maxProbeBytes = this.options.maxProbeBytes ?? 25 * 1024 * 1024;
      if (size <= 0 || size > maxProbeBytes) return null;
      if (!(await this.hasFfprobe())) return null;

      const result = await this.client.send(
        new GetObjectCommand({
          Bucket: this.options.rawBucket,
          Key: s3Key,
        })
      );
      const bytes = await readBodyBytes(result.Body);
      const dir = path.join(tmpdir(), 'reelguide-probe');
      await mkdir(dir, { recursive: true });
      const tempPath = path.join(dir, `${randomUUID()}.mp4`);
      await writeFile(tempPath, bytes);
      try {
        return await probeVideoMetadata(tempPath);
      } finally {
        await unlink(tempPath).catch(() => {});
      }
    } catch {
      return null;
    }
  }

  async deleteRaw(s3Key: string): Promise<void> {
    try {
      await this.client.send(
        new DeleteObjectCommand({
          Bucket: this.options.rawBucket,
          Key: s3Key,
        })
      );
    } catch (error) {
      if (!isNotFound(error)) throw error;
    }
  }

  async deleteAssets(guideId: string): Promise<void> {
    const prefix = `${guideId}/`;
    let continuationToken: string | undefined;
    do {
      const listed = await this.client.send(
        new ListObjectsV2Command({
          Bucket: this.options.assetsBucket,
          Prefix: prefix,
          ContinuationToken: continuationToken,
        })
      );
      const keys = (listed.Contents ?? [])
        .map((item) => item.Key)
        .filter((key): key is string => Boolean(key));
      if (keys.length > 0) {
        await this.client.send(
          new DeleteObjectsCommand({
            Bucket: this.options.assetsBucket,
            Delete: { Objects: keys.map((Key) => ({ Key })), Quiet: true },
          })
        );
      }
      continuationToken = listed.IsTruncated
        ? listed.NextContinuationToken
        : undefined;
    } while (continuationToken);
  }

  private assetKeyFromUrl(rawUrl: string): string | undefined {
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      return undefined;
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return undefined;
    }
    const host = parsed.hostname.toLowerCase();
    const bucket = this.options.assetsBucket.toLowerCase();
    const region = this.options.region.toLowerCase();
    const virtualHosts = new Set([
      `${bucket}.s3.${region}.amazonaws.com`,
      `${bucket}.s3.${region}.amazonaws.com.cn`,
      `${bucket}.s3.amazonaws.com`,
      `${bucket}.s3-${region}.amazonaws.com`,
    ]);
    const pathStyleHosts = new Set([
      `s3.${region}.amazonaws.com`,
      `s3.${region}.amazonaws.com.cn`,
      `s3.amazonaws.com`,
      `s3-${region}.amazonaws.com`,
    ]);
    let rawKeyPath = '';
    if (virtualHosts.has(host)) {
      rawKeyPath = parsed.pathname.replace(/^\/+/, '');
    } else if (pathStyleHosts.has(host)) {
      const segments = parsed.pathname.split('/').filter(Boolean);
      if (!segments.length || segments[0] !== this.options.assetsBucket) {
        return undefined;
      }
      rawKeyPath = segments.slice(1).join('/');
    } else {
      return undefined;
    }
    if (!rawKeyPath) return undefined;
    try {
      return rawKeyPath
        .split('/')
        .map((segment) => decodeURIComponent(segment))
        .join('/');
    } catch {
      return rawKeyPath;
    }
  }

  /**
   * When CloudFront is unavailable, pipeline records store direct S3 asset
   * URLs. Sign a short-lived GET URL for the stored assets-bucket key; leave
   * CloudFront/local URLs untouched.
   */
  async resolveAssetUrl(url: string): Promise<string> {
    const key = this.assetKeyFromUrl(url);
    if (!key || key.includes('\0')) return url;
    return await this.signUrl(
      new GetObjectCommand({ Bucket: this.options.assetsBucket, Key: key })
    );
  }

  frameUrl(_baseUrl: string, guideId: string, fileName: string): string {
    return `${this.assetsBaseUrl}/${encodeURIComponent(guideId)}/frames/${encodeURIComponent(fileName)}`;
  }

  videoUrl(_baseUrl: string, guideId: string): string {
    return `${this.assetsBaseUrl}/${encodeURIComponent(guideId)}/video.mp4`;
  }

  placeholderUrl(_baseUrl: string, file: string): string {
    return `${this.assetsBaseUrl}/placeholders/${encodeURIComponent(file)}`;
  }

  async putFrame(
    guideId: string,
    fileName: string,
    bytes: Uint8Array
  ): Promise<void> {
    const safeFile = path.basename(fileName);
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.options.assetsBucket,
        Key: `${guideId}/frames/${safeFile}`,
        Body: bytes,
        ContentType: 'image/jpeg',
        CacheControl: 'public, max-age=31536000, immutable',
      })
    );
  }

  /** Copies the raw upload into the CDN bucket for in-browser playback. */
  async putVideoFromRaw(s3Key: string, guideId: string): Promise<void> {
    await this.client.send(
      new CopyObjectCommand({
        Bucket: this.options.assetsBucket,
        Key: `${guideId}/video.mp4`,
        CopySource: `/${this.options.rawBucket}/${encodeS3Path(s3Key)}`,
        MetadataDirective: 'COPY',
      })
    );
  }

  async getFrameBytes(guideId: string, fileName: string): Promise<Uint8Array> {
    const result = await this.client.send(
      new GetObjectCommand({
        Bucket: this.options.assetsBucket,
        Key: `${guideId}/frames/${path.basename(fileName)}`,
      })
    );
    return readBodyBytes(result.Body);
  }

  async getRawBytes(s3Key: string): Promise<Uint8Array> {
    const result = await this.client.send(
      new GetObjectCommand({
        Bucket: this.options.rawBucket,
        Key: s3Key,
      })
    );
    return readBodyBytes(result.Body);
  }

  async getPlaceholderBytes(file: string): Promise<Uint8Array> {
    const result = await this.client.send(
      new GetObjectCommand({
        Bucket: this.options.assetsBucket,
        Key: `placeholders/${path.basename(file)}`,
      })
    );
    return readBodyBytes(result.Body);
  }
}
