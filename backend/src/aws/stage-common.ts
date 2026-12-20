import path from 'node:path';
import type { GuideRepository } from '../store/types.js';
import type { StoredGuideRecord } from '../types.js';
import { TEMPLATE_PLACEHOLDER_FILE } from '../types.js';
import { loadAwsConfig, type AwsRuntimeConfig } from './config.js';
import { DynamoGuideStore } from './dynamo-guide-store.js';
import { S3Storage } from './s3-storage.js';

export interface StageRuntime {
  config: AwsRuntimeConfig;
  store: DynamoGuideStore;
  storage: S3Storage;
}

export function createStageRuntime(
  env: NodeJS.ProcessEnv = process.env,
  overrides: Partial<AwsRuntimeConfig> = {}
): StageRuntime {
  // Pipeline stage Lambdas never authenticate API requests; override the
  // AWS API default (cognito) so stage functions don't require Cognito IDs.
  const config = loadAwsConfig(env, { authMode: 'local', ...overrides });
  return {
    config,
    store: new DynamoGuideStore({
      tableName: config.guidesTable,
      region: config.region,
    }),
    storage: new S3Storage({
      region: config.region,
      rawBucket: config.rawBucket,
      assetsBucket: config.assetsBucket,
      assetsBaseUrl: config.assetsBaseUrl,
      uploadUrlTtlSeconds: config.uploadUrlTtlSeconds,
    }),
  };
}

export interface BaseStageEvent {
  guideId: string;
  baseUrl?: string;
  from?: string;
}

export async function loadGuideOrThrow(
  store: GuideRepository,
  guideId: string
): Promise<StoredGuideRecord> {
  if (!guideId) {
    throw new Error('Stage event is missing guideId');
  }
  const guide = await store.get(guideId);
  if (!guide) {
    throw new Error(`Guide not found: ${guideId}`);
  }
  return guide;
}

export function errorMessageOf(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === 'string' && error.trim()) return error.trim();
  return 'Unknown processing error';
}

export function defaultPlaceholderDir(): string {
  const taskRoot = process.env.LAMBDA_TASK_ROOT || process.cwd();
  return path.join(taskRoot, 'assets', 'placeholders');
}

export function placeholderFileFor(template: StoredGuideRecord['template']): string {
  return TEMPLATE_PLACEHOLDER_FILE[template];
}
