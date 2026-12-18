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
  assert.equal(config.bedrockPlanModelId, 'amazon.nova-lite-v1:0');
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
  assert.equal(signedInput?.Bucket, 'raw-bucket');
  assert.equal(signedInput?.Key, presign.s3Key);
  assert.equal(signedInput?.ContentType, 'video/mp4');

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
  inputs: Array<Record<string, unknown>>;
} {
  const inputs: Array<Record<string, unknown>> = [];
  let index = 0;
  const invoker: BedrockInvoker = {
    async send(command) {
      inputs.push(command.input as unknown as Record<string, unknown>);
      const text = responses[Math.min(index, responses.length - 1)] ?? '';
      index += 1;
      return { output: { message: { content: [{ text }] } } };
    },
  };
  return { invoker, inputs };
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
    modelId: 'amazon.nova-lite-v1:0',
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
  assert.equal(good.inputs[0]?.modelId, 'amazon.nova-lite-v1:0');
  assert.match(
    JSON.stringify(good.inputs[0]?.messages),
    /Homemade Ramen/
  );

  const bad = makeInvoker(['not json at all']);
  const fallbackPlanner = new BedrockPlanner({
    client: bad.invoker,
    modelId: 'amazon.nova-lite-v1:0',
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
  const { invoker, inputs } = makeInvoker([cookbookOutput]);
  const generator = new BedrockGuideGenerator({
    client: invoker,
    modelId: 'amazon.nova-lite-v1:0',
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

  const content = inputs[0]?.messages as Array<{
    content?: Array<{ image?: unknown; text?: string }>;
  }>;
  const imageBlocks =
    content[0]?.content?.filter((block) => block.image !== undefined) ?? [];
  assert.equal(imageBlocks.length, 2);
  assert.match(JSON.stringify(content), /moment m2/);

  const bad = makeInvoker(['{"summary": "missing sections"}']);
  const fallbackGenerator = new BedrockGuideGenerator({
    client: bad.invoker,
    modelId: 'amazon.nova-lite-v1:0',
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
  assert.equal(bad.inputs.length, 2);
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

test('createBedrockInvoker returns a send-capable invoker', () => {
  const invoker = createBedrockInvoker('us-east-1');
  assert.equal(typeof invoker.send, 'function');
});
