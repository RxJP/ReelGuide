import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createAwsApiApp } from '../src/aws/api-app.js';
import {
  buildGroundedContent,
  type GuideGenerator,
  type Planner,
} from '../src/aws/bedrock.js';
import type { Transcriber } from '../src/aws/transcribe.js';
import { buildFixtureTranscript } from '../src/aws/transcribe.js';
import { createExtractFramesHandler } from '../src/aws/lambda/extract-frames.js';
import { createFailHandler } from '../src/aws/lambda/fail.js';
import { createFinalizeHandler } from '../src/aws/lambda/finalize.js';
import { createGenerateGuideHandler } from '../src/aws/lambda/generate.js';
import { createPlanMomentsHandler } from '../src/aws/lambda/plan-moments.js';
import { createTranscribeHandler } from '../src/aws/lambda/transcribe.js';
import { placeholderFileFor } from '../src/aws/stage-common.js';
import { buildGeneratedContent } from '../src/pipeline/content.js';
import { fallbackPlan } from '../src/pipeline/plan.js';
import type { PipelineRunner } from '../src/store/types.js';
import { JsonGuideStore } from '../src/store/json-store.js';
import type { GuideStorage, PresignInput, PresignResult } from '../src/storage/types.js';
import { LocalStorage } from '../src/storage/local-storage.js';
import {
  LANGUAGE_LABELS,
  STATUS_LABELS,
  type StoredGuideRecord,
} from '../src/types.js';

class TestStorage implements GuideStorage {
  readonly kind = 'local' as const;

  constructor(
    private readonly local: LocalStorage,
    private readonly placeholdersDir: string
  ) {}

  buildS3Key(userId: string, guideId: string, fileName: string): string {
    return this.local.buildS3Key(userId, guideId, fileName);
  }
  createPresignedUpload(input: PresignInput): Promise<PresignResult> {
    return this.local.createPresignedUpload(input);
  }
  rawFileExists(s3Key: string): Promise<boolean> {
    return this.local.rawFileExists(s3Key);
  }
  rawFileSize(s3Key: string): Promise<number | undefined> {
    return this.local.rawFileSize(s3Key);
  }
  probeRawVideo(s3Key: string) {
    return this.local.probeRawVideo(s3Key);
  }
  deleteRaw(s3Key: string): Promise<void> {
    return this.local.deleteRaw(s3Key);
  }
  deleteAssets(guideId: string): Promise<void> {
    return this.local.deleteAssets(guideId);
  }
  frameUrl(baseUrl: string, guideId: string, fileName: string): string {
    return this.local.frameUrl(baseUrl, guideId, fileName);
  }
  videoUrl(baseUrl: string, guideId: string): string {
    return this.local.videoUrl(baseUrl, guideId);
  }
  placeholderUrl(baseUrl: string, file: string): string {
    return this.local.placeholderUrl(baseUrl, file);
  }
  async getRawBytes(s3Key: string): Promise<Uint8Array> {
    return new Uint8Array(readFileSync(this.local.rawFilePath(s3Key)));
  }
  async putFrame(guideId: string, fileName: string, bytes: Uint8Array): Promise<void> {
    const output = this.local.framePath(guideId, fileName);
    mkdirSync(path.dirname(output), { recursive: true });
    writeFileSync(output, bytes);
  }
  async putVideoFromRaw(s3Key: string, guideId: string): Promise<void> {
    const output = path.join(this.local.assetsRoot, guideId, 'video.mp4');
    mkdirSync(path.dirname(output), { recursive: true });
    copyFileSync(this.local.rawFilePath(s3Key), output);
  }
  async getFrameBytes(guideId: string, fileName: string): Promise<Uint8Array> {
    return new Uint8Array(readFileSync(this.local.framePath(guideId, fileName)));
  }
  async getPlaceholderBytes(file: string): Promise<Uint8Array> {
    return new Uint8Array(readFileSync(path.join(this.placeholdersDir, file)));
  }
}

function makeGuide(id: string, s3Key: string): StoredGuideRecord {
  const now = new Date().toISOString();
  return {
    id,
    title: 'Test Ramen',
    summary: 'Summary',
    template: 'cookbook',
    category: 'cooking',
    status: 'uploaded',
    statusLabel: STATUS_LABELS.uploaded,
    isPublic: true,
    duration: '00:02',
    durationSeconds: 2,
    createdAtLabel: 'Dec 18, 2026',
    uploadedAgoLabel: 'Just now',
    coverImage: 'https://api.test/api/assets/placeholders/cookbook.jpg',
    exploreAspect: '3/4',
    exploreCardTone: 'default',
    myGuidesTone: 'default',
    language: 'en-US',
    languageDisplay: LANGUAGE_LABELS['en-US'],
    videoFileName: 'demo.mp4',
    videoFileSizeLabel: '10 KB',
    videoResolution: '320×240 MP4',
    ownerId: 'alice',
    createdAt: now,
    s3Key,
  };
}

test('stage handlers run the two-phase flow end to end with fake AWS adapters', async () => {
  const workDir = mkdtempSync(path.join(tmpdir(), 'reelguide-handlers-'));
  try {
    const videoPath = path.join(workDir, 'demo.mp4');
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
        videoPath,
      ],
      { timeout: 30_000 }
    );

    const dataDir = path.join(workDir, 'data');
    const placeholdersDir = path.resolve('assets/placeholders');
    const local = new LocalStorage({
      dataDir,
      secret: 'secret',
      uploadUrlTtlMs: 60000,
      maxUploadBytes: 1024 * 1024,
    });
    const storage = new TestStorage(local, placeholdersDir);
    const store = new JsonGuideStore(path.join(dataDir, 'guides.json'));
    const guideId = 'guide_flow';
    const s3Key = local.buildS3Key('alice', guideId, 'demo.mp4');
    const rawPath = local.rawFilePath(s3Key);
    mkdirSync(path.dirname(rawPath), { recursive: true });
    copyFileSync(videoPath, rawPath);
    await store.create(makeGuide(guideId, s3Key));

    const transcriber: Transcriber = {
      async transcribe(input) {
        return buildFixtureTranscript(input);
      },
    };
    const transcribe = createTranscribeHandler(() => ({ store, transcriber }));
    const transcribeOut = await transcribe({
      guideId,
      baseUrl: 'https://api.test',
    });
    assert.equal(transcribeOut.transcript.source, 'fixture');
    assert.equal((await store.get(guideId))?.status, 'transcribing');

    let plannerInputDuration = 0;
    const planner: Planner = {
      async plan(input) {
        plannerInputDuration = input.durationSeconds;
        return fallbackPlan(input.durationSeconds, input.template, 4);
      },
    };
    const planMoments = createPlanMomentsHandler(() => ({
      store,
      planner,
      maxMoments: 8,
    }));
    const planOut = await planMoments(transcribeOut);
    assert.equal(plannerInputDuration, 2);
    assert.equal(planOut.plan.moments.length, 4);
    assert.equal((await store.get(guideId))?.status, 'planning');
    assert.ok((await store.get(guideId))?.plan);

    const extractFrames = createExtractFramesHandler(() => ({
      store,
      storage,
      maxFrames: 10,
      placeholderDir: placeholdersDir,
    }));
    const extractOut = await extractFrames(planOut);
    assert.equal(extractOut.frames.length, 4);
    assert.match(extractOut.coverUrl, /\/cover\.jpg$/);
    assert.match(extractOut.videoUrl, /\/video(\.mp4)?$/);
    assert.ok(extractOut.frames.every((frame) => frame.momentId));
    assert.ok(extractOut.frames.every((frame) => frame.dataUrl.includes('/frames/')));
    const frameBytes = await storage.getFrameBytes(guideId, 'frame-1.jpg');
    assert.ok(frameBytes.byteLength > 500);
    assert.equal(existsSync(path.join(dataDir, 'assets', guideId, 'video.mp4')), true);
    assert.equal((await store.get(guideId))?.status, 'extracting_frames');

    let generatorSawImages = false;
    const generator: GuideGenerator = {
      async generate(input) {
        generatorSawImages = input.frames.every(
          (frame) => (frame.jpegBytes?.byteLength ?? 0) > 500
        );
        const content = buildGroundedContent(
          {
            summary: 'Grounded model summary',
            cookbook: {
              headlinePrefix: 'Test',
              headlineItalic: 'Ramen',
              ingredients: [
                {
                  quantity: '2',
                  unit: 'cups',
                  name: 'Broth',
                  note: 'Simmer',
                  momentId: input.plan.moments[1]?.id ?? 'm2',
                },
                {
                  quantity: '1',
                  unit: '',
                  name: 'Egg',
                  note: '',
                  momentId: 'm1',
                },
              ],
              steps: [
                {
                  sectionTag: 'Simmer',
                  title: 'Cook broth',
                  description: 'Keep it gentle.',
                  momentId: input.plan.moments[1]?.id ?? 'm2',
                },
              ],
            },
          },
          {
            title: input.title,
            template: input.template,
            notes: input.notes,
            durationSeconds: input.durationSeconds,
            videoFileName: input.videoFileName,
            videoResolution: input.videoResolution,
            languageDisplay: input.languageDisplay,
            plan: input.plan,
            frames: input.frames,
            placeholderUrl: input.placeholderUrl,
          }
        );
        if (!content) throw new Error('no content');
        return { content, usedFallback: false, modelId: 'fake-model' };
      },
    };
    const generate = createGenerateGuideHandler(() => ({
      store,
      storage,
      generator,
      maxFrames: 8,
    }));
    const generateOut = await generate(extractOut);
    assert.equal(generatorSawImages, true);
    assert.equal((await store.get(guideId))?.status, 'generating');
    assert.equal(
      (await store.get(guideId))?.cookbook?.ingredients[0]?.seekSeconds,
      extractOut.frames[1]?.seconds
    );

    const finalize = createFinalizeHandler(() => ({ store }));
    const finalized = await finalize(generateOut);
    assert.equal(finalized.status, 'completed');
    const completed = await store.get(guideId);
    assert.equal(completed?.status, 'completed');
    assert.equal(completed?.summary, 'Grounded model summary');
    assert.ok(completed?.cookbook);

    await store.update(guideId, { status: 'transcribing' });
    const fail = createFailHandler(() => ({ store }));
    const failed = await fail({
      guideId,
      error: {
        Error: 'Error',
        Cause: JSON.stringify({ errorMessage: 'Bedrock stage exploded' }),
      },
    });
    assert.equal(failed.status, 'failed');
    const failedGuide = await store.get(guideId);
    assert.equal(failedGuide?.status, 'failed');
    assert.equal(failedGuide?.errorMessage, 'Bedrock stage exploded');
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});

test('stage handlers persist tutorial content and resolve tutorial placeholder', async () => {
  const workDir = mkdtempSync(path.join(tmpdir(), 'reelguide-tutorial-handlers-'));
  try {
    const videoPath = path.join(workDir, 'tutorial.mp4');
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
        videoPath,
      ],
      { timeout: 30_000 }
    );

    const dataDir = path.join(workDir, 'data');
    const placeholdersDir = path.resolve('assets/placeholders');
    const local = new LocalStorage({
      dataDir,
      secret: 'secret',
      uploadUrlTtlMs: 60000,
      maxUploadBytes: 1024 * 1024,
    });
    const storage = new TestStorage(local, placeholdersDir);
    const store = new JsonGuideStore(path.join(dataDir, 'guides.json'));
    const guideId = 'guide_tutorial';
    const s3Key = local.buildS3Key('alice', guideId, 'tutorial.mp4');
    const rawPath = local.rawFilePath(s3Key);
    mkdirSync(path.dirname(rawPath), { recursive: true });
    copyFileSync(videoPath, rawPath);
    const base = makeGuide(guideId, s3Key);
    await store.create({
      ...base,
      title: 'Watercolor Basics',
      template: 'tutorial',
      category: 'general',
      coverImage: 'https://api.test/api/assets/placeholders/tutorial.jpg',
      exploreAspect: '4/3',
      exploreCardTone: 'pink',
      myGuidesTone: 'cream-low',
    });

    assert.equal(placeholderFileFor('tutorial'), 'tutorial.jpg');
    assert.ok(
      (await storage.getPlaceholderBytes('tutorial.jpg')).byteLength > 500
    );

    const plan = fallbackPlan(2, 'tutorial', 3);
    const extractFrames = createExtractFramesHandler(() => ({
      store,
      storage,
      maxFrames: 10,
      placeholderDir: placeholdersDir,
    }));
    const extractOut = await extractFrames({
      guideId,
      baseUrl: 'https://api.test',
      plan,
    });
    assert.equal(extractOut.frames.length, 3);
    assert.match(extractOut.coverUrl, /\/cover\.jpg$/);

    const transcript = buildFixtureTranscript({
      guideId,
      s3Key,
      videoFileName: 'tutorial.mp4',
      languageCode: 'en-US',
      template: 'tutorial',
      durationSeconds: 2,
      title: 'Watercolor Basics',
    });
    let generatorSawTutorialPlan = false;
    const generator: GuideGenerator = {
      async generate(input) {
        generatorSawTutorialPlan =
          input.template === 'tutorial' &&
          input.plan.moments[0]?.label === 'Overview & setup';
        const content = buildGroundedContent(
          {
            summary: 'Tutorial model summary',
            tutorial: {
              headlinePrefix: 'Watercolor',
              headlineItalic: 'Basics',
              contentSummary: 'Calm overview.',
              estimatedTime: '10 mins',
              level: 'Beginner',
              keyTakeaways: ['Prepare paper', 'Practice washes'],
              steps: [
                {
                  sectionTag: 'Setup',
                  title: 'Gather supplies',
                  description: 'Lay out brushes.',
                  momentId: input.plan.moments[1]?.id ?? 'm2',
                  chapter: '01 · Setup',
                },
              ],
              tipQuote: 'Go slow.',
              notes: [
                { label: 'Paper tip', tone: 'pink', text: 'Use cold press.' },
              ],
            },
          },
          {
            title: input.title,
            template: input.template,
            notes: input.notes,
            durationSeconds: input.durationSeconds,
            videoFileName: input.videoFileName,
            videoResolution: input.videoResolution,
            languageDisplay: input.languageDisplay,
            plan: input.plan,
            frames: input.frames,
            placeholderUrl: input.placeholderUrl,
          }
        );
        if (!content) throw new Error('no tutorial content');
        return { content, usedFallback: false, modelId: 'fake-model' };
      },
    };
    const generate = createGenerateGuideHandler(() => ({
      store,
      storage,
      generator,
      maxFrames: 8,
    }));
    const generateOut = await generate({
      guideId,
      baseUrl: 'https://api.test',
      transcript,
      plan: extractOut.plan,
      frames: extractOut.frames,
    });
    assert.equal(generatorSawTutorialPlan, true);
    assert.equal(generateOut.usedFallback, false);
    assert.equal((await store.get(guideId))?.status, 'generating');
    assert.equal(
      (await store.get(guideId))?.tutorial?.steps[0]?.seekSeconds,
      extractOut.frames[1]?.seconds
    );

    const finalize = createFinalizeHandler(() => ({ store }));
    const finalized = await finalize(generateOut);
    assert.equal(finalized.status, 'completed');
    const completed = await store.get(guideId);
    assert.equal(completed?.status, 'completed');
    assert.equal(completed?.summary, 'Tutorial model summary');
    assert.ok(completed?.tutorial);
    assert.equal(completed?.tutorial?.keyTakeaways.length, 2);
    assert.equal(
      completed?.tutorial?.steps[0]?.frameUrl,
      extractOut.frames[1]?.dataUrl
    );
    assert.equal(completed?.cookbook, undefined);
    assert.equal(completed?.leetcode, undefined);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});

test('createAwsApiApp enforces Cognito bearer verification and presigns uploads', async () => {
  const workDir = mkdtempSync(path.join(tmpdir(), 'reelguide-api-app-'));
  try {
    const store = new JsonGuideStore(path.join(workDir, 'guides.json'));
    let presignInput: PresignInput | undefined;
    const storage: GuideStorage = {
      kind: 's3',
      buildS3Key(userId, guideId, fileName) {
        return `uploads/${userId}/${guideId}/${fileName}`;
      },
      async createPresignedUpload(input) {
        presignInput = input;
        return {
          uploadUrl: `https://s3.example/${input.guideId}`,
          s3Key: `uploads/${input.userId}/${input.guideId}/${input.fileName}`,
          guideId: input.guideId,
        };
      },
      async rawFileExists() {
        return true;
      },
      async rawFileSize() {
        return 1024;
      },
      async probeRawVideo() {
        return null;
      },
      async deleteRaw() {},
      async deleteAssets() {},
      frameUrl(_baseUrl, guideId, fileName) {
        return `https://cdn.example/${guideId}/frames/${fileName}`;
      },
      videoUrl(_baseUrl, guideId) {
        return `https://cdn.example/${guideId}/video.mp4`;
      },
      placeholderUrl(_baseUrl, file) {
        return `https://cdn.example/placeholders/${file}`;
      },
    };
    const started: string[] = [];
    const pipeline: PipelineRunner = {
      async start(guideId) {
        started.push(guideId);
      },
    };
    const verified = new Map<string, string>([
      ['Bearer valid-token', 'cognito_user_1'],
    ]);
    const { app } = createAwsApiApp(
      {},
      {
        configOverrides: {
          authMode: 'cognito',
          cognitoUserPoolId: 'us-east-1_TEST',
          cognitoClientId: 'client123',
          guidesTable: 'guides-table',
          rawBucket: 'raw-bucket',
          assetsBucket: 'assets-bucket',
          assetsBaseUrl: 'https://cdn.example',
        },
        store,
        storage,
        pipeline,
        verifyBearerToken: async (authorization) =>
          authorization ? verified.get(authorization) : undefined,
      }
    );

    const unauthorized = await app.request('/api/guides');
    assert.equal(unauthorized.status, 401);

    const authorized = await app.request('/api/guides', {
      headers: { Authorization: 'Bearer valid-token' },
    });
    assert.equal(authorized.status, 200);
    assert.deepEqual(await authorized.json(), { items: [] });

    const presign = await app.request('/api/uploads/presign', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer valid-token',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        fileName: 'ramen.mp4',
        contentType: 'video/mp4',
        fileSizeBytes: 2048,
      }),
    });
    assert.equal(presign.status, 200);
    assert.equal(presignInput?.userId, 'cognito_user_1');
    const presignBody = (await presign.json()) as { uploadUrl: string };
    assert.match(presignBody.uploadUrl, /^https:\/\/s3\.example\//);

    const health = await app.request('/api/health');
    assert.equal(health.status, 200);
    assert.equal(started.length, 0);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});
