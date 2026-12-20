import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { loadConfig } from './config.js';
import { buildGeneratedContent } from './pipeline/content.js';
import { extractFrameJpeg, planFrames } from './pipeline/frames.js';
import { probeVideoMetadata } from './pipeline/metadata.js';
import { JsonGuideStore } from './store/json-store.js';
import { LocalStorage } from './storage/local-storage.js';
import {
  LANGUAGE_LABELS,
  STATUS_LABELS,
  TEMPLATE_CATEGORY,
  TEMPLATE_PLACEHOLDER_FILE,
  type ExtractedVideoFrame,
  type GuideTemplate,
  type StoredGuideRecord,
} from './types.js';
import {
  formatBytes,
  formatDateLabel,
  formatSecondsToMMSS,
} from './utils.js';

const execFileAsync = promisify(execFile);

const SEED_VIDEO_SECONDS = 12;

interface SeedDefinition {
  id: string;
  title: string;
  template: GuideTemplate;
  videoFileName: string;
  notes: string;
  createdAt: string;
}

const SEED_DEFINITIONS: SeedDefinition[] = [
  {
    id: 'homemade-ramen',
    title: 'The Art of Homemade Ramen',
    template: 'cookbook',
    videoFileName: 'homemade_ramen_walkthrough.mp4',
    notes:
      'Rich pork bone broth, shoyu tare, and six-minute jammy eggs broken down into clear kitchen stages.',
    createdAt: '2026-12-16T18:00:00.000Z',
  },
  {
    id: 'binary-search',
    title: 'Binary Search Without the Confusion',
    template: 'leetcode',
    videoFileName: 'binary_search_walkthrough.mp4',
    notes:
      'A calm walkthrough of binary search invariants, midpoint handling, and off-by-one pitfalls.',
    createdAt: '2026-12-17T18:00:00.000Z',
  },
  {
    id: 'watercolor-basics',
    title: 'A Beginner’s Guide to Watercolor Sketching',
    template: 'tutorial',
    videoFileName: 'watercolor_basics_tutorial.mp4',
    notes:
      'A calm, practical walkthrough of supplies, warm-up strokes, and a first wash you can repeat at home.',
    createdAt: '2026-12-18T18:00:00.000Z',
  },
];

const SEED_CARD_STYLE: Record<
  GuideTemplate,
  Pick<
    StoredGuideRecord,
    'exploreAspect' | 'exploreCardTone' | 'myGuidesTone'
  >
> = {
  cookbook: {
    exploreAspect: '3/4',
    exploreCardTone: 'cream-low',
    myGuidesTone: 'default',
  },
  leetcode: {
    exploreAspect: '4/3',
    exploreCardTone: 'butter',
    myGuidesTone: 'butter',
  },
  tutorial: {
    exploreAspect: '4/3',
    exploreCardTone: 'pink',
    myGuidesTone: 'cream-low',
  },
};

function sanitizeUserId(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/[^A-Za-z0-9._@-]/g, '_')
    .slice(0, 64);
  return cleaned || 'dev-user';
}

async function renderLoopVideo(
  imagePath: string,
  outputPath: string
): Promise<void> {
  mkdirSync(path.dirname(outputPath), { recursive: true });
  await execFileAsync(
    'ffmpeg',
    [
      '-y',
      '-loglevel',
      'error',
      '-loop',
      '1',
      '-framerate',
      '24',
      '-i',
      imagePath,
      '-t',
      String(SEED_VIDEO_SECONDS),
      '-vf',
      'scale=1280:720:force_original_aspect_ratio=decrease,pad=1280:720:(ow-iw)/2:(oh-ih)/2:color=black,format=yuv420p',
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-tune',
      'stillimage',
      '-movflags',
      '+faststart',
      '-an',
      outputPath,
    ],
    { timeout: 60_000, maxBuffer: 4 * 1024 * 1024 }
  );
}

async function main(): Promise<void> {
  const config = loadConfig(process.env);
  const baseUrl = (
    process.env.SEED_BASE_URL?.trim() || `http://localhost:${config.port}`
  ).replace(/\/+$/, '');
  const ownerId = sanitizeUserId(process.env.SEED_OWNER_ID || 'dev-user');

  const store = new JsonGuideStore(path.join(config.dataDir, 'guides.json'));
  const storage = new LocalStorage({
    dataDir: config.dataDir,
    secret: config.localUploadSecret,
    uploadUrlTtlMs: config.uploadUrlTtlMs,
    maxUploadBytes: config.maxUploadBytes,
  });

  let created = 0;
  let skipped = 0;

  for (const definition of SEED_DEFINITIONS) {
    if (await store.get(definition.id)) {
      console.log(
        `[seed] skipped ${definition.id} (already exists)`
      );
      skipped += 1;
      continue;
    }

    const placeholderFile = TEMPLATE_PLACEHOLDER_FILE[definition.template];
    const placeholderPath = path.join(
      config.placeholdersDir,
      placeholderFile
    );
    if (!existsSync(placeholderPath)) {
      throw new Error(
        `Placeholder image not found: ${placeholderPath}. Run the seed from the backend directory.`
      );
    }

    const s3Key = storage.buildS3Key(
      ownerId,
      definition.id,
      definition.videoFileName
    );
    const rawPath = storage.rawFilePath(s3Key);
    await renderLoopVideo(placeholderPath, rawPath);

    const metadata = await probeVideoMetadata(rawPath);
    const durationSeconds = metadata?.durationSeconds ?? SEED_VIDEO_SECONDS;
    const width = metadata?.width ?? 1280;
    const height = metadata?.height ?? 720;
    const extension =
      path.extname(definition.videoFileName).replace(/^\./, '').toUpperCase() ||
      'MP4';
    const videoResolution = `${width}×${height} ${extension}`;
    const videoFileSizeLabel = formatBytes(statSync(rawPath).size);
    const placeholderUrl = `${baseUrl}/api/assets/placeholders/${placeholderFile}`;

    storage.ensureFramesDir(definition.id);
    const frames: ExtractedVideoFrame[] = [];
    for (const item of planFrames(durationSeconds)) {
      const fileName = `frame-${item.index + 1}.jpg`;
      const outputPath = storage.framePath(definition.id, fileName);
      await extractFrameJpeg({
        videoPath: rawPath,
        outputPath,
        seconds: item.seconds,
        fallbackJpegPath: placeholderPath,
      });
      frames.push({
        time: item.time,
        seconds: item.seconds,
        dataUrl: storage.frameUrl(baseUrl, definition.id, fileName),
      });
    }

    const generated = buildGeneratedContent({
      title: definition.title,
      template: definition.template,
      notes: definition.notes,
      durationSeconds,
      videoFileName: definition.videoFileName,
      videoResolution,
      languageDisplay: LANGUAGE_LABELS['en-US'],
      frames,
      placeholderUrl,
    });

    const createdDate = new Date(definition.createdAt);
    const record: StoredGuideRecord = {
      id: definition.id,
      title: definition.title,
      summary: generated.summary,
      template: definition.template,
      category: TEMPLATE_CATEGORY[definition.template],
      status: 'completed',
      statusLabel: STATUS_LABELS.completed,
      isPublic: true,
      duration: formatSecondsToMMSS(durationSeconds),
      durationSeconds,
      createdAtLabel: formatDateLabel(createdDate),
      uploadedAgoLabel: 'Seeded demo',
      coverImage: frames[0]?.dataUrl || placeholderUrl,
      ...SEED_CARD_STYLE[definition.template],
      language: 'en-US',
      languageDisplay: LANGUAGE_LABELS['en-US'],
      videoFileName: definition.videoFileName,
      videoFileSizeLabel,
      videoResolution,
      extractedFrames: frames,
      cookbook: generated.cookbook,
      leetcode: generated.leetcode,
      tutorial: generated.tutorial,
      videoUrl: `${baseUrl}/api/assets/${definition.id}/video`,
      ownerId,
      createdAt: definition.createdAt,
      s3Key,
      notes: definition.notes,
    };

    await store.create(record);
    console.log(
      `[seed] created ${definition.id} (${definition.template}, ${record.duration}, ${videoFileSizeLabel}, ${frames.length} frames, owner: ${ownerId})`
    );
    created += 1;
  }

  console.log(
    `[seed] done — created ${created}, skipped ${skipped}. Data dir: ${config.dataDir}`
  );
}

main().catch((error) => {
  console.error(
    '[seed] failed:',
    error instanceof Error ? error.message : error
  );
  process.exit(1);
});
