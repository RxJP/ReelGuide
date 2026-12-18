#!/usr/bin/env node
/**
 * Bundles each ReelGuide AWS Lambda handler with esbuild.
 *
 * Usage:
 *   node infra/lambdas/build.mjs [--out infra/.build] [--backend backend]
 *
 * The backend's node_modules supplies esbuild and all runtime dependencies;
 * each Lambda receives a self-contained ESM bundle at <out>/<key>/index.mjs.
 */
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { stat } from 'node:fs/promises';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, '..', '..');

function parseArgs(argv) {
  const options = {
    out: path.join(repoRoot, 'infra', '.build'),
    backend: path.join(repoRoot, 'backend'),
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--out') {
      const value = argv[index + 1];
      if (!value) throw new Error('--out requires a directory path');
      options.out = path.resolve(process.cwd(), value);
      index += 1;
    } else if (arg === '--backend') {
      const value = argv[index + 1];
      if (!value) throw new Error('--backend requires a directory path');
      options.backend = path.resolve(process.cwd(), value);
      index += 1;
    } else if (arg === '--help' || arg === '-h') {
      console.log('Usage: node infra/lambdas/build.mjs [--out DIR] [--backend DIR]');
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return options;
}

const options = parseArgs(process.argv.slice(2));
const requireFromBackend = createRequire(path.join(options.backend, 'package.json'));
const esbuild = requireFromBackend('esbuild');

const ENTRIES = {
  api: 'src/aws/lambda/api.ts',
  transcribe: 'src/aws/lambda/transcribe.ts',
  plan: 'src/aws/lambda/plan-moments.ts',
  extract: 'src/aws/lambda/extract-frames.ts',
  generate: 'src/aws/lambda/generate.ts',
  finalize: 'src/aws/lambda/finalize.ts',
  fail: 'src/aws/lambda/fail.ts',
};

async function main() {
  let totalBytes = 0;
  for (const [key, relativeEntry] of Object.entries(ENTRIES)) {
    const entryPath = path.join(options.backend, relativeEntry);
    const outfile = path.join(options.out, key, 'index.mjs');
    const result = await esbuild.build({
      entryPoints: [entryPath],
      outfile,
      absWorkingDir: options.backend,
      bundle: true,
      platform: 'node',
      format: 'esm',
      target: 'node20',
      mainFields: ['module', 'main'],
      conditions: ['node', 'import', 'module', 'default'],
      sourcemap: false,
      minify: false,
      legalComments: 'none',
      logLevel: 'warning',
      metafile: true,
    });
    if (result.errors.length > 0) {
      throw new Error(`esbuild reported errors bundling ${key}`);
    }
    const info = await stat(outfile);
    totalBytes += info.size;
    console.log(`[build] ${key}: ${relativeEntry} -> ${path.relative(repoRoot, outfile)} (${(info.size / 1024).toFixed(1)} KiB)`);
  }
  console.log(`[build] Bundled ${Object.keys(ENTRIES).length} Lambda handlers (${(totalBytes / (1024 * 1024)).toFixed(2)} MiB total)`);
}

main().catch((error) => {
  console.error('[build] failed:', error instanceof Error ? error.message : error);
  process.exit(1);
});
