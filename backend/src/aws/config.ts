import { MAX_UPLOAD_BYTES, type AuthMode } from '../config.js';

export type TranscribeProvider = 'aws' | 'fixture';

export interface AwsRuntimeConfig {
  region: string;
  guidesTable: string;
  rawBucket: string;
  assetsBucket: string;
  /** Assets bucket base URL (no trailing slash); stored keys are presigned on read. */
  assetsBaseUrl: string;
  authMode: AuthMode;
  cognitoUserPoolId?: string;
  cognitoClientId?: string;
  stateMachineArn?: string;
  bedrockPlanModelId: string;
  bedrockVisionModelId: string;
  bedrockMaxTokens: number;
  transcribeProvider: TranscribeProvider;
  transcribePollIntervalMs: number;
  transcribeMaxPolls: number;
  planMaxMoments: number;
  maxExtractFrames: number;
  uploadUrlTtlSeconds: number;
  maxUploadBytes: number;
  publicBaseUrl?: string;
  corsOrigins: string[];
}

function trimmed(value: string | undefined): string {
  return (value ?? '').trim();
}

function required(value: string, name: string): string {
  if (!value) {
    throw new Error(`Missing required AWS runtime setting: ${name}`);
  }
  return value;
}

function parsePositiveInt(
  value: string | number | undefined,
  fallback: number
): number {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
  }
  const raw = trimmed(value);
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function parseCorsOrigins(value: string | undefined): string[] {
  return trimmed(value)
    .split(',')
    .map((origin) => origin.trim().replace(/\/+$/, ''))
    .filter(Boolean);
}

export function loadAwsConfig(
  env: NodeJS.ProcessEnv = process.env,
  overrides: Partial<AwsRuntimeConfig> = {}
): AwsRuntimeConfig {
  const region = overrides.region ?? (trimmed(env.AWS_REGION) || 'us-east-1');

  const authModeRaw = trimmed(env.AUTH_MODE).toLowerCase();
  const authMode: AuthMode =
    overrides.authMode ??
    (authModeRaw === 'local' ? 'local' : 'cognito');

  const providerRaw = trimmed(env.TRANSCRIBE_PROVIDER).toLowerCase();
  const transcribeProvider: TranscribeProvider =
    overrides.transcribeProvider ??
    (providerRaw === 'aws' ? 'aws' : 'fixture');

  const corsOrigins =
    overrides.corsOrigins ??
    parseCorsOrigins(env.CORS_ORIGINS || 'http://localhost:3000');

  const assetsBaseUrl = (
    overrides.assetsBaseUrl ?? trimmed(env.ASSETS_BASE_URL)
  ).replace(/\/+$/, '');

  const publicBaseUrlRaw = (
    overrides.publicBaseUrl ??
    trimmed(env.PUBLIC_BASE_URL)
  ).replace(/\/+$/, '');

  const config: AwsRuntimeConfig = {
    region,
    guidesTable: required(
      overrides.guidesTable ?? trimmed(env.GUIDES_TABLE),
      'GUIDES_TABLE'
    ),
    rawBucket: required(
      overrides.rawBucket ?? trimmed(env.RAW_BUCKET),
      'RAW_BUCKET'
    ),
    assetsBucket: required(
      overrides.assetsBucket ?? trimmed(env.ASSETS_BUCKET),
      'ASSETS_BUCKET'
    ),
    assetsBaseUrl: required(assetsBaseUrl, 'ASSETS_BASE_URL'),
    authMode,
    cognitoUserPoolId:
      overrides.cognitoUserPoolId ??
      (trimmed(env.COGNITO_USER_POOL_ID) || undefined),
    cognitoClientId:
      overrides.cognitoClientId ??
      (trimmed(env.COGNITO_CLIENT_ID) || undefined),
    stateMachineArn:
      overrides.stateMachineArn ??
      (trimmed(env.STATE_MACHINE_ARN) || undefined),
    bedrockPlanModelId:
      overrides.bedrockPlanModelId ??
      (trimmed(env.BEDROCK_PLAN_MODEL_ID) || 'qwen.qwen3-coder-next'),
    bedrockVisionModelId:
      overrides.bedrockVisionModelId ??
      (trimmed(env.BEDROCK_VISION_MODEL_ID) ||
        'qwen.qwen3-vl-235b-a22b-instruct'),
    bedrockMaxTokens:
      overrides.bedrockMaxTokens ??
      parsePositiveInt(env.BEDROCK_MAX_TOKENS, 2500),
    transcribeProvider,
    transcribePollIntervalMs:
      overrides.transcribePollIntervalMs ??
      parsePositiveInt(env.TRANSCRIBE_POLL_INTERVAL_MS, 3000),
    transcribeMaxPolls:
      overrides.transcribeMaxPolls ??
      parsePositiveInt(env.TRANSCRIBE_MAX_POLLS, 100),
    planMaxMoments:
      overrides.planMaxMoments ?? parsePositiveInt(env.PLAN_MAX_MOMENTS, 8),
    maxExtractFrames:
      overrides.maxExtractFrames ?? parsePositiveInt(env.MAX_EXTRACT_FRAMES, 10),
    uploadUrlTtlSeconds:
      overrides.uploadUrlTtlSeconds ??
      parsePositiveInt(env.UPLOAD_URL_TTL_SECONDS, 900),
    maxUploadBytes: overrides.maxUploadBytes ?? MAX_UPLOAD_BYTES,
    publicBaseUrl: publicBaseUrlRaw || undefined,
    corsOrigins,
  };

  if (config.authMode === 'cognito') {
    required(config.cognitoUserPoolId ?? '', 'COGNITO_USER_POOL_ID');
    required(config.cognitoClientId ?? '', 'COGNITO_CLIENT_ID');
  }

  return config;
}
