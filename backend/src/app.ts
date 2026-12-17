import path from 'node:path';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import type { AppConfig } from './config.js';
import type { AppDeps } from './deps.js';
import { errorBody, HttpError } from './errors.js';
import { LocalPipeline } from './pipeline/local-pipeline.js';
import { registerAssetRoutes } from './routes/assets.js';
import { registerGuideRoutes } from './routes/guides.js';
import { registerUploadRoutes } from './routes/uploads.js';
import { JsonGuideStore } from './store/json-store.js';
import { LocalStorage } from './storage/local-storage.js';

function resolveCorsOrigin(origin: string, config: AppConfig): string | null {
  if (!origin) return null;
  if (config.corsOrigins.includes(origin)) return origin;
  try {
    const url = new URL(origin);
    if (
      url.protocol === 'http:' &&
      (url.hostname === 'localhost' || url.hostname === '127.0.0.1')
    ) {
      return origin;
    }
  } catch {
    // Ignore malformed Origin headers.
  }
  return null;
}

export function createApp(deps: AppDeps): Hono {
  const app = new Hono();

  app.use(
    '*',
    cors({
      origin: (origin) => resolveCorsOrigin(origin, deps.config),
      allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD'],
      allowHeaders: ['Authorization', 'Content-Type', 'Range'],
      exposeHeaders: ['Content-Range', 'Content-Length', 'Accept-Ranges'],
      maxAge: 86400,
    })
  );

  app.get('/api/health', (c) =>
    c.json({
      ok: true,
      service: 'reelguide-backend',
      authMode: deps.config.authMode,
    })
  );

  registerUploadRoutes(app, deps);
  registerGuideRoutes(app, deps);
  registerAssetRoutes(app, deps);

  app.onError((err, c) => {
    if (err instanceof HttpError) {
      return c.json(errorBody(err.code, err.message, err.details), err.status as 400);
    }
    console.error('[error]', err);
    return c.json(errorBody('INTERNAL_ERROR', 'Internal server error'), 500);
  });

  app.notFound((c) => c.json(errorBody('NOT_FOUND', 'Route not found'), 404));

  return app;
}

export interface LocalAppContext extends AppDeps {
  app: Hono;
}

export async function createLocalApp(config: AppConfig): Promise<LocalAppContext> {
  const store = new JsonGuideStore(path.join(config.dataDir, 'guides.json'));
  await store.recoverInterrupted();

  const storage = new LocalStorage({
    dataDir: config.dataDir,
    secret: config.localUploadSecret,
    uploadUrlTtlMs: config.uploadUrlTtlMs,
    maxUploadBytes: config.maxUploadBytes,
  });

  const pipeline = new LocalPipeline({
    store,
    storage,
    config,
    placeholdersDir: config.placeholdersDir,
  });

  const app = createApp({ config, store, storage, pipeline });
  return { app, config, store, storage, pipeline };
}
