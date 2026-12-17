import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export interface VideoMetadata {
  durationSeconds: number;
  width?: number;
  height?: number;
}

export async function probeVideoMetadata(
  filePath: string
): Promise<VideoMetadata | null> {
  try {
    const { stdout } = await execFileAsync(
      process.env.FFPROBE_PATH || 'ffprobe',
      [
        '-v',
        'error',
        '-print_format',
        'json',
        '-show_format',
        '-show_streams',
        filePath,
      ],
      { timeout: 15_000, maxBuffer: 4 * 1024 * 1024 }
    );
    const parsed = JSON.parse(stdout) as {
      format?: { duration?: string };
      streams?: Array<{
        codec_type?: string;
        width?: number;
        height?: number;
        duration?: string;
      }>;
    };
    const videoStream = parsed.streams?.find(
      (stream) => stream.codec_type === 'video'
    );
    const durationRaw = parsed.format?.duration ?? videoStream?.duration;
    const parsedDuration = durationRaw ? Number(durationRaw) : Number.NaN;
    if (!Number.isFinite(parsedDuration) || parsedDuration <= 0) {
      return null;
    }
    return {
      durationSeconds: Math.max(1, Math.round(parsedDuration)),
      width: videoStream?.width,
      height: videoStream?.height,
    };
  } catch {
    return null;
  }
}
