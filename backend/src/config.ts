import path from 'node:path';

export type AuthMode = 'local' | 'cognito';

export interface AppConfig {
  port: number;
  host: string;
  /** Explicit public base URL for upload/asset links. When unset, derived from each request's origin. */
  publicBaseUrl?: string;
  dataDir: string;
  placeholdersDir: string;
  authMode: AuthMode;
  pipelineStageDelayMs: number;
  localUploadSecret: string;
  corsOrigins: string[];
  maxUploadBytes: number;
  uploadUrlTtlMs: number;
}

export const MAX_UPLOAD_BYTES = 500 * 1024 * 1024;

function parseNumber(value: string | undefined, fallback: number): number {
  if (value === undefined || value.trim() === '') return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function normalizeBaseUrl(value: string | undefined): string | undefined {
  const trimmed = (value ?? '').trim().replace(/\/+$/, '');
  return trimmed ? trimmed : undefined;
}

export function loadConfig(
  env: NodeJS.ProcessEnv = process.env,
  overrides: Partial<AppConfig> = {}
): AppConfig {
  const envBaseUrl = normalizeBaseUrl(env.PUBLIC_BASE_URL);
  const overrideBaseUrl =
    overrides.publicBaseUrl !== undefined
      ? normalizeBaseUrl(overrides.publicBaseUrl)
      : undefined;

  const corsOrigins =
    overrides.corsOrigins ??
    (env.CORS_ORIGINS ?? '')
      .split(',')
      .map((origin) => origin.trim())
      .filter(Boolean);

  const envAuthMode = (env.AUTH_MODE ?? '').trim().toLowerCase();
  const authMode: AuthMode =
    overrides.authMode ??
    (envAuthMode === 'cognito' ? 'cognito' : 'local');

  return {
    port: overrides.port ?? parseNumber(env.PORT, 3001),
    host: overrides.host ?? (env.HOST?.trim() || '127.0.0.1'),
    publicBaseUrl:
      overrides.publicBaseUrl !== undefined ? overrideBaseUrl : envBaseUrl,
    dataDir: path.resolve(overrides.dataDir ?? env.DATA_DIR ?? './.data'),
    placeholdersDir: path.resolve(
      overrides.placeholdersDir ??
        env.PLACEHOLDERS_DIR ??
        path.join(process.cwd(), 'assets', 'placeholders')
    ),
    authMode,
    pipelineStageDelayMs: Math.max(
      0,
      overrides.pipelineStageDelayMs ??
        parseNumber(env.PIPELINE_STAGE_DELAY_MS, 1200)
    ),
    localUploadSecret:
      overrides.localUploadSecret ??
      env.LOCAL_UPLOAD_SECRET ??
      'reelguide-local-dev-secret',
    corsOrigins,
    maxUploadBytes:
      overrides.maxUploadBytes ?? MAX_UPLOAD_BYTES,
    uploadUrlTtlMs: overrides.uploadUrlTtlMs ?? 15 * 60 * 1000,
  };
}
