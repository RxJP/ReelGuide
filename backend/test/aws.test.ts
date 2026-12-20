import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import type { S3Client } from '@aws-sdk/client-s3';
import type { SFNClient } from '@aws-sdk/client-sfn';
import type { TranscribeClient } from '@aws-sdk/client-transcribe';
import type { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { loadAwsConfig } from '../src/aws/config.js';
import { extractBearerToken } from '../src/aws/cognito-verifier.js';
import {
  buildGroundedContent,
  BedrockGuideGenerator,
  BedrockPlanner,
  createBedrockInvoker,
  type BedrockInvoker,
  type VisionFrame,
} from '../src/aws/bedrock.js';
import {
  buildUpdatePlan,
  DynamoGuideStore,
  fromDynamoItem,
  toDynamoItem,
} from '../src/aws/dynamo-guide-store.js';
import { buildExecutionName, StepFunctionsPipeline } from '../src/aws/pipeline.js';
import { S3Storage } from '../src/aws/s3-storage.js';
import {
  AwsTranscriber,
  buildFixtureTranscript,
  createTranscriber,
  mediaFormatFor,
  parseTranscribeTranscript,
  type TranscribeInput,
} from '../src/aws/transcribe.js';
import { fallbackPlan } from '../src/pipeline/plan.js';
import { presentGuideForApi } from '../src/guide-presenter.js';
import { formatSecondsToMMSS } from '../src/utils.js';
import type { StoredGuideRecord } from '../src/types.js';

const baseTranscribeInput: TranscribeInput = {
  guideId: 'guide_1',
  s3Key: 'uploads/alice/guide_1/ramen.mp4',
  videoFileName: 'ramen.mp4',
  languageCode: 'en-US',
  template: 'cookbook',
  durationSeconds: 60,
  title: 'Homemade Ramen',
};

function commandName(command: unknown): string {
  return (command as { constructor: { name: string } }).constructor.name;
}

type Sender = { send: (command: unknown) => Promise<unknown> };

test('loadAwsConfig validates required env and defaults', () => {
  const config = loadAwsConfig({
    GUIDES_TABLE: 'table',
    RAW_BUCKET: 'raw',
    ASSETS_BUCKET: 'assets',
    ASSETS_BASE_URL: 'https://cdn.example/',
    COGNITO_USER_POOL_ID: 'us-east-1_POOL',
    COGNITO_CLIENT_ID: 'client',
  });
  assert.equal(config.region, 'us-east-1');
  assert.equal(config.authMode, 'cognito');
  assert.equal(config.transcribeProvider, 'fixture');
  assert.equal(config.assetsBaseUrl, 'https://cdn.example');
  assert.equal(config.bedrockPlanModelId, 'qwen.qwen3-coder-next');
  assert.equal(
    config.bedrockVisionModelId,
    'qwen.qwen3-vl-235b-a22b-instruct'
  );
  assert.equal(config.planMaxMoments, 8);

  assert.throws(
    () => loadAwsConfig({ GUIDES_TABLE: 'table' }),
    /Missing required AWS runtime setting/
  );
  assert.throws(
    () =>
      loadAwsConfig({
        GUIDES_TABLE: 'table',
        RAW_BUCKET: 'raw',
        ASSETS_BUCKET: 'assets',
        ASSETS_BASE_URL: 'https://cdn.example',
      }),
    /COGNITO_USER_POOL_ID/
  );

  const local = loadAwsConfig(
    {
      GUIDES_TABLE: 'table',
      RAW_BUCKET: 'raw',
      ASSETS_BUCKET: 'assets',
      ASSETS_BASE_URL: 'https://cdn.example',
      AUTH_MODE: 'local',
    },
    { transcribeProvider: 'aws' }
  );
  assert.equal(local.authMode, 'local');
  assert.equal(local.transcribeProvider, 'aws');
});

test('S3Storage presigns, reads, uploads, copies, and deletes objects', async () => {
  const calls: Array<{ name: string; input: Record<string, unknown> }> = [];
  const notFound = () => {
    const error = new Error('NotFound');
    error.name = 'NotFound';
    return error;
  };
  const senders: Record<string, (input: Record<string, unknown>) => unknown> = {
    HeadObjectCommand: (input) => {
      if (input.Key === 'missing') throw notFound();
      return { ContentLength: 1234 };
    },
    GetObjectCommand: () => ({
      Body: {
        transformToByteArray: async () => new Uint8Array([1, 2, 3]),
      },
    }),
    PutObjectCommand: () => ({}),
    CopyObjectCommand: () => ({}),
    DeleteObjectCommand: () => ({}),
    ListObjectsV2Command: () => ({
      Contents: [
        { Key: 'guide_1/frames/frame-1.jpg' },
        { Key: 'guide_1/video.mp4' },
      ],
      IsTruncated: false,
    }),
    DeleteObjectsCommand: () => ({}),
  };
  const fakeClient: Sender = {
    async send(command) {
      const name = commandName(command);
      const input = (command as { input: Record<string, unknown> }).input;
      calls.push({ name, input });
      const handler = senders[name];
      if (!handler) throw new Error(`Unexpected S3 command ${name}`);
      return handler(input);
    },
  };
  let signedInput: Record<string, unknown> | undefined;
  const lastSignedInput = () => signedInput;
  const storage = new S3Storage({
    region: 'us-east-1',
    rawBucket: 'raw-bucket',
    assetsBucket: 'assets-bucket',
    assetsBaseUrl: 'https://cdn.example/',
    uploadUrlTtlSeconds: 900,
    client: fakeClient as unknown as S3Client,
    signUrl: async (command) => {
      signedInput = command.input as unknown as Record<string, unknown>;
      return 'https://signed.example/put';
    },
  });

  const key = storage.buildS3Key('alice@example.com', 'guide_1', 'My Video!.mp4');
  assert.equal(key, 'uploads/alice@example.com/guide_1/My_Video_.mp4');

  const presign = await storage.createPresignedUpload({
    userId: 'alice',
    guideId: 'guide_1',
    fileName: 'Ramen!.mp4',
    contentType: 'video/mp4',
    fileSizeBytes: 10,
    baseUrl: 'https://api.example',
  });
  assert.equal(presign.uploadUrl, 'https://signed.example/put');
  assert.equal(lastSignedInput()?.Bucket, 'raw-bucket');
  assert.equal(lastSignedInput()?.Key, presign.s3Key);
  assert.equal(lastSignedInput()?.ContentType, 'video/mp4');

  assert.equal(await storage.rawFileExists('uploads/alice/guide_1/a.mp4'), true);
  assert.equal(await storage.rawFileExists('missing'), false);
  assert.equal(await storage.rawFileSize('uploads/alice/guide_1/a.mp4'), 1234);
  assert.equal(await storage.rawFileSize('missing'), undefined);

  assert.deepEqual(
    await storage.getRawBytes('uploads/alice/guide_1/a.mp4'),
    new Uint8Array([1, 2, 3])
  );

  await storage.putFrame('guide_1', 'frame-1.jpg', new Uint8Array([9, 8]));
  const put = calls.find(
    (call) =>
      call.name === 'PutObjectCommand' &&
      call.input.Key === 'guide_1/frames/frame-1.jpg'
  );
  assert.ok(put);
  assert.equal(put.input.Bucket, 'assets-bucket');
  assert.equal(put.input.ContentType, 'image/jpeg');

  await storage.putVideoFromRaw('uploads/alice/guide_1/My Video.mp4', 'guide_1');
  const copy = calls.find((call) => call.name === 'CopyObjectCommand');
  assert.ok(copy);
  assert.equal(copy.input.Key, 'guide_1/video.mp4');
  assert.equal(
    copy.input.CopySource,
    '/raw-bucket/uploads/alice/guide_1/My%20Video.mp4'
  );

  await storage.deleteAssets('guide_1');
  const deleteObjects = calls.find(
    (call) => call.name === 'DeleteObjectsCommand'
  );
  assert.ok(deleteObjects);
  const deletion = deleteObjects.input.Delete as {
    Objects: Array<{ Key: string }>;
  };
  assert.deepEqual(
    deletion.Objects.map((item) => item.Key),
    ['guide_1/frames/frame-1.jpg', 'guide_1/video.mp4']
  );

  await storage.deleteRaw('missing');
  assert.equal(
    storage.frameUrl('ignored', 'guide_1', 'frame-1.jpg'),
    'https://cdn.example/guide_1/frames/frame-1.jpg'
  );
  assert.equal(
    storage.videoUrl('ignored', 'guide_1'),
    'https://cdn.example/guide_1/video.mp4'
  );
  assert.equal(
    storage.placeholderUrl('ignored', 'cookbook.jpg'),
    'https://cdn.example/placeholders/cookbook.jpg'
  );
  assert.equal(
    storage.placeholderUrl('ignored', 'tutorial.jpg'),
    'https://cdn.example/placeholders/tutorial.jpg'
  );

  signedInput = undefined;
  assert.equal(
    await storage.resolveAssetUrl(
      'https://assets-bucket.s3.us-east-1.amazonaws.com/guide_1/frames/frame-1.jpg'
    ),
    'https://signed.example/put'
  );
  assert.equal(lastSignedInput()?.Bucket, 'assets-bucket');
  assert.equal(lastSignedInput()?.Key, 'guide_1/frames/frame-1.jpg');

  signedInput = undefined;
  assert.equal(
    await storage.resolveAssetUrl(
      'https://cdn.example.com/guide_1/frames/frame-1.jpg'
    ),
    'https://cdn.example.com/guide_1/frames/frame-1.jpg'
  );
  assert.equal(lastSignedInput(), undefined);
});

test('guide presenter rewrites stored asset URLs and deduplicates signing', async () => {
  const base = 'https://assets-bucket.s3.us-east-1.amazonaws.com';
  const resolvedUrls: string[] = [];
  const record = {
    id: 'g1',
    title: 'Test guide',
    summary: 'Summary',
    template: 'cookbook',
    category: 'cooking',
    status: 'completed',
    statusLabel: 'Completed',
    isPublic: true,
    duration: '00:10',
    durationSeconds: 10,
    createdAtLabel: 'Today',
    coverImage: `${base}/g1/frames/cover.jpg`,
    language: 'en-US',
    languageDisplay: 'English (US)',
    videoFileName: 'video.mp4',
    videoFileSizeLabel: '1 MB',
    videoResolution: '1280×720 MP4',
    ownerId: 'alice',
    createdAt: '2026-01-01T00:00:00.000Z',
    s3Key: 'uploads/alice/g1/video.mp4',
    videoUrl: `${base}/g1/video.mp4`,
    extractedFrames: [
      { time: '00:00', seconds: 0, dataUrl: `${base}/g1/frames/frame-1.jpg` },
    ],
    cookbook: {
      editionNumber: '1',
      plateLabel: 'Plate',
      kicker: 'Kicker',
      headlinePrefix: 'Headline',
      headlineItalic: 'Italic',
      summary: 'Summary',
      prepTime: '1 min',
      cookTime: '2 min',
      servings: '2',
      yieldNote: 'Yield',
      keyComponentNote: 'Note',
      keyComponentFrameUrl: `${base}/g1/frames/frame-2.jpg`,
      ingredients: [
        {
          quantity: '1',
          unit: 'cup',
          name: 'Water',
          note: '',
          seekTime: '00:00',
          seekSeconds: 0,
          chapter: '01',
          frameUrl: `${base}/g1/frames/frame-1.jpg`,
          progressPct: 0,
        },
      ],
      steps: [
        {
          stepNumber: '01',
          sectionTag: 'Prep',
          title: 'Boil',
          description: 'Boil water',
          seekTime: '00:00',
          seekSeconds: 0,
          chapter: '01',
          frameUrl: `${base}/g1/frames/frame-1.jpg`,
          progressPct: 0,
          layout: 'text-left',
        },
      ],
      chefQuote: 'Quote',
      chefNotes: [],
    },
    tutorial: {
      editionNumber: 'Field Guide Edition',
      kicker: 'Kicker',
      headlinePrefix: 'Headline',
      headlineItalic: 'Italic',
      summary: 'Summary',
      estimatedTime: '10 mins',
      level: 'Beginner',
      keyTakeaways: ['Takeaway'],
      steps: [
        {
          stepNumber: '01',
          sectionTag: 'Setup',
          title: 'Gather supplies',
          description: 'Lay out tools',
          seekTime: '00:00',
          seekSeconds: 0,
          chapter: '01 · Setup',
          frameUrl: `${base}/g1/frames/frame-1.jpg`,
          progressPct: 0,
        },
      ],
      tipQuote: 'Quote',
      notes: [],
    },
  } as unknown as StoredGuideRecord;

  const presented = await presentGuideForApi(record, async (url) => {
    resolvedUrls.push(url);
    return `signed:${url}`;
  });

  assert.equal(presented.coverImage, `signed:${record.coverImage}`);
  assert.equal(presented.videoUrl, `signed:${record.videoUrl}`);
  assert.equal(
    presented.extractedFrames?.[0]?.dataUrl,
    `signed:${record.extractedFrames?.[0]?.dataUrl}`
  );
  assert.equal(
    presented.cookbook?.keyComponentFrameUrl,
    `signed:${record.cookbook?.keyComponentFrameUrl}`
  );
  assert.equal(
    presented.cookbook?.ingredients[0]?.frameUrl,
    `signed:${record.cookbook?.ingredients[0]?.frameUrl}`
  );
  assert.equal(
    presented.cookbook?.steps[0]?.frameUrl,
    `signed:${record.cookbook?.steps[0]?.frameUrl}`
  );
  assert.equal(
    presented.tutorial?.steps[0]?.frameUrl,
    `signed:${record.tutorial?.steps[0]?.frameUrl}`
  );
  assert.equal('s3Key' in presented, false);
  // cover, video, frame-1 (frameUrl duplicates), frame-2 = 4 unique URLs.
  assert.equal(resolvedUrls.length, 4);
});

test('DynamoGuideStore maps items, builds update expressions, and handles conditional failures', async () => {
  const item = toDynamoItem({
    id: 'g1',
    ownerId: 'alice',
    notes: undefined,
    cookbook: undefined,
  } as unknown as StoredGuideRecord);
  assert.equal('notes' in item, false);
  assert.equal(fromDynamoItem(item)?.ownerId, 'alice');
  assert.equal(fromDynamoItem({ title: 'no id' }), undefined);

  const publicItem = toDynamoItem({
    id: 'g2',
    isPublic: true,
    createdAt: '2026-01-01T00:00:00.000Z',
  } as unknown as StoredGuideRecord);
  assert.equal(publicItem.isPublic, 'true');
  assert.equal(fromDynamoItem(publicItem)?.isPublic, true);
  const privateItem = toDynamoItem({
    id: 'g3',
    isPublic: false,
    createdAt: '2026-01-01T00:00:00.000Z',
  } as unknown as StoredGuideRecord);
  assert.equal(privateItem.isPublic, 'false');
  assert.equal(fromDynamoItem(privateItem)?.isPublic, false);
  const visibilityPlan = buildUpdatePlan({ isPublic: false });
  assert.equal(visibilityPlan?.ExpressionAttributeValues?.[':v0'], 'false');

  const plan = buildUpdatePlan({
    status: 'failed',
    errorMessage: 'boom',
    cookbook: undefined,
  });
  assert.ok(plan);
  assert.match(plan.UpdateExpression, /^SET /);
  assert.match(plan.UpdateExpression, /REMOVE /);
  assert.equal(plan.ExpressionAttributeValues?.[':v1'], 'boom');
  assert.equal(buildUpdatePlan({}), null);

  const calls: Array<{ name: string; input: Record<string, unknown> }> = [];
  let conditionFail = false;
  const fakeClient: Sender = {
    async send(command) {
      const name = commandName(command);
      const input = (command as { input: Record<string, unknown> }).input;
      calls.push({ name, input });
      if (name === 'GetCommand') {
        return { Item: { id: input.Key && (input.Key as { id: string }).id, title: 'Guide' } };
      }
      if (name === 'UpdateCommand') {
        if (conditionFail) {
          const error = new Error('condition');
          error.name = 'ConditionalCheckFailedException';
          throw error;
        }
        return { Attributes: { id: 'g1', title: 'Updated', status: 'planning' } };
      }
      if (name === 'ScanCommand') {
        return {
          Items: [
            { id: 'g1', title: 'A' },
            { id: 'g2', title: 'B' },
          ],
          LastEvaluatedKey: undefined,
        };
      }
      if (name === 'DeleteCommand') return { Attributes: { id: 'g1' } };
      if (name === 'PutCommand') return {};
      throw new Error(`Unexpected command ${name}`);
    },
  };
  const store = new DynamoGuideStore({
    tableName: 'guides-table',
    client: fakeClient as unknown as DynamoDBDocumentClient,
  });

  const loaded = await store.get('g1');
  assert.equal(loaded?.title, 'Guide');
  const listed = await store.list();
  assert.equal(listed.length, 2);
  const updated = await store.update('g1', { status: 'planning' });
  assert.equal(updated?.status, 'planning');
  const updateCall = calls.find((call) => call.name === 'UpdateCommand');
  assert.equal(updateCall?.input.TableName, 'guides-table');
  assert.equal(
    updateCall?.input.ConditionExpression,
    'attribute_exists(#pk)'
  );

  conditionFail = true;
  assert.equal(await store.update('g1', { status: 'failed' }), undefined);
  assert.equal(await store.delete('g1'), true);
});

test('Cognito helper extracts bearer tokens safely', async () => {
  assert.equal(extractBearerToken('Bearer abc.def.ghi'), 'abc.def.ghi');
  assert.equal(extractBearerToken('bearer   token  '), 'token');
  assert.equal(extractBearerToken('Basic abc'), undefined);
  assert.equal(extractBearerToken(undefined), undefined);
  assert.equal(extractBearerToken('Bearer   '), undefined);
});

test('Transcribe fixtures, parser, AWS polling, and fallback', async () => {
  const fixture = buildFixtureTranscript(baseTranscribeInput);
  assert.equal(fixture.source, 'fixture');
  assert.equal(fixture.segments.length, 5);
  assert.equal(fixture.segments[0]?.start, 0);
  assert.equal(fixture.segments[4]?.end, 60);
  assert.match(fixture.text, /Homemade Ramen/);

  const tutorialFixture = buildFixtureTranscript({
    ...baseTranscribeInput,
    template: 'tutorial',
    title: 'Watercolor Basics',
  });
  assert.equal(tutorialFixture.source, 'fixture');
  assert.equal(tutorialFixture.segments.length, 5);
  assert.match(tutorialFixture.text, /Watercolor Basics/);
  assert.match(tutorialFixture.text, /tutorial/i);

  assert.equal(mediaFormatFor('clip.mp4'), 'mp4');
  assert.equal(mediaFormatFor('clip.webm'), 'webm');
  assert.equal(mediaFormatFor('clip.mov'), 'm4a');

  const parsed = parseTranscribeTranscript(
    {
      results: {
        transcripts: [{ transcript: 'Hello there. Second sentence.' }],
        items: [
          {
            start_time: '0.0',
            end_time: '0.5',
            alternatives: [{ content: 'Hello' }],
          },
          {
            start_time: '0.5',
            end_time: '1.0',
            alternatives: [{ content: 'there' }],
          },
          {
            start_time: '1.0',
            end_time: '1.1',
            alternatives: [{ content: '.' }],
          },
          {
            start_time: '2.0',
            end_time: '2.4',
            alternatives: [{ content: 'Second' }],
          },
          {
            start_time: '2.4',
            end_time: '2.8',
            alternatives: [{ content: 'sentence' }],
          },
          {
            start_time: '2.8',
            end_time: '2.9',
            alternatives: [{ content: '.' }],
          },
        ],
      },
    },
    'en-US',
    10
  );
  assert.equal(parsed.source, 'aws');
  assert.equal(parsed.segments.length, 2);
  assert.equal(parsed.segments[0]?.text, 'Hello there.');
  assert.equal(parsed.segments[1]?.start, 2);

  const noItems = parseTranscribeTranscript(
    { results: { transcripts: [{ transcript: 'One sentence. Two sentence.' }] } },
    'en-IN',
    20
  );
  assert.equal(noItems.segments.length, 2);
  assert.equal(noItems.languageCode, 'en-IN');

  let polls = 0;
  const completedClient: Sender = {
    async send(command) {
      const name = commandName(command);
      if (name === 'StartTranscriptionJobCommand') return {};
      if (name === 'GetTranscriptionJobCommand') {
        polls += 1;
        return {
          TranscriptionJob: {
            TranscriptionJobName: 'job',
            TranscriptionJobStatus: 'COMPLETED',
            Transcript: { TranscriptFileUri: 'https://transcript.test/job.json' },
          },
        };
      }
      throw new Error(`Unexpected ${name}`);
    },
  };
  const transcriber = new AwsTranscriber({
    region: 'us-east-1',
    rawBucket: 'raw-bucket',
    client: completedClient as unknown as TranscribeClient,
    pollIntervalMs: 1,
    maxPolls: 2,
    fetchImpl: (async () =>
      new Response(
        JSON.stringify({
          results: {
            transcripts: [{ transcript: 'Cook the broth.' }],
            items: [
              {
                start_time: '0.0',
                end_time: '0.8',
                alternatives: [{ content: 'Cook' }],
              },
              {
                start_time: '0.8',
                end_time: '1.2',
                alternatives: [{ content: 'the' }],
              },
              {
                start_time: '1.2',
                end_time: '1.8',
                alternatives: [{ content: 'broth' }],
              },
              {
                start_time: '1.8',
                end_time: '1.9',
                alternatives: [{ content: '.' }],
              },
            ],
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )) as typeof fetch,
  });
  const result = await transcriber.transcribe(baseTranscribeInput);
  assert.equal(polls, 1);
  assert.equal(result.text, 'Cook the broth.');
  assert.equal(result.segments.length, 1);

  const failingClient: Sender = {
    async send(command) {
      const name = commandName(command);
      if (name === 'StartTranscriptionJobCommand') return {};
      if (name === 'GetTranscriptionJobCommand') {
        return {
          TranscriptionJob: {
            TranscriptionJobName: 'job',
            TranscriptionJobStatus: 'FAILED',
            FailureReason: 'Access denied',
          },
        };
      }
      throw new Error(`Unexpected ${name}`);
    },
  };
  const resilient = createTranscriber({
    provider: 'aws',
    region: 'us-east-1',
    rawBucket: 'raw-bucket',
    client: failingClient as unknown as TranscribeClient,
    pollIntervalMs: 1,
    maxPolls: 1,
  });
  const fallback = await resilient.transcribe(baseTranscribeInput);
  assert.equal(fallback.source, 'fixture');
  assert.equal(fallback.segments.length, 5);
});

function makeInvoker(responses: string[]): {
  invoker: BedrockInvoker;
  requests: Array<Parameters<BedrockInvoker['complete']>[0]>;
} {
  const requests: Array<Parameters<BedrockInvoker['complete']>[0]> = [];
  let index = 0;
  const invoker: BedrockInvoker = {
    async complete(request) {
      requests.push(request);
      const text = responses[Math.min(index, responses.length - 1)] ?? '';
      index += 1;
      return text;
    },
  };
  return { invoker, requests };
}

test('Bedrock planner parses structured output and falls back on failure', async () => {
  const transcript = buildFixtureTranscript(baseTranscribeInput);
  const good = makeInvoker([
    JSON.stringify({
      outline: ['Prep', 'Simmer'],
      moments: [
        { id: 'm1', seconds: 5, label: 'Ingredients' },
        { id: 'm2', seconds: 25, label: 'Simmer' },
        { id: 'm3', seconds: 50, label: 'Plating' },
      ],
    }),
  ]);
  const planner = new BedrockPlanner({
    client: good.invoker,
    modelId: 'qwen.qwen3-coder-next',
  });
  const plan = await planner.plan({
    title: 'Ramen',
    template: 'cookbook',
    languageDisplay: 'English (US)',
    durationSeconds: 60,
    videoFileName: 'ramen.mp4',
    transcript,
    maxMoments: 4,
  });
  assert.deepEqual(plan.outline, ['Prep', 'Simmer']);
  assert.deepEqual(
    plan.moments.map((moment) => moment.seconds),
    [5, 25, 50]
  );
  assert.equal(good.requests[0]?.modelId, 'qwen.qwen3-coder-next');
  assert.match(
    JSON.stringify(good.requests[0]?.content),
    /Homemade Ramen/
  );

  const bad = makeInvoker(['not json at all']);
  const fallbackPlanner = new BedrockPlanner({
    client: bad.invoker,
    modelId: 'qwen.qwen3-coder-next',
  });
  const fallback = await fallbackPlanner.plan({
    title: 'Ramen',
    template: 'cookbook',
    languageDisplay: 'English (US)',
    durationSeconds: 60,
    videoFileName: 'ramen.mp4',
    transcript,
    maxMoments: 4,
  });
  assert.equal(fallback.moments.length, 4);
  assert.ok(fallback.outline.length > 0);
});

test('guide generation grounds frame URLs/timestamps and falls back after repair attempts', async () => {
  const transcript = buildFixtureTranscript(baseTranscribeInput);
  const plan = fallbackPlan(60, 'cookbook');
  const frames: VisionFrame[] = [
    {
      time: formatSecondsToMMSS(7),
      seconds: 7,
      dataUrl: 'https://cdn.example/guide_1/frames/frame-1.jpg',
      momentId: 'm1',
      label: 'Ingredients',
      jpegBytes: new Uint8Array([1, 2]),
    },
    {
      time: formatSecondsToMMSS(22),
      seconds: 22,
      dataUrl: 'https://cdn.example/guide_1/frames/frame-2.jpg',
      momentId: 'm2',
      label: 'Simmer',
      jpegBytes: new Uint8Array([3, 4]),
    },
  ];
  const cookbookOutput = JSON.stringify({
    summary: 'Model summary from frames.',
    cookbook: {
      headlinePrefix: 'Rich',
      headlineItalic: 'Ramen',
      contentSummary: 'A grounded summary.',
      prepTime: '10 mins',
      cookTime: '30 mins',
      servings: '2 bowls',
      chefNotes: [{ label: 'Broth tip', tone: 'pink', text: 'Keep it at a bare simmer.' }],
      ingredients: [
        {
          quantity: '2',
          unit: 'cups',
          name: 'Broth',
          note: 'Simmer gently',
          momentId: 'm2',
          chapter: '01 · Broth',
        },
        {
          quantity: '1',
          unit: '',
          name: 'Egg',
          note: '',
          momentId: 'missing-moment',
        },
      ],
      steps: [
        {
          sectionTag: 'Simmer',
          title: 'Build the broth',
          description: 'Keep the broth below a rolling boil.',
          momentId: 'm2',
          layout: 'frame-left',
        },
      ],
    },
  });
  const { invoker, requests } = makeInvoker([cookbookOutput]);
  const generator = new BedrockGuideGenerator({
    client: invoker,
    modelId: 'qwen.qwen3-vl-235b-a22b-instruct',
  });
  const generated = await generator.generate({
    title: 'Homemade Ramen',
    template: 'cookbook',
    notes: 'Creator notes',
    durationSeconds: 60,
    videoFileName: 'ramen.mp4',
    videoResolution: '1280×720 MP4',
    languageDisplay: 'English (US)',
    transcript,
    plan,
    frames,
    placeholderUrl: 'https://cdn.example/placeholders/cookbook.jpg',
  });

  assert.equal(generated.usedFallback, false);
  assert.equal(generated.content.summary, 'Model summary from frames.');
  const cookbook = generated.content.cookbook;
  assert.ok(cookbook);
  assert.equal(cookbook.ingredients[0]?.seekSeconds, 22);
  assert.equal(cookbook.ingredients[0]?.seekTime, '00:22');
  assert.equal(
    cookbook.ingredients[0]?.frameUrl,
    'https://cdn.example/guide_1/frames/frame-2.jpg'
  );
  assert.equal(cookbook.steps[0]?.layout, 'frame-left');
  assert.equal(cookbook.ingredients[1]?.seekSeconds, 22);

  const content = requests[0]?.content ?? [];
  const imageBlocks = content.filter((block) => block.type === 'image');
  assert.equal(imageBlocks.length, 2);
  assert.match(JSON.stringify(content), /moment m2/);

  const bad = makeInvoker(['{"summary": "missing sections"}']);
  const fallbackGenerator = new BedrockGuideGenerator({
    client: bad.invoker,
    modelId: 'qwen.qwen3-vl-235b-a22b-instruct',
  });
  const fallback = await fallbackGenerator.generate({
    title: 'Homemade Ramen',
    template: 'cookbook',
    durationSeconds: 60,
    videoFileName: 'ramen.mp4',
    videoResolution: '1280×720 MP4',
    languageDisplay: 'English (US)',
    transcript,
    plan,
    frames,
    placeholderUrl: 'https://cdn.example/placeholders/cookbook.jpg',
  });
  assert.equal(fallback.usedFallback, true);
  assert.equal(bad.requests.length, 2);
  assert.ok(fallback.content.cookbook);
  assert.equal(fallback.content.cookbook.ingredients.length, 4);
  assert.equal(
    fallback.content.cookbook.ingredients[0]?.frameUrl,
    frames[0]?.dataUrl
  );
});

test('buildGroundedContent maps leetcode fields and code timestamp', () => {
  const plan = fallbackPlan(60, 'leetcode');
  const frames = [
    {
      time: '00:07',
      seconds: 7,
      dataUrl: 'https://cdn.example/g/frames/frame-1.jpg',
      momentId: 'm1',
    },
    {
      time: '00:22',
      seconds: 22,
      dataUrl: 'https://cdn.example/g/frames/frame-2.jpg',
      momentId: 'm2',
    },
  ];
  const grounded = buildGroundedContent(
    {
      leetcode: {
        difficulty: 'Easy',
        problemStatement: 'Find the target.',
        approachSummary: 'Binary search.',
        keyInsight: 'Halve the range.',
        timeComplexity: 'O(log n)',
        spaceComplexity: 'O(1)',
        steps: [
          {
            title: 'Midpoint',
            description: 'Compute mid safely.',
            momentId: 'm2',
          },
        ],
        codeMomentId: 'm2',
        codeSnippet: 'def solve():\n    return 1',
        edgeCases: [],
        pitfalls: [],
      },
    },
    {
      title: 'Binary Search',
      template: 'leetcode',
      durationSeconds: 60,
      videoFileName: 'binary.mp4',
      videoResolution: '1280×720 MP4',
      languageDisplay: 'English (US)',
      plan,
      frames,
      placeholderUrl: 'https://cdn.example/placeholders/leetcode.jpg',
    }
  );
  assert.ok(grounded?.leetcode);
  assert.equal(grounded.leetcode.difficulty, 'Easy');
  assert.equal(grounded.leetcode.steps[0]?.seekSeconds, 22);
  assert.equal(grounded.leetcode.codeTimestamp, '00:22');
  assert.ok((grounded.leetcode.edgeCases.length ?? 0) > 0);
});

test('Bedrock planner labels tutorial requests and falls back to tutorial plan', async () => {
  const transcript = buildFixtureTranscript({
    ...baseTranscribeInput,
    template: 'tutorial',
    title: 'Watercolor Basics',
  });
  const good = makeInvoker([
    JSON.stringify({
      outline: ['Overview', 'Core walkthrough', 'Wrap-up'],
      moments: [
        { id: 'm1', seconds: 5, label: 'Overview & setup' },
        { id: 'm2', seconds: 30, label: 'Core walkthrough' },
      ],
    }),
  ]);
  const planner = new BedrockPlanner({
    client: good.invoker,
    modelId: 'qwen.qwen3-coder-next',
  });
  const plan = await planner.plan({
    title: 'Watercolor Basics',
    template: 'tutorial',
    languageDisplay: 'English (US)',
    durationSeconds: 60,
    videoFileName: 'watercolor.mp4',
    transcript,
    maxMoments: 4,
  });
  assert.deepEqual(plan.outline, ['Overview', 'Core walkthrough', 'Wrap-up']);
  assert.match(JSON.stringify(good.requests[0]?.content), /General tutorial/);
  assert.match(JSON.stringify(good.requests[0]?.content), /Watercolor Basics/);

  const bad = makeInvoker(['not json at all']);
  const fallbackPlanner = new BedrockPlanner({
    client: bad.invoker,
    modelId: 'qwen.qwen3-coder-next',
  });
  const fallback = await fallbackPlanner.plan({
    title: 'Watercolor Basics',
    template: 'tutorial',
    languageDisplay: 'English (US)',
    durationSeconds: 60,
    videoFileName: 'watercolor.mp4',
    transcript,
    maxMoments: 4,
  });
  assert.equal(fallback.moments.length, 4);
  assert.match(fallback.moments[0]?.label ?? '', /Overview/);
  assert.deepEqual(fallback.outline, [
    'Overview & setup',
    'Core walkthrough',
    'Review & next steps',
  ]);
});

test('Bedrock guide generator produces grounded tutorial guides and falls back after repair', async () => {
  const transcript = buildFixtureTranscript({
    ...baseTranscribeInput,
    template: 'tutorial',
    title: 'Watercolor Basics',
  });
  const plan = fallbackPlan(60, 'tutorial');
  const frames: VisionFrame[] = [
    {
      time: formatSecondsToMMSS(7),
      seconds: 7,
      dataUrl: 'https://cdn.example/guide_1/frames/frame-1.jpg',
      momentId: 'm1',
      label: 'Overview & setup',
      jpegBytes: new Uint8Array([1, 2]),
    },
    {
      time: formatSecondsToMMSS(22),
      seconds: 22,
      dataUrl: 'https://cdn.example/guide_1/frames/frame-2.jpg',
      momentId: 'm2',
      label: 'Core walkthrough',
      jpegBytes: new Uint8Array([3, 4]),
    },
  ];
  const tutorialOutput = JSON.stringify({
    summary: 'Model tutorial summary.',
    tutorial: {
      headlinePrefix: 'Watercolor',
      headlineItalic: 'Basics',
      contentSummary: 'A calm overview.',
      estimatedTime: '12 mins',
      level: 'Beginner',
      keyTakeaways: ['Prepare paper', 'Keep washes light'],
      steps: [
        {
          sectionTag: 'Setup',
          title: 'Gather supplies',
          description: 'Lay out brushes and paper.',
          momentId: 'm2',
          chapter: '01 · Setup',
        },
      ],
      tipQuote: 'Go slow.',
      notes: [{ label: 'Paper tip', tone: 'pink', text: 'Use cold press.' }],
    },
  });
  const { invoker, requests } = makeInvoker([tutorialOutput]);
  const generator = new BedrockGuideGenerator({
    client: invoker,
    modelId: 'qwen.qwen3-vl-235b-a22b-instruct',
  });
  const generated = await generator.generate({
    title: 'Watercolor Basics',
    template: 'tutorial',
    durationSeconds: 60,
    videoFileName: 'watercolor.mp4',
    videoResolution: '1280×720 MP4',
    languageDisplay: 'English (US)',
    transcript,
    plan,
    frames,
    placeholderUrl: 'https://cdn.example/placeholders/tutorial.jpg',
  });
  assert.equal(generated.usedFallback, false);
  assert.equal(generated.content.summary, 'Model tutorial summary.');
  const tutorial = generated.content.tutorial;
  assert.ok(tutorial);
  assert.equal(tutorial.headlinePrefix, 'Watercolor');
  assert.equal(tutorial.steps[0]?.seekSeconds, 22);
  assert.equal(tutorial.steps[0]?.seekTime, '00:22');
  assert.equal(tutorial.steps[0]?.frameUrl, frames[1]?.dataUrl);
  assert.deepEqual(tutorial.keyTakeaways, ['Prepare paper', 'Keep washes light']);
  assert.match(requests[0]?.system ?? '', /general tutorial guides/i);
  assert.match(JSON.stringify(requests[0]?.content), /General tutorial/);

  const bad = makeInvoker(['{"summary": "missing tutorial section"}']);
  const fallbackGenerator = new BedrockGuideGenerator({
    client: bad.invoker,
    modelId: 'qwen.qwen3-vl-235b-a22b-instruct',
  });
  const fallback = await fallbackGenerator.generate({
    title: 'Watercolor Basics',
    template: 'tutorial',
    durationSeconds: 60,
    videoFileName: 'watercolor.mp4',
    videoResolution: '1280×720 MP4',
    languageDisplay: 'English (US)',
    transcript,
    plan,
    frames,
    placeholderUrl: 'https://cdn.example/placeholders/tutorial.jpg',
  });
  assert.equal(fallback.usedFallback, true);
  assert.equal(bad.requests.length, 2);
  assert.ok(fallback.content.tutorial);
  assert.equal(fallback.content.tutorial.steps.length, 3);
  assert.equal(
    fallback.content.tutorial.steps[0]?.frameUrl,
    frames[0]?.dataUrl
  );
  assert.match(
    String(bad.requests[1]?.content.at(-1)?.type === 'text'
      ? (bad.requests[1]?.content.at(-1) as { text: string }).text
      : ''),
    /missing tutorial section/
  );
});

test('buildGroundedContent maps tutorial fields, steps, and notes', () => {
  const plan = fallbackPlan(60, 'tutorial');
  const frames = [
    {
      time: '00:07',
      seconds: 7,
      dataUrl: 'https://cdn.example/g/frames/frame-1.jpg',
      momentId: 'm1',
    },
    {
      time: '00:22',
      seconds: 22,
      dataUrl: 'https://cdn.example/g/frames/frame-2.jpg',
      momentId: 'm2',
    },
  ];
  const grounded = buildGroundedContent(
    {
      summary: 'Model tutorial summary.',
      tutorial: {
        headlinePrefix: 'Watercolor',
        headlineItalic: 'Basics',
        contentSummary: 'A calm overview.',
        estimatedTime: '12 mins',
        level: 'Beginner',
        keyTakeaways: ['Prepare your paper', 'Keep washes light'],
        steps: [
          {
            sectionTag: 'Setup',
            title: 'Gather supplies',
            description: 'Lay out brushes and paper.',
            momentId: 'm2',
            chapter: '01 · Setup',
          },
          {
            sectionTag: 'Practice',
            title: 'Warm up',
            description: 'Try a wet-on-wet wash.',
            momentId: 'm1',
            chapter: '02 · Practice',
          },
        ],
        tipQuote: 'Go slow and let layers dry.',
        notes: [
          { label: 'Paper tip', tone: 'pink', text: 'Use cold press paper.' },
        ],
      },
    },
    {
      title: 'Watercolor Basics',
      template: 'tutorial',
      durationSeconds: 60,
      videoFileName: 'watercolor.mp4',
      videoResolution: '1280×720 MP4',
      languageDisplay: 'English (US)',
      plan,
      frames,
      placeholderUrl: 'https://cdn.example/placeholders/tutorial.jpg',
    }
  );
  assert.ok(grounded?.tutorial);
  assert.equal(grounded.tutorial.headlinePrefix, 'Watercolor');
  assert.equal(grounded.tutorial.headlineItalic, 'Basics');
  assert.equal(grounded.tutorial.estimatedTime, '12 mins');
  assert.equal(grounded.tutorial.level, 'Beginner');
  assert.deepEqual(grounded.tutorial.keyTakeaways, [
    'Prepare your paper',
    'Keep washes light',
  ]);
  assert.equal(grounded.tutorial.steps[0]?.stepNumber, '01');
  assert.equal(grounded.tutorial.steps[0]?.seekSeconds, 22);
  assert.equal(grounded.tutorial.steps[0]?.seekTime, '00:22');
  assert.equal(
    grounded.tutorial.steps[0]?.frameUrl,
    frames[1]?.dataUrl
  );
  assert.equal(grounded.tutorial.steps[1]?.chapter, '02 · Practice');
  assert.equal(grounded.tutorial.steps[1]?.frameUrl, frames[0]?.dataUrl);
  assert.equal(grounded.tutorial.notes[0]?.label, 'Paper tip');
  assert.equal(grounded.tutorial.tipQuote, 'Go slow and let layers dry.');
});

test('StepFunctionsPipeline starts executions with guide input', async () => {
  const name = buildExecutionName('guide_abc', 123456789);
  assert.match(name, /^guide_abc-[a-z0-9]+-[a-f0-9]{8}$/);
  assert.ok(name.length <= 80);

  const calls: Array<{ stateMachineArn?: string; name?: string; input?: string }> = [];
  const fakeClient: Sender = {
    async send(command) {
      calls.push((command as { input: Record<string, string> }).input);
      return { executionArn: 'arn:aws:states:us-east-1:123:execution:sm:name' };
    },
  };
  const pipeline = new StepFunctionsPipeline({
    stateMachineArn: 'arn:aws:states:us-east-1:123:stateMachine:reelguide-dev',
    region: 'us-east-1',
    client: fakeClient as unknown as SFNClient,
  });
  await pipeline.start('guide_1', {
    baseUrl: 'https://api.example',
    from: 'transcribing',
  });
  assert.equal(calls.length, 1);
  assert.equal(
    calls[0]?.stateMachineArn,
    'arn:aws:states:us-east-1:123:stateMachine:reelguide-dev'
  );
  assert.equal(
    calls[0]?.name?.startsWith('guide_1-'),
    true
  );
  assert.deepEqual(JSON.parse(calls[0]?.input ?? '{}'), {
    guideId: 'guide_1',
    baseUrl: 'https://api.example',
    from: 'transcribing',
  });
});

test('state machine ASL defines the ordered two-phase pipeline with failure handling', () => {
  const asl = JSON.parse(
    readFileSync(new URL('../src/aws/state-machine.asl.json', import.meta.url), 'utf8')
  ) as {
    StartAt: string;
    States: Record<
      string,
      { Type: string; Next?: string; Resource?: string; End?: boolean; Catch?: Array<{ Next: string }> }
    >;
  };
  assert.equal(asl.StartAt, 'Transcribe');
  assert.equal(asl.States.Transcribe?.Next, 'PlanMoments');
  assert.equal(asl.States.PlanMoments?.Next, 'ExtractFrames');
  assert.equal(asl.States.ExtractFrames?.Next, 'GenerateGuide');
  assert.equal(asl.States.GenerateGuide?.Next, 'Finalize');
  assert.equal(asl.States.Finalize?.End, true);
  assert.equal(asl.States.MarkFailed?.End, true);
  assert.equal(asl.States.GenerateGuide?.Resource, '__GENERATE_FUNCTION_ARN__');
  for (const stateName of [
    'Transcribe',
    'PlanMoments',
    'ExtractFrames',
    'GenerateGuide',
    'Finalize',
  ]) {
    assert.equal(
      asl.States[stateName]?.Catch?.[0]?.Next,
      'MarkFailed',
      `${stateName} should catch failures`
    );
  }
});

test('createBedrockInvoker signs Mantle Chat Completions requests and parses responses', async () => {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const invoker = createBedrockInvoker('us-east-1', {
    credentials: {
      accessKeyId: 'AKIDEXAMPLE',
      secretAccessKey: 'secret',
      sessionToken: 'token',
    },
    fetchImpl: async (input, init) => {
      calls.push({ url: input.toString(), init: init ?? {} });
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: '{"summary":"ok"}' } }],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    },
  });
  const text = await invoker.complete({
    modelId: 'qwen.qwen3-vl-235b-a22b-instruct',
    system: 'System prompt',
    content: [
      { type: 'text', text: 'Describe frame' },
      { type: 'image', format: 'jpeg', bytes: new Uint8Array([1, 2, 3]) },
    ],
    maxTokens: 500,
  });
  assert.equal(text, '{"summary":"ok"}');
  assert.equal(calls.length, 1);
  const call = calls[0];
  assert.ok(call);
  assert.equal(
    call.url,
    'https://bedrock-mantle.us-east-1.api.aws/v1/chat/completions'
  );
  const headers = call.init.headers as Record<string, string>;
  assert.match(
    headers.authorization ?? '',
    /^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\/\d{8}\/us-east-1\/bedrock-mantle\/aws4_request/
  );
  assert.equal(headers['x-amz-security-token'], 'token');
  const body = JSON.parse(String(call.init.body)) as {
    model: string;
    max_tokens: number;
    messages: Array<{ role: string; content: unknown }>;
  };
  assert.equal(body.model, 'qwen.qwen3-vl-235b-a22b-instruct');
  assert.equal(body.max_tokens, 500);
  assert.deepEqual(body.messages[0], {
    role: 'system',
    content: 'System prompt',
  });
  assert.deepEqual(body.messages[1], {
    role: 'user',
    content: [
      { type: 'text', text: 'Describe frame' },
      {
        type: 'image_url',
        image_url: { url: 'data:image/jpeg;base64,AQID' },
      },
    ],
  });

  const textOnlyCalls: RequestInit[] = [];
  const textOnly = createBedrockInvoker('us-east-1', {
    credentials: { accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'secret' },
    fetchImpl: async (_input, init) => {
      textOnlyCalls.push(init ?? {});
      return new Response(
        JSON.stringify({ choices: [{ message: { content: 'plain' } }] }),
        { status: 200 }
      );
    },
  });
  assert.equal(
    await textOnly.complete({
      modelId: 'qwen.qwen3-coder-next',
      system: 'System',
      content: [{ type: 'text', text: 'Plan moments' }],
      maxTokens: 100,
    }),
    'plain'
  );
  const textBody = JSON.parse(String(textOnlyCalls[0]?.body)) as {
    messages: Array<{ content: unknown }>;
  };
  assert.equal(textBody.messages[1]?.content, 'Plan moments');

  const failing = createBedrockInvoker('us-east-1', {
    credentials: { accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'secret' },
    fetchImpl: async () =>
      new Response(
        JSON.stringify({ error: { message: 'Operation not allowed' } }),
        { status: 400 }
      ),
  });
  await assert.rejects(
    () =>
      failing.complete({
        modelId: 'qwen.qwen3-coder-next',
        system: 'System',
        content: [{ type: 'text', text: 'hi' }],
        maxTokens: 10,
      }),
    /Bedrock Mantle request failed \(HTTP 400\): Operation not allowed/
  );
});
