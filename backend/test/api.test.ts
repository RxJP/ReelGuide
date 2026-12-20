import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
} from 'node:fs';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { serve } from '@hono/node-server';
import { createLocalApp, type LocalAppContext } from '../src/app.js';
import { loadConfig } from '../src/config.js';

let ctx: LocalAppContext;
let server: Server;
let baseUrl = '';
let tmpDir = '';
let sampleVideoPath = '';
let sampleVideoSize = 0;

let aliceCookbookId = '';
let bobLeetcodeId = '';
let bobLeetcodeS3Key = '';
let carolTutorialId = '';

interface JsonResult {
  res: Response;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  body: any;
}

async function jsonRequest(
  pathname: string,
  init: RequestInit = {}
): Promise<JsonResult> {
  const res = await fetch(`${baseUrl}${pathname}`, init);
  const text = await res.text();
  let body: unknown;
  try {
    body = text ? JSON.parse(text) : undefined;
  } catch {
    body = text;
  }
  return { res, body };
}

function authHeaders(token: string, json = false): Record<string, string> {
  return {
    Authorization: `Bearer ${token}`,
    ...(json ? { 'Content-Type': 'application/json' } : {}),
  };
}

async function presignAndUpload(
  user: string,
  fileName: string
): Promise<{ uploadUrl: string; s3Key: string; guideId: string }> {
  const presign = await jsonRequest('/api/uploads/presign', {
    method: 'POST',
    headers: authHeaders(user, true),
    body: JSON.stringify({
      fileName,
      contentType: 'video/mp4',
      fileSizeBytes: sampleVideoSize,
    }),
  });
  assert.equal(presign.res.status, 200);
  assert.equal(typeof presign.body.uploadUrl, 'string');
  assert.match(presign.body.s3Key, new RegExp(`^uploads/${user}/`));

  const putRes = await fetch(presign.body.uploadUrl as string, {
    method: 'PUT',
    headers: {
      'Content-Type': 'video/mp4',
      Origin: 'http://localhost:3000',
    },
    body: readFileSync(sampleVideoPath),
  });
  assert.equal(putRes.status, 200);
  assert.equal(
    putRes.headers.get('access-control-allow-origin'),
    'http://localhost:3000'
  );

  return presign.body as {
    uploadUrl: string;
    s3Key: string;
    guideId: string;
  };
}

async function createGuide(
  user: string,
  template: 'cookbook' | 'leetcode' | 'tutorial',
  title: string
): Promise<{
  upload: { uploadUrl: string; s3Key: string; guideId: string };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  created: any;
}> {
  const upload = await presignAndUpload(
    user,
    `${template}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.mp4`
  );
  const { res, body } = await jsonRequest('/api/guides', {
    method: 'POST',
    headers: authHeaders(user, true),
    body: JSON.stringify({
      guideId: upload.guideId,
      s3Key: upload.s3Key,
      title,
      template,
      language: 'en-US',
      notes: 'Test notes',
    }),
  });
  assert.equal(res.status, 202, JSON.stringify(body));
  return { upload, created: body };
}

async function pollGuide(
  id: string,
  token: string | undefined,
  predicate: (guide: Record<string, unknown>) => boolean,
  timeoutMs = 8000
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
): Promise<any> {
  const deadline = Date.now() + timeoutMs;
  let last: unknown;
  while (Date.now() < deadline) {
    const headers: Record<string, string> = token
      ? { Authorization: `Bearer ${token}` }
      : {};
    const { res, body } = await jsonRequest(`/api/guides/${id}`, { headers });
    if (res.status === 200) {
      last = body;
      if (predicate(body as Record<string, unknown>)) return body;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(
    `Timed out waiting for guide ${id}; last=${JSON.stringify(last)}`
  );
}

before(async () => {
  tmpDir = mkdtempSync(path.join(tmpdir(), 'reelguide-backend-test-'));
  sampleVideoPath = path.join(tmpDir, 'sample.mp4');
  execFileSync(
    'ffmpeg',
    [
      '-y',
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      'testsrc=duration=2:size=320x240:rate=10',
      '-pix_fmt',
      'yuv420p',
      sampleVideoPath,
    ],
    { timeout: 30_000 }
  );
  sampleVideoSize = statSync(sampleVideoPath).size;

  const config = loadConfig(
    { DATA_DIR: tmpDir, PIPELINE_STAGE_DELAY_MS: '10' },
    {
      dataDir: tmpDir,
      placeholdersDir: path.resolve('assets/placeholders'),
      pipelineStageDelayMs: 10,
      publicBaseUrl: '',
    }
  );

  ctx = await createLocalApp(config);
  server = serve({
    fetch: ctx.app.fetch,
    port: 0,
    hostname: '127.0.0.1',
  }) as unknown as Server;
  if (!server.listening) await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  baseUrl = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  if (server) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  if (tmpDir) {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('health check and presign validation', async () => {
  const health = await jsonRequest('/api/health');
  assert.equal(health.res.status, 200);
  assert.equal(health.body.ok, true);

  const noAuth = await jsonRequest('/api/uploads/presign', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      fileName: 'a.mp4',
      contentType: 'video/mp4',
      fileSizeBytes: 100,
    }),
  });
  assert.equal(noAuth.res.status, 401);
  assert.equal(noAuth.body.error.code, 'UNAUTHORIZED');

  const badBody = await jsonRequest('/api/uploads/presign', {
    method: 'POST',
    headers: authHeaders('alice', true),
    body: JSON.stringify({
      fileName: 'malware.exe',
      contentType: 'application/zip',
      fileSizeBytes: 10,
    }),
  });
  assert.equal(badBody.res.status, 400);
  assert.equal(badBody.body.error.code, 'VALIDATION_ERROR');

  const tooLarge = await jsonRequest('/api/uploads/presign', {
    method: 'POST',
    headers: authHeaders('alice', true),
    body: JSON.stringify({
      fileName: 'huge.mp4',
      contentType: 'video/mp4',
      fileSizeBytes: 500 * 1024 * 1024 + 1,
    }),
  });
  assert.equal(tooLarge.res.status, 400);
  assert.equal(tooLarge.body.error.code, 'VALIDATION_ERROR');

  const presign = await jsonRequest('/api/uploads/presign', {
    method: 'POST',
    headers: authHeaders('alice', true),
    body: JSON.stringify({
      fileName: 'Batch Cooking!.mp4',
      contentType: 'video/mp4',
      fileSizeBytes: sampleVideoSize,
    }),
  });
  assert.equal(presign.res.status, 200);
  assert.equal(typeof presign.body.uploadUrl, 'string');
  assert.equal(typeof presign.body.guideId, 'string');
  assert.equal(
    presign.body.s3Key,
    `uploads/alice/${presign.body.guideId}/Batch_Cooking_.mp4`
  );

  const badTokenPut = await fetch(`${baseUrl}/api/local-uploads/not-a-token`, {
    method: 'PUT',
    headers: { 'Content-Type': 'video/mp4' },
    body: 'data',
  });
  assert.equal(badTokenPut.status, 403);

  const mismatchPut = await fetch(presign.body.uploadUrl as string, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/octet-stream' },
    body: 'data',
  });
  assert.equal(mismatchPut.status, 400);
  const mismatchBody = (await mismatchPut.json()) as {
    error: { code: string };
  };
  assert.equal(mismatchBody.error.code, 'CONTENT_TYPE_MISMATCH');
});

test('cookbook guide: upload, async pipeline, completed content, assets', async () => {
  const { upload, created } = await createGuide(
    'alice',
    'cookbook',
    'The Art of Homemade Ramen'
  );
  aliceCookbookId = created.id;

  assert.equal(created.id, upload.guideId);
  assert.equal(created.status, 'uploaded');
  assert.equal(created.statusLabel, 'Uploaded');
  assert.equal(created.template, 'cookbook');
  assert.equal(created.category, 'cooking');
  assert.equal(created.isPublic, true);
  assert.equal(created.ownerId, 'alice');
  assert.equal(created.s3Key, undefined);
  assert.equal(created.notes, undefined);
  assert.equal(created.languageDisplay, 'English (US)');
  assert.equal(created.duration, '00:02');
  assert.equal(created.durationSeconds, 2);
  assert.equal(created.videoResolution, '320×240 MP4');
  assert.match(created.videoFileName, /^cookbook-.*\.mp4$/);
  assert.match(created.coverImage, /\/api\/assets\/placeholders\/cookbook\.jpg$/);
  assert.equal(created.videoUrl, undefined);

  const completed = await pollGuide(
    aliceCookbookId,
    'alice',
    (guide) => guide.status === 'completed'
  );
  assert.equal(completed.statusLabel, 'Completed');
  assert.equal(completed.summary, 'Test notes');
  assert.ok(completed.cookbook);
  assert.equal(completed.cookbook.ingredients.length, 4);
  assert.equal(completed.cookbook.steps.length, 3);
  assert.equal(completed.cookbook.chefNotes.length, 2);
  assert.equal(completed.extractedFrames.length, 4);
  assert.match(
    completed.coverImage,
    new RegExp(`^${baseUrl}/api/assets/${aliceCookbookId}/frames/frame-1\\.jpg$`)
  );
  assert.equal(
    completed.videoUrl,
    `${baseUrl}/api/assets/${aliceCookbookId}/video`
  );
  assert.equal(
    completed.cookbook.ingredients[0].frameUrl,
    completed.extractedFrames[0].dataUrl
  );
  assert.equal(
    completed.cookbook.ingredients[0].seekSeconds,
    completed.extractedFrames[0].seconds
  );

  const frameRes = await fetch(
    completed.extractedFrames[0].dataUrl as string
  );
  assert.equal(frameRes.status, 200);
  assert.equal(frameRes.headers.get('content-type'), 'image/jpeg');
  const frameBytes = new Uint8Array(await frameRes.arrayBuffer());
  assert.ok(frameBytes.byteLength > 1000);

  const videoRes = await fetch(completed.videoUrl as string);
  assert.equal(videoRes.status, 200);
  assert.equal(videoRes.headers.get('content-type'), 'video/mp4');
  assert.equal(
    Number(videoRes.headers.get('content-length')),
    sampleVideoSize
  );
  assert.equal(
    videoRes.headers.get('accept-ranges'),
    'bytes'
  );
  const videoBytes = new Uint8Array(await videoRes.arrayBuffer());
  assert.equal(videoBytes.byteLength, sampleVideoSize);

  const rangeRes = await fetch(completed.videoUrl as string, {
    headers: { Range: 'bytes=0-99' },
  });
  assert.equal(rangeRes.status, 206);
  assert.equal(
    rangeRes.headers.get('content-range'),
    `bytes 0-99/${sampleVideoSize}`
  );
  assert.equal(Number(rangeRes.headers.get('content-length')), 100);
  assert.equal((await rangeRes.arrayBuffer()).byteLength, 100);

  const invalidRangeRes = await fetch(completed.videoUrl as string, {
    headers: { Range: 'bytes=999999-' },
  });
  assert.equal(invalidRangeRes.status, 416);
});

test('leetcode guide and explore / my-guides filters', async () => {
  const { upload, created } = await createGuide(
    'bob',
    'leetcode',
    'Sliding Window Maximum'
  );
  bobLeetcodeId = created.id;
  bobLeetcodeS3Key = upload.s3Key;

  assert.equal(created.template, 'leetcode');
  assert.equal(created.category, 'programming');
  assert.equal(created.exploreCardTone, 'butter');

  const completed = await pollGuide(
    bobLeetcodeId,
    'bob',
    (guide) => guide.status === 'completed'
  );
  assert.ok(completed.leetcode);
  assert.equal(completed.leetcode.steps.length, 2);
  assert.match(completed.leetcode.codeFileName, /^solution\.py$/);
  assert.equal(completed.extractedFrames.length, 4);

  const exploreAll = await jsonRequest('/api/guides/explore');
  assert.equal(exploreAll.res.status, 200);
  const allIds = (exploreAll.body.items as Array<{ id: string }>).map(
    (item) => item.id
  );
  assert.ok(allIds.includes(aliceCookbookId));
  assert.ok(allIds.includes(bobLeetcodeId));

  const exploreCooking = await jsonRequest(
    '/api/guides/explore?category=cooking'
  );
  const cookingIds = (
    exploreCooking.body.items as Array<{ id: string }>
  ).map((item) => item.id);
  assert.ok(cookingIds.includes(aliceCookbookId));
  assert.ok(!cookingIds.includes(bobLeetcodeId));

  const exploreProgramming = await jsonRequest(
    '/api/guides/explore?category=programming'
  );
  const programmingIds = (
    exploreProgramming.body.items as Array<{ id: string }>
  ).map((item) => item.id);
  assert.ok(programmingIds.includes(bobLeetcodeId));
  assert.ok(!programmingIds.includes(aliceCookbookId));

  const badCategory = await jsonRequest(
    '/api/guides/explore?category=unknown'
  );
  assert.equal(badCategory.res.status, 400);

  const noAuthLibrary = await jsonRequest('/api/guides');
  assert.equal(noAuthLibrary.res.status, 401);

  const aliceLibrary = await jsonRequest('/api/guides', {
    headers: authHeaders('alice'),
  });
  assert.equal(aliceLibrary.res.status, 200);
  const aliceIds = (aliceLibrary.body.items as Array<{ id: string }>).map(
    (item) => item.id
  );
  assert.ok(aliceIds.includes(aliceCookbookId));
  assert.ok(!aliceIds.includes(bobLeetcodeId));

  const bobLibrary = await jsonRequest('/api/guides?status=completed', {
    headers: authHeaders('bob'),
  });
  const bobIds = (bobLibrary.body.items as Array<{ id: string }>).map(
    (item) => item.id
  );
  assert.ok(bobIds.includes(bobLeetcodeId));
  assert.ok(!bobIds.includes(aliceCookbookId));

  const bobProcessing = await jsonRequest('/api/guides?status=processing', {
    headers: authHeaders('bob'),
  });
  assert.equal(
    (bobProcessing.body.items as Array<{ id: string }>).some(
      (item) => item.id === bobLeetcodeId
    ),
    false
  );

  const bobFailed = await jsonRequest('/api/guides?status=failed', {
    headers: authHeaders('bob'),
  });
  assert.equal((bobFailed.body.items as unknown[]).length, 0);
});

test('tutorial guide: placeholder, pipeline, content, and general category filter', async () => {
  const { upload, created } = await createGuide(
    'carol',
    'tutorial',
    'A Beginner’s Guide to Watercolor Sketching'
  );
  carolTutorialId = created.id;

  assert.equal(created.id, upload.guideId);
  assert.equal(created.template, 'tutorial');
  assert.equal(created.category, 'general');
  assert.equal(created.exploreAspect, '4/3');
  assert.equal(created.exploreCardTone, 'pink');
  assert.equal(created.myGuidesTone, 'cream-low');
  assert.match(
    created.coverImage,
    /\/api\/assets\/placeholders\/tutorial\.jpg$/
  );

  const placeholderRes = await fetch(
    `${baseUrl}/api/assets/placeholders/tutorial.jpg`
  );
  assert.equal(placeholderRes.status, 200);
  assert.equal(placeholderRes.headers.get('content-type'), 'image/jpeg');
  assert.ok((await placeholderRes.arrayBuffer()).byteLength > 500);

  const completed = await pollGuide(
    carolTutorialId,
    'carol',
    (guide) => guide.status === 'completed'
  );
  assert.equal(completed.summary, 'Test notes');
  assert.ok(completed.tutorial);
  assert.equal(completed.tutorial.steps.length, 3);
  assert.equal(completed.tutorial.keyTakeaways.length, 3);
  assert.equal(completed.tutorial.notes.length, 2);
  assert.equal(completed.extractedFrames.length, 4);
  assert.equal(completed.cookbook, undefined);
  assert.equal(completed.leetcode, undefined);
  assert.equal(
    completed.tutorial.steps[0].frameUrl,
    completed.extractedFrames[0].dataUrl
  );
  assert.equal(
    completed.tutorial.steps[0].seekSeconds,
    completed.extractedFrames[0].seconds
  );
  assert.match(completed.tutorial.steps[0].seekTime, /^\d{2}:\d{2}$/);

  const exploreGeneral = await jsonRequest(
    '/api/guides/explore?category=general'
  );
  assert.equal(exploreGeneral.res.status, 200);
  const generalIds = (
    exploreGeneral.body.items as Array<{ id: string }>
  ).map((item) => item.id);
  assert.ok(generalIds.includes(carolTutorialId));
  assert.ok(!generalIds.includes(aliceCookbookId));
  assert.ok(!generalIds.includes(bobLeetcodeId));

  const exploreCooking = await jsonRequest(
    '/api/guides/explore?category=cooking'
  );
  assert.equal(
    (exploreCooking.body.items as Array<{ id: string }>).some(
      (item) => item.id === carolTutorialId
    ),
    false
  );

  const exploreProgramming = await jsonRequest(
    '/api/guides/explore?category=programming'
  );
  assert.equal(
    (exploreProgramming.body.items as Array<{ id: string }>).some(
      (item) => item.id === carolTutorialId
    ),
    false
  );

  const carolLibrary = await jsonRequest('/api/guides', {
    headers: authHeaders('carol'),
  });
  assert.equal(carolLibrary.res.status, 200);
  assert.ok(
    (carolLibrary.body.items as Array<{ id: string }>).some(
      (item) => item.id === carolTutorialId
    )
  );
});

test('create validation, ownership, and duplicate protection', async () => {
  const okUpload = await presignAndUpload('bob', 'check.mp4');

  const spoofed = await jsonRequest('/api/guides', {
    method: 'POST',
    headers: authHeaders('alice', true),
    body: JSON.stringify({
      guideId: okUpload.guideId,
      s3Key: okUpload.s3Key,
      title: 'Spoofed',
      template: 'cookbook',
      language: 'en-US',
    }),
  });
  assert.equal(spoofed.res.status, 403);

  const missingFile = await jsonRequest('/api/guides', {
    method: 'POST',
    headers: authHeaders('bob', true),
    body: JSON.stringify({
      guideId: 'missing_guide_1',
      s3Key: 'uploads/bob/missing_guide_1/nope.mp4',
      title: 'Missing',
      template: 'cookbook',
      language: 'en-US',
    }),
  });
  assert.equal(missingFile.res.status, 400);
  assert.equal(missingFile.body.error.code, 'UPLOAD_NOT_FOUND');

  // Validly created guide with that upload, then duplicate create attempt.
  const createBody = {
    guideId: okUpload.guideId,
    s3Key: okUpload.s3Key,
    title: 'Duplicate Check',
    template: 'cookbook',
    language: 'en-US',
    isPublic: false,
  };
  const created = await jsonRequest('/api/guides', {
    method: 'POST',
    headers: authHeaders('bob', true),
    body: JSON.stringify(createBody),
  });
  assert.equal(created.res.status, 202);
  assert.equal(created.body.isPublic, false);

  const duplicate = await jsonRequest('/api/guides', {
    method: 'POST',
    headers: authHeaders('bob', true),
    body: JSON.stringify(createBody),
  });
  assert.equal(duplicate.res.status, 409);
  assert.equal(duplicate.body.error.code, 'GUIDE_EXISTS');

  const completed = await pollGuide(
    created.body.id as string,
    'bob',
    (guide) => guide.status === 'completed'
  );
  assert.ok(completed.cookbook);

  // Private guide is hidden from explore.
  const explore = await jsonRequest('/api/guides/explore');
  assert.equal(
    (explore.body.items as Array<{ id: string }>).some(
      (item) => item.id === created.body.id
    ),
    false
  );
});

test('visibility toggle and private access control', async () => {
  const patchNoAuth = await jsonRequest(
    `/api/guides/${aliceCookbookId}/visibility`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ isPublic: false }),
    }
  );
  assert.equal(patchNoAuth.res.status, 401);

  const patchOther = await jsonRequest(
    `/api/guides/${aliceCookbookId}/visibility`,
    {
      method: 'PATCH',
      headers: authHeaders('bob', true),
      body: JSON.stringify({ isPublic: false }),
    }
  );
  assert.equal(patchOther.res.status, 403);

  const patchOwner = await jsonRequest(
    `/api/guides/${aliceCookbookId}/visibility`,
    {
      method: 'PATCH',
      headers: authHeaders('alice', true),
      body: JSON.stringify({ isPublic: false }),
    }
  );
  assert.equal(patchOwner.res.status, 200);
  assert.deepEqual(patchOwner.body, {
    id: aliceCookbookId,
    isPublic: false,
  });

  const privateNoAuth = await jsonRequest(`/api/guides/${aliceCookbookId}`);
  assert.equal(privateNoAuth.res.status, 401);

  const privateOther = await jsonRequest(`/api/guides/${aliceCookbookId}`, {
    headers: authHeaders('bob'),
  });
  assert.equal(privateOther.res.status, 403);

  const privateOwner = await jsonRequest(`/api/guides/${aliceCookbookId}`, {
    headers: authHeaders('alice'),
  });
  assert.equal(privateOwner.res.status, 200);

  const explore = await jsonRequest('/api/guides/explore');
  assert.equal(
    (explore.body.items as Array<{ id: string }>).some(
      (item) => item.id === aliceCookbookId
    ),
    false
  );

  const restore = await jsonRequest(
    `/api/guides/${aliceCookbookId}/visibility`,
    {
      method: 'PATCH',
      headers: authHeaders('alice', true),
      body: JSON.stringify({ isPublic: true }),
    }
  );
  assert.equal(restore.res.status, 200);
  assert.equal(restore.body.isPublic, true);

  const missing = await jsonRequest('/api/guides/does-not-exist');
  assert.equal(missing.res.status, 404);
});

test('retry failed pipeline and delete guide + assets', async () => {
  const retryCompleted = await jsonRequest(
    `/api/guides/${bobLeetcodeId}/retry`,
    {
      method: 'POST',
      headers: authHeaders('bob'),
    }
  );
  assert.equal(retryCompleted.res.status, 409);
  assert.equal(retryCompleted.body.error.code, 'GUIDE_NOT_FAILED');

  // Simulate a failed job directly in the store, then retry through the API.
  await ctx.store.update(bobLeetcodeId, {
    status: 'failed',
    statusLabel: 'Failed',
    errorMessage: 'Simulated pipeline failure',
  });

  const failedView = await jsonRequest(`/api/guides/${bobLeetcodeId}`, {
    headers: authHeaders('bob'),
  });
  assert.equal(failedView.res.status, 200);
  assert.equal(failedView.body.status, 'failed');
  assert.equal(failedView.body.errorMessage, 'Simulated pipeline failure');

  const failedLibrary = await jsonRequest('/api/guides?status=failed', {
    headers: authHeaders('bob'),
  });
  assert.ok(
    (failedLibrary.body.items as Array<{ id: string }>).some(
      (item) => item.id === bobLeetcodeId
    )
  );

  const retryOther = await jsonRequest(
    `/api/guides/${bobLeetcodeId}/retry`,
    {
      method: 'POST',
      headers: authHeaders('alice'),
    }
  );
  assert.equal(retryOther.res.status, 403);

  const retryOwner = await jsonRequest(
    `/api/guides/${bobLeetcodeId}/retry`,
    {
      method: 'POST',
      headers: authHeaders('bob'),
    }
  );
  assert.equal(retryOwner.res.status, 200);
  assert.deepEqual(retryOwner.body, {
    id: bobLeetcodeId,
    status: 'transcribing',
    statusLabel: 'Transcribing',
  });

  const completedAgain = await pollGuide(
    bobLeetcodeId,
    'bob',
    (guide) => guide.status === 'completed'
  );
  assert.equal(completedAgain.errorMessage, undefined);

  const deleteOther = await jsonRequest(`/api/guides/${bobLeetcodeId}`, {
    method: 'DELETE',
    headers: authHeaders('alice'),
  });
  assert.equal(deleteOther.res.status, 403);

  const deleteOwner = await jsonRequest(`/api/guides/${bobLeetcodeId}`, {
    method: 'DELETE',
    headers: authHeaders('bob'),
  });
  assert.equal(deleteOwner.res.status, 204);

  const gone = await jsonRequest(`/api/guides/${bobLeetcodeId}`, {
    headers: authHeaders('bob'),
  });
  assert.equal(gone.res.status, 404);

  const frameGone = await fetch(
    `${baseUrl}/api/assets/${bobLeetcodeId}/frames/frame-1.jpg`
  );
  assert.equal(frameGone.status, 404);

  const videoGone = await fetch(
    `${baseUrl}/api/assets/${bobLeetcodeId}/video`
  );
  assert.equal(videoGone.status, 404);

  assert.equal(await ctx.storage.rawFileExists(bobLeetcodeS3Key), false);

  const explore = await jsonRequest('/api/guides/explore');
  assert.equal(
    (explore.body.items as Array<{ id: string }>).some(
      (item) => item.id === bobLeetcodeId
    ),
    false
  );
});

test('CORS preflight and unknown route errors', async () => {
  const preflight = await fetch(`${baseUrl}/api/guides`, {
    method: 'OPTIONS',
    headers: {
      Origin: 'http://localhost:3000',
      'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers': 'authorization,content-type',
    },
  });
  assert.equal(preflight.status, 204);
  assert.equal(
    preflight.headers.get('access-control-allow-origin'),
    'http://localhost:3000'
  );
  assert.match(
    preflight.headers.get('access-control-allow-methods') ?? '',
    /POST/
  );

  const unknown = await jsonRequest('/api/nope');
  assert.equal(unknown.res.status, 404);
  assert.equal(unknown.body.error.code, 'NOT_FOUND');
});
