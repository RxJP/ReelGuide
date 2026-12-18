import type { Hono } from 'hono';
import { createApp } from '../app.js';
import type { BearerTokenVerifier } from '../auth.js';
import { loadConfig } from '../config.js';
import type { AppDeps } from '../deps.js';
import type { PipelineRunner } from '../store/types.js';
import type { GuideRepository } from '../store/types.js';
import type { GuideStorage } from '../storage/types.js';
import { loadAwsConfig, type AwsRuntimeConfig } from './config.js';
import { createCognitoBearerVerifier } from './cognito-verifier.js';
import { DynamoGuideStore } from './dynamo-guide-store.js';
import { StepFunctionsPipeline } from './pipeline.js';
import { S3Storage } from './s3-storage.js';

export interface CreateAwsApiAppOptions {
  configOverrides?: Partial<AwsRuntimeConfig>;
  store?: GuideRepository;
  storage?: GuideStorage;
  pipeline?: PipelineRunner;
  verifyBearerToken?: BearerTokenVerifier;
}

export interface AwsApiApp {
  app: Hono;
  config: AwsRuntimeConfig;
  deps: AppDeps;
}

/**
 * Wires the Hono API app to DynamoDB, S3/CloudFront, Step Functions, and
 * Cognito JWT verification for the AWS Lambda runtime.
 */
export function createAwsApiApp(
  env: NodeJS.ProcessEnv = process.env,
  options: CreateAwsApiAppOptions = {}
): AwsApiApp {
  const awsConfig = loadAwsConfig(env, options.configOverrides);

  const appConfig = loadConfig(env, {
    authMode: awsConfig.authMode,
    publicBaseUrl: awsConfig.publicBaseUrl ?? '',
    dataDir: '/tmp/reelguide-aws',
    pipelineStageDelayMs: 0,
    localUploadSecret: env.LOCAL_UPLOAD_SECRET ?? 'unused-in-aws-mode',
    corsOrigins: awsConfig.corsOrigins,
    maxUploadBytes: awsConfig.maxUploadBytes,
    uploadUrlTtlMs: awsConfig.uploadUrlTtlSeconds * 1000,
  });

  const store =
    options.store ??
    new DynamoGuideStore({
      tableName: awsConfig.guidesTable,
      region: awsConfig.region,
    });

  const storage =
    options.storage ??
    new S3Storage({
      region: awsConfig.region,
      rawBucket: awsConfig.rawBucket,
      assetsBucket: awsConfig.assetsBucket,
      assetsBaseUrl: awsConfig.assetsBaseUrl,
      uploadUrlTtlSeconds: awsConfig.uploadUrlTtlSeconds,
    });

  let pipeline = options.pipeline;
  if (!pipeline) {
    if (!awsConfig.stateMachineArn) {
      throw new Error('Missing STATE_MACHINE_ARN for AWS API runtime');
    }
    pipeline = new StepFunctionsPipeline({
      stateMachineArn: awsConfig.stateMachineArn,
      region: awsConfig.region,
    });
  }

  let verifyBearerToken = options.verifyBearerToken;
  if (awsConfig.authMode === 'cognito' && !verifyBearerToken) {
    verifyBearerToken = createCognitoBearerVerifier({
      userPoolId: awsConfig.cognitoUserPoolId ?? '',
      clientId: awsConfig.cognitoClientId ?? '',
      tokenUse: 'id',
    });
  }

  const deps: AppDeps = {
    config: appConfig,
    store,
    storage,
    pipeline,
    ...(verifyBearerToken ? { verifyBearerToken } : {}),
  };

  return { app: createApp(deps), config: awsConfig, deps };
}
