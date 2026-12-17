import type { Context } from 'hono';
import type { BearerTokenVerifier } from './auth.js';
import type { AppConfig } from './config.js';
import type { PipelineRunner } from './store/types.js';
import type { GuideRepository } from './store/types.js';
import type { GuideStorage } from './storage/types.js';

export interface AppDeps {
  config: AppConfig;
  store: GuideRepository;
  storage: GuideStorage;
  pipeline: PipelineRunner;
  /** Required when config.authMode === 'cognito'. */
  verifyBearerToken?: BearerTokenVerifier;
}

export function resolveBaseUrl(c: Context, config: AppConfig): string {
  if (config.publicBaseUrl) return config.publicBaseUrl;
  const url = new URL(c.req.url);
  const forwardedProto = c.req
    .header('x-forwarded-proto')
    ?.split(',')[0]
    ?.trim();
  if (forwardedProto) {
    return `${forwardedProto}://${url.host}`;
  }
  return url.origin;
}
