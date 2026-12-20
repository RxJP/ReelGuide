import {
  GetTranscriptionJobCommand,
  StartTranscriptionJobCommand,
  TranscribeClient,
  type LanguageCode,
  type MediaFormat,
} from '@aws-sdk/client-transcribe';
import path from 'node:path';
import type { GuideTemplate, NarrationLanguage } from '../types.js';
import { sleep } from '../utils.js';

export interface TranscriptSegment {
  start: number;
  end: number;
  text: string;
}

export interface TranscriptResult {
  source: 'aws' | 'fixture';
  languageCode: string;
  text: string;
  segments: TranscriptSegment[];
}

export interface TranscribeInput {
  guideId: string;
  s3Key: string;
  videoFileName: string;
  languageCode: NarrationLanguage;
  template: GuideTemplate;
  durationSeconds: number;
  title: string;
  notes?: string;
}

export interface Transcriber {
  transcribe(input: TranscribeInput): Promise<TranscriptResult>;
}

export const MAX_TRANSCRIPT_SEGMENTS = 120;
export const MAX_TRANSCRIPT_TEXT_CHARS = 24_000;

function clampText(text: string): string {
  return text.length > MAX_TRANSCRIPT_TEXT_CHARS
    ? `${text.slice(0, MAX_TRANSCRIPT_TEXT_CHARS)}…`
    : text;
}

function roundSeconds(value: number): number {
  return Math.round(value * 100) / 100;
}

function fixtureSegments(
  input: TranscribeInput
): Array<{ startFraction: number; endFraction: number; text: string }> {
  const title = input.title.trim() || 'this walkthrough';
  if (input.template === 'cookbook') {
    return [
      {
        startFraction: 0,
        endFraction: 0.2,
        text: `Welcome back. Today we're making ${title}. Start by measuring every ingredient and prepping your aromatics before the pan goes on the heat.`,
      },
      {
        startFraction: 0.2,
        endFraction: 0.45,
        text: 'Once the pan is warm, add the aromatics and let them soften. Keep the heat steady so nothing scorches before the main ingredient goes in.',
      },
      {
        startFraction: 0.45,
        endFraction: 0.7,
        text: 'Now add the primary ingredient and stir it through the base. Watch the texture and color as it cooks down.',
      },
      {
        startFraction: 0.7,
        endFraction: 0.88,
        text: 'Finish with the seasoning and reduction, tasting as you go so the balance lands right before serving.',
      },
      {
        startFraction: 0.88,
        endFraction: 1,
        text: 'Plate it warm with the garnish on top, and serve immediately while the textures are at their best.',
      },
    ];
  }
  if (input.template === 'tutorial') {
    return [
      {
        startFraction: 0,
        endFraction: 0.2,
        text: `Welcome. In this tutorial we'll walk through ${title}. First, let's clarify the goal and what you'll need before we begin.`,
      },
      {
        startFraction: 0.2,
        endFraction: 0.42,
        text: 'Set up your workspace and gather the core materials. Taking a moment to prepare now keeps the main walkthrough calm and easy to follow.',
      },
      {
        startFraction: 0.42,
        endFraction: 0.66,
        text: 'Now for the core demonstration. Follow along one action at a time, pausing whenever you need to compare your progress with the screen.',
      },
      {
        startFraction: 0.66,
        endFraction: 0.86,
        text: 'Here is the key detail to pay attention to. Small adjustments at this stage make the final result cleaner and more reliable.',
      },
      {
        startFraction: 0.86,
        endFraction: 1,
        text: 'To wrap up, review your result against the checklist, note any questions, and try applying the same approach to your own project.',
      },
    ];
  }
  return [
    {
      startFraction: 0,
      endFraction: 0.2,
      text: `In this walkthrough we'll solve ${title}. First restate the problem and identify the input constraints and expected edge cases.`,
    },
    {
      startFraction: 0.2,
      endFraction: 0.45,
      text: 'The brute force approach revisits the same work. Look for a single-pass strategy that keeps a running invariant.',
    },
    {
      startFraction: 0.45,
      endFraction: 0.7,
      text: "Here's the key insight: track seen state as you iterate, and update the invariant only after checking the current element.",
    },
    {
      startFraction: 0.7,
      endFraction: 0.88,
      text: "Let's translate that into code, watching the loop bounds, midpoint handling, and off-by-one conditions.",
    },
    {
      startFraction: 0.88,
      endFraction: 1,
      text: 'Finally, review time and space complexity and test empty, single-element, duplicate, and boundary inputs.',
    },
  ];
}

/** Deterministic transcript used for tests and when Transcribe access is unavailable. */
export function buildFixtureTranscript(
  input: TranscribeInput
): TranscriptResult {
  const duration = Math.max(1, input.durationSeconds);
  const segments = fixtureSegments(input)
    .slice(0, MAX_TRANSCRIPT_SEGMENTS)
    .map((segment) => ({
      start: roundSeconds(duration * segment.startFraction),
      end: roundSeconds(duration * segment.endFraction),
      text: segment.text,
    }));
  return {
    source: 'fixture',
    languageCode: input.languageCode,
    text: clampText(segments.map((segment) => segment.text).join(' ')),
    segments,
  };
}

interface TimedItem {
  start: number;
  end: number;
  content: string;
}

export interface TranscribeJsonPayload {
  results?: {
    transcripts?: Array<{ transcript?: string }>;
    items?: Array<{
      start_time?: string | number;
      end_time?: string | number;
      type?: string;
      alternatives?: Array<{ content?: string }>;
    }>;
  };
}

function joinItems(items: TimedItem[]): string {
  let out = '';
  for (const item of items) {
    const content = item.content.trim();
    if (!content) continue;
    if (!out) {
      out = content;
    } else if (/^[.,!?;:%)\]}'’]/.test(content)) {
      out += content;
    } else {
      out += ` ${content}`;
    }
  }
  return out;
}

/**
 * Parses Amazon Transcribe's JSON transcript into timestamped segments.
 * Groups items on punctuation/sentence ends, pauses > 1.5s, or every ~28 words.
 */
export function parseTranscribeTranscript(
  payload: unknown,
  languageCode: string,
  fallbackDurationSeconds = 60
): TranscriptResult {
  const data = payload as TranscribeJsonPayload;
  const rawItems = data?.results?.items ?? [];
  const items: TimedItem[] = [];

  for (const item of rawItems) {
    const start = Number(item.start_time);
    const end = Number(item.end_time);
    const content = item.alternatives?.[0]?.content;
    if (
      !Number.isFinite(start) ||
      !Number.isFinite(end) ||
      typeof content !== 'string' ||
      !content.trim()
    ) {
      continue;
    }
    items.push({ start, end, content });
  }

  const fullText =
    typeof data?.results?.transcripts?.[0]?.transcript === 'string'
      ? data.results.transcripts[0].transcript.trim()
      : '';

  if (items.length === 0) {
    if (!fullText) {
      throw new Error('Transcribe transcript contained no text');
    }
    const segments = fallbackTextToSegments(
      fullText,
      Math.max(1, fallbackDurationSeconds)
    );
    return {
      source: 'aws',
      languageCode,
      text: clampText(fullText),
      segments,
    };
  }

  const segments: TranscriptSegment[] = [];
  let current: TimedItem[] = [];

  const flush = () => {
    if (current.length === 0) return;
    const first = current[0];
    const last = current[current.length - 1];
    if (!first || !last) return;
    const text = joinItems(current);
    if (text) {
      segments.push({
        start: roundSeconds(first.start),
        end: roundSeconds(last.end),
        text,
      });
    }
    current = [];
  };

  for (const item of items) {
    const previous = current[current.length - 1];
    if (
      previous &&
      (item.start - previous.end > 1.5 || current.length >= 28)
    ) {
      flush();
    }
    current.push(item);
    const trimmed = item.content.trim();
    if (/[.!?]$/.test(trimmed) || item.content === ',' && current.length >= 8) {
      flush();
    }
    if (segments.length >= MAX_TRANSCRIPT_SEGMENTS) break;
  }
  flush();

  const capped = segments.slice(0, MAX_TRANSCRIPT_SEGMENTS);
  const text = fullText || joinItems(items);
  return {
    source: 'aws',
    languageCode,
    text: clampText(text),
    segments: capped,
  };
}

function fallbackTextToSegments(
  text: string,
  durationSeconds: number
): TranscriptSegment[] {
  const sentences = text
    .split(/(?<=[.!?])\s+/)
    .map((part) => part.trim())
    .filter(Boolean);
  const chunks = sentences.length > 0 ? sentences : [text.trim()];
  const capped = chunks.slice(0, MAX_TRANSCRIPT_SEGMENTS);
  const totalChars = capped.reduce((sum, part) => sum + part.length, 0) || 1;
  let cursor = 0;
  return capped.map((part) => {
    const start = (cursor / totalChars) * durationSeconds;
    cursor += part.length;
    const end = (cursor / totalChars) * durationSeconds;
    return {
      start: roundSeconds(start),
      end: roundSeconds(Math.max(start + 0.1, end)),
      text: part,
    };
  });
}

export function mediaFormatFor(fileName: string): MediaFormat {
  const ext = path.extname(fileName).toLowerCase();
  switch (ext) {
    case '.webm':
      return 'webm';
    case '.mov':
    case '.m4a':
      return 'm4a';
    case '.mp3':
      return 'mp3';
    case '.wav':
      return 'wav';
    case '.flac':
      return 'flac';
    case '.ogg':
      return 'ogg';
    case '.mp4':
    case '.m4v':
    default:
      return 'mp4';
  }
}

export interface AwsTranscriberOptions {
  region: string;
  rawBucket: string;
  pollIntervalMs?: number;
  maxPolls?: number;
  client?: TranscribeClient;
  fetchImpl?: typeof fetch;
}

export class AwsTranscriber implements Transcriber {
  private readonly client: TranscribeClient;
  private readonly pollIntervalMs: number;
  private readonly maxPolls: number;
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly options: AwsTranscriberOptions) {
    this.client =
      options.client ?? new TranscribeClient({ region: options.region });
    this.pollIntervalMs = options.pollIntervalMs ?? 3000;
    this.maxPolls = options.maxPolls ?? 100;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async transcribe(input: TranscribeInput): Promise<TranscriptResult> {
    const jobName = `reelguide-${input.guideId}-${Date.now()}`
      .replace(/[^A-Za-z0-9_-]/g, '-')
      .slice(0, 190);

    await this.client.send(
      new StartTranscriptionJobCommand({
        TranscriptionJobName: jobName,
        LanguageCode: input.languageCode as LanguageCode,
        MediaFormat: mediaFormatFor(input.videoFileName || input.s3Key),
        Media: {
          MediaFileUri: `s3://${this.options.rawBucket}/${input.s3Key}`,
        },
      })
    );

    for (let attempt = 0; attempt < this.maxPolls; attempt += 1) {
      const result = await this.client.send(
        new GetTranscriptionJobCommand({
          TranscriptionJobName: jobName,
        })
      );
      const job = result.TranscriptionJob;
      const status = job?.TranscriptionJobStatus;
      if (status === 'COMPLETED') {
        const uri = job?.Transcript?.TranscriptFileUri;
        if (!uri) {
          throw new Error('Transcribe job completed without a transcript URI');
        }
        const response = await this.fetchImpl(uri);
        if (!response.ok) {
          throw new Error(
            `Failed to download transcript (HTTP ${response.status})`
          );
        }
        const payload: unknown = await response.json();
        return parseTranscribeTranscript(
          payload,
          input.languageCode,
          input.durationSeconds
        );
      }
      if (status === 'FAILED') {
        throw new Error(
          `Transcribe job failed: ${job?.FailureReason ?? 'unknown reason'}`
        );
      }
      await sleep(this.pollIntervalMs);
    }

    throw new Error(
      `Transcribe job ${jobName} did not complete after ${this.maxPolls} polls`
    );
  }
}

/** Falls back to a deterministic fixture transcript if AWS Transcribe fails. */
export class FallbackTranscriber implements Transcriber {
  constructor(private readonly primary: Transcriber) {}

  async transcribe(input: TranscribeInput): Promise<TranscriptResult> {
    try {
      return await this.primary.transcribe(input);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'unknown error';
      console.warn(
        `[transcribe] primary provider failed for ${input.guideId}; using fixture fallback (${message})`
      );
      return buildFixtureTranscript(input);
    }
  }
}

export function createTranscriber(
  options: {
    provider: 'aws' | 'fixture';
    region: string;
    rawBucket: string;
    pollIntervalMs?: number;
    maxPolls?: number;
    client?: TranscribeClient;
    fetchImpl?: typeof fetch;
  }
): Transcriber {
  const fixture: Transcriber = {
    async transcribe(input) {
      return buildFixtureTranscript(input);
    },
  };
  if (options.provider === 'fixture') return fixture;
  return new FallbackTranscriber(
    new AwsTranscriber({
      region: options.region,
      rawBucket: options.rawBucket,
      pollIntervalMs: options.pollIntervalMs,
      maxPolls: options.maxPolls,
      client: options.client,
      fetchImpl: options.fetchImpl,
    })
  );
}
