import type { VideoMetadata } from '../pipeline/metadata.js';

export interface PresignInput {
  userId: string;
  guideId: string;
  fileName: string;
  contentType: string;
  fileSizeBytes: number;
  baseUrl: string;
}

export interface PresignResult {
  uploadUrl: string;
  s3Key: string;
  guideId: string;
}

export interface UploadTokenPayload {
  s3Key: string;
  contentType: string;
  maxBytes: number;
  exp: number;
}

export type StorageKind = 'local' | 's3';

/**
 * Storage seam shared by the local filesystem adapter and the AWS S3 adapter.
 * Methods are async so both implementations can satisfy the same contract.
 */
export interface GuideStorage {
  readonly kind: StorageKind;

  buildS3Key(userId: string, guideId: string, fileName: string): string;

  createPresignedUpload(input: PresignInput): Promise<PresignResult>;

  rawFileExists(s3Key: string): Promise<boolean>;
  rawFileSize(s3Key: string): Promise<number | undefined>;
  probeRawVideo(s3Key: string): Promise<VideoMetadata | null>;

  deleteRaw(s3Key: string): Promise<void>;
  deleteAssets(guideId: string): Promise<void>;

  frameUrl(baseUrl: string, guideId: string, fileName: string): string;
  videoUrl(baseUrl: string, guideId: string): string;
  placeholderUrl(baseUrl: string, file: string): string;

  // Local-only upload/asset serving hooks.
  verifyUploadToken?(token: string): UploadTokenPayload;
  writeRawBody?(
    s3Key: string,
    body: ReadableStream<Uint8Array> | null,
    maxBytes: number
  ): Promise<number>;
  rawFilePath?(s3Key: string): string;
  frameFilePath?(guideId: string, fileName: string): string;

  // AWS-only pipeline hooks (implemented by S3Storage).
  putFrame?(guideId: string, fileName: string, bytes: Uint8Array): Promise<void>;
  putVideoFromRaw?(s3Key: string, guideId: string): Promise<void>;
  getFrameBytes?(guideId: string, fileName: string): Promise<Uint8Array>;
  getRawBytes?(s3Key: string): Promise<Uint8Array>;
  getPlaceholderBytes?(file: string): Promise<Uint8Array>;
  /** Resolves a stored asset URL to a browser-accessible URL (AWS fallback). */
  resolveAssetUrl?(url: string): Promise<string>;
}
