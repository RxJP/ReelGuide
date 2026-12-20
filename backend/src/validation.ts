import { z } from 'zod';
import { badRequest } from './errors.js';

export const ALLOWED_VIDEO_TYPES = [
  'video/mp4',
  'video/quicktime',
  'video/webm',
] as const;

export const GUIDE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

export const presignSchema = z.object({
  fileName: z.string().trim().min(1).max(255),
  contentType: z.enum(ALLOWED_VIDEO_TYPES),
  fileSizeBytes: z.number().int().positive().max(500 * 1024 * 1024),
});

export const createGuideSchema = z.object({
  guideId: z.string().regex(GUIDE_ID_PATTERN, 'Invalid guideId'),
  s3Key: z.string().min(1).max(1024),
  title: z.string().trim().min(1).max(200),
  template: z.enum(['cookbook', 'leetcode', 'tutorial']),
  language: z.enum(['en-US', 'en-IN', 'hi-IN']),
  notes: z.string().max(5000).optional(),
  isPublic: z.boolean().optional(),
  // Optional media metadata accepted from the frontend; the backend probes the
  // uploaded file with ffprobe when available and uses these as fallbacks.
  videoFileName: z.string().trim().min(1).max(255).optional(),
  videoFileSizeLabel: z.string().trim().min(1).max(64).optional(),
  videoResolution: z.string().trim().min(1).max(64).optional(),
  duration: z.string().trim().min(1).max(32).optional(),
  durationSeconds: z.number().int().nonnegative().optional(),
});

export const visibilitySchema = z.object({
  isPublic: z.boolean(),
});

export const exploreQuerySchema = z.object({
  category: z.enum(['all', 'cooking', 'programming', 'general']).default('all'),
});

export const myGuidesQuerySchema = z.object({
  status: z
    .enum(['all', 'completed', 'processing', 'failed'])
    .default('all'),
});

export function validate<T>(schema: z.ZodType<T>, data: unknown): T {
  const result = schema.safeParse(data);
  if (!result.success) {
    const details = result.error.issues.map((issue) => ({
      path: issue.path.join('.'),
      message: issue.message,
    }));
    throw badRequest('VALIDATION_ERROR', 'Invalid request data', details);
  }
  return result.data;
}
