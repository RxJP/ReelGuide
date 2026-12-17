import { serve } from '@hono/node-server';
import { createLocalApp } from './app.js';
import { loadConfig } from './config.js';

const config = loadConfig();
const { app } = await createLocalApp(config);

const server = serve(
  {
    fetch: app.fetch,
    port: config.port,
    hostname: config.host,
  },
  (info) => {
    console.log(
      `[reelguide-backend] listening on http://${config.host}:${info.port}`
    );
    console.log(`[reelguide-backend] data dir: ${config.dataDir}`);
    console.log(
      `[reelguide-backend] pipeline stage delay: ${config.pipelineStageDelayMs}ms`
    );
  }
);

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    console.log(`\n[reelguide-backend] ${signal} received, shutting down`);
    server.close(() => process.exit(0));
  });
}
