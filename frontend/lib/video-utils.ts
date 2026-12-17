import type { ExtractedVideoFrame } from './types';

export function formatSecondsToMMSS(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) {
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  }
  return `${Math.round(bytes / (1024 * 1024))} MB`;
}

export interface VideoInspectionResult {
  durationSeconds: number;
  durationFormatted: string;
  resolution: string;
  frames: ExtractedVideoFrame[];
  coverImage: string;
}

/**
 * Inspects a user-selected video file in the browser using HTML5 <video> +
 * <canvas> to read client-side metadata and preview keyframes. The backend
 * independently probes the uploaded file with ffprobe and extracts the
 * frames used by the finished guide.
 */
export async function inspectAndExtractVideoFrames(
  file: File
): Promise<VideoInspectionResult> {
  const objectUrl = URL.createObjectURL(file);
  const video = document.createElement('video');
  video.preload = 'metadata';
  video.muted = true;
  video.playsInline = true;
  video.src = objectUrl;

  try {
    await new Promise<void>((resolve, reject) => {
      const timeout = window.setTimeout(() => {
        reject(new Error('Timed out reading video metadata.'));
      }, 8000);

      video.onloadedmetadata = () => {
        window.clearTimeout(timeout);
        resolve();
      };
      video.onerror = () => {
        window.clearTimeout(timeout);
        reject(new Error('Unsupported video format in this browser.'));
      };
    });

    const durationSeconds =
      Number.isFinite(video.duration) && video.duration > 0
        ? Math.round(video.duration)
        : 90;
    const width = video.videoWidth || 1280;
    const height = video.videoHeight || 720;
    const ext = file.name.split('.').pop()?.toUpperCase() || 'MP4';
    const resolution = `${width}×${height} ${ext}`;

    const targetFractions = [0.12, 0.36, 0.62, 0.85];
    const frames: ExtractedVideoFrame[] = [];

    const canvas = document.createElement('canvas');
    const targetWidth = 640;
    const targetHeight = Math.max(
      360,
      Math.round((height / width) * targetWidth) || 360
    );
    canvas.width = targetWidth;
    canvas.height = targetHeight;
    const ctx = canvas.getContext('2d');

    for (const fraction of targetFractions) {
      const seekSec = Math.max(
        0.2,
        Math.min(durationSeconds - 0.2, durationSeconds * fraction)
      );
      try {
        await new Promise<void>((resolve) => {
          const fallbackTimer = window.setTimeout(resolve, 1500);
          video.onseeked = () => {
            window.clearTimeout(fallbackTimer);
            resolve();
          };
          video.currentTime = seekSec;
        });
        if (ctx) {
          ctx.drawImage(video, 0, 0, targetWidth, targetHeight);
          const dataUrl = canvas.toDataURL('image/jpeg', 0.78);
          frames.push({
            time: formatSecondsToMMSS(seekSec),
            seconds: Math.round(seekSec),
            dataUrl,
          });
        }
      } catch {
        // Skip frame if browser codec fails to seek.
      }
    }

    return {
      durationSeconds,
      durationFormatted: formatSecondsToMMSS(durationSeconds),
      resolution,
      frames,
      coverImage: frames[0]?.dataUrl || '',
    };
  } finally {
    video.onloadedmetadata = null;
    video.onerror = null;
    video.onseeked = null;
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(objectUrl);
  }
}
