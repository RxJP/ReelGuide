import { execFile } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  statSync,
} from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { formatSecondsToMMSS } from '../utils.js';

const execFileAsync = promisify(execFile);

export interface FramePlanItem {
  index: number;
  seconds: number;
  time: string;
}

export function planFrames(durationSeconds: number): FramePlanItem[] {
  const duration = Math.max(1, durationSeconds);
  const fractions = [0.12, 0.36, 0.62, 0.85];
  return fractions.map((fraction, index) => {
    const raw = duration * fraction;
    const clamped = Math.max(
      0,
      Math.min(Math.max(0, duration - 0.2), raw)
    );
    const seconds = Math.round(clamped * 100) / 100;
    return {
      index,
      seconds,
      time: formatSecondsToMMSS(Math.floor(seconds)),
    };
  });
}

export interface ExtractFrameInput {
  videoPath: string;
  outputPath: string;
  seconds: number;
  fallbackJpegPath: string;
}

async function runFfmpeg(args: string[]): Promise<void> {
  await execFileAsync('ffmpeg', args, {
    timeout: 20_000,
    maxBuffer: 4 * 1024 * 1024,
  });
}

function isValidOutput(outputPath: string): boolean {
  try {
    return existsSync(outputPath) && statSync(outputPath).size > 0;
  } catch {
    return false;
  }
}

export async function extractFrameJpeg(
  input: ExtractFrameInput
): Promise<void> {
  mkdirSync(path.dirname(input.outputPath), { recursive: true });

  if (existsSync(input.videoPath)) {
    const baseArgs = ['-y', '-loglevel', 'error'];
    const outputArgs = [
      '-frames:v',
      '1',
      '-vf',
      'scale=640:-2:force_original_aspect_ratio=decrease',
      '-q:v',
      '4',
      input.outputPath,
    ];

    // 1. Fast seek before -i.
    try {
      await runFfmpeg([
        ...baseArgs,
        '-ss',
        String(input.seconds),
        '-i',
        input.videoPath,
        ...outputArgs,
      ]);
    } catch {
      // Fall through to accurate seek.
    }

    // 2. Accurate seek after -i.
    if (!isValidOutput(input.outputPath)) {
      try {
        await runFfmpeg([
          ...baseArgs,
          '-i',
          input.videoPath,
          '-ss',
          String(input.seconds),
          ...outputArgs,
        ]);
      } catch {
        // Fall through to first frame.
      }
    }

    // 3. First frame.
    if (!isValidOutput(input.outputPath)) {
      try {
        await runFfmpeg([
          ...baseArgs,
          '-i',
          input.videoPath,
          '-frames:v',
          '1',
          '-vf',
          'scale=640:-2:force_original_aspect_ratio=decrease',
          '-q:v',
          '4',
          input.outputPath,
        ]);
      } catch {
        // Fall through to placeholder.
      }
    }
  }

  if (!isValidOutput(input.outputPath)) {
    copyFileSync(input.fallbackJpegPath, input.outputPath);
  }
}
