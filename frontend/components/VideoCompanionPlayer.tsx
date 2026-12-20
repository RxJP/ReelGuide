'use client';

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Pause, Play } from 'lucide-react';
import { getSessionVideoUrl } from '@/lib/guide-store';
import { formatSecondsToMMSS } from '@/lib/video-utils';
import { EditorialImage } from './EditorialImage';

export interface CompanionSeekTarget {
  seekSeconds: number;
  seekTime: string;
  frameUrl: string;
  progressPct: number;
  chapter?: string;
}

interface VideoCompanionPlayerProps {
  guideId: string;
  /** Playable video URL from the backend / presigned S3 assets. */
  videoUrl?: string;
  title: string;
  duration: string;
  durationSeconds: number;
  variant: 'cookbook' | 'leetcode' | 'tutorial';
  activeTarget: CompanionSeekTarget;
  seekNonce: number;
}

const emptySubscribe = () => () => {};

export function VideoCompanionPlayer({
  guideId,
  videoUrl,
  title,
  duration,
  durationSeconds,
  variant,
  activeTarget,
  seekNonce,
}: VideoCompanionPlayerProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const localVideoUrl = useSyncExternalStore(
    emptySubscribe,
    () => getSessionVideoUrl(guideId),
    () => undefined
  );
  const [failedSrc, setFailedSrc] = useState<string | null>(null);

  // Prefer the persisted backend/CDN video URL, fall back to any session
  // object URL, and skip any source that previously failed to load.
  const candidates = [videoUrl, localVideoUrl].filter(
    (url): url is string => Boolean(url)
  );
  const videoSrc = candidates.find((url) => url !== failedSrc);

  const [isPlaying, setIsPlaying] = useState(false);
  const [playbackState, setPlaybackState] = useState<{
    nonce: number;
    seconds: number;
    pct: number;
  } | null>(null);

  // Use playbackState only when it belongs to the latest seekNonce
  const currentSeconds =
    playbackState && playbackState.nonce === seekNonce
      ? playbackState.seconds
      : activeTarget.seekSeconds;
  const progressPct =
    playbackState && playbackState.nonce === seekNonce
      ? playbackState.pct
      : activeTarget.progressPct;
  const displayFrame = activeTarget.frameUrl;

  // Sync external <video> DOM element when user clicks an ingredient or "WATCH THIS MOMENT" trigger
  useEffect(() => {
    if (!videoSrc || !videoRef.current) return;
    videoRef.current.currentTime = activeTarget.seekSeconds;
    if (seekNonce > 0) {
      videoRef.current.play().catch(() => {});
    }
  }, [activeTarget.seekSeconds, seekNonce, videoSrc]);

  // Simulated timer only when no playable video source is available
  useEffect(() => {
    if (!isPlaying || videoSrc) return;
    const timer = window.setInterval(() => {
      setPlaybackState((prev) => {
        const baseSeconds =
          prev && prev.nonce === seekNonce
            ? prev.seconds
            : activeTarget.seekSeconds;
        const next = baseSeconds + 1;
        if (next >= durationSeconds) {
          setIsPlaying(false);
          return { nonce: seekNonce, seconds: durationSeconds, pct: 100 };
        }
        const pct = Math.min(
          100,
          Math.max(2, Math.round((next / Math.max(1, durationSeconds)) * 100))
        );
        return { nonce: seekNonce, seconds: next, pct };
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [
    isPlaying,
    videoSrc,
    durationSeconds,
    seekNonce,
    activeTarget.seekSeconds,
  ]);

  const seekTo = (seconds: number) => {
    const clamped = Math.min(durationSeconds, Math.max(0, seconds));
    const pct = Math.min(
      100,
      Math.max(0, Math.round((clamped / Math.max(1, durationSeconds)) * 100))
    );
    setPlaybackState({ nonce: seekNonce, seconds: clamped, pct });
    if (videoSrc && videoRef.current) {
      videoRef.current.currentTime = clamped;
    }
  };

  const handleTogglePlay = () => {
    if (videoSrc && videoRef.current) {
      if (videoRef.current.paused) {
        videoRef.current.play().catch(() => {});
        setIsPlaying(true);
      } else {
        videoRef.current.pause();
        setIsPlaying(false);
      }
    } else {
      setIsPlaying((prev) => !prev);
    }
  };

  const handleScrub = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const ratio = Math.min(
      1,
      Math.max(0, (e.clientX - rect.left) / Math.max(1, rect.width))
    );
    seekTo(Math.round(ratio * durationSeconds));
  };

  const accentBtnClass =
    variant === 'cookbook'
      ? 'bg-light-surface-butter text-light-on-surface-butter border border-light-primary'
      : variant === 'tutorial'
        ? 'bg-light-accent-pink text-light-on-accent-pink border border-light-primary'
        : 'bg-light-accent-olive text-light-on-accent-olive';

  const progressFillClass =
    variant === 'cookbook'
      ? 'bg-light-accent-orange'
      : variant === 'tutorial'
        ? 'bg-light-accent-pink'
        : 'bg-light-accent-olive';

  const timeBadgeClass =
    variant === 'cookbook'
      ? 'bg-light-accent-orange text-light-on-accent-orange border-light-on-accent-orange'
      : variant === 'tutorial'
        ? 'bg-light-accent-pink text-light-on-accent-pink border-light-primary'
        : 'bg-light-accent-olive text-light-on-accent-olive border-light-on-accent-olive';

  const companionLabel =
    variant === 'cookbook'
      ? 'Video Companion'
      : variant === 'tutorial'
        ? 'Tutorial Companion'
        : 'LeetCode Companion';

  return (
    <div className="bg-light-primary text-light-on-primary border border-light-primary rounded-lg overflow-hidden">
      {variant !== 'leetcode' ? (
        <div className="px-4 py-2 border-b border-light-outline flex items-center justify-between gap-2">
          <span
            className={`font-label text-xs font-semibold uppercase tracking-wider ${
              variant === 'tutorial'
                ? 'text-light-accent-pink'
                : 'text-light-surface-butter'
            }`}
          >
            {companionLabel}
          </span>
          <span className="font-mono text-xs font-medium text-light-outline-variant truncate">
            {activeTarget.chapter || '01 · Overview'}
          </span>
        </div>
      ) : null}

      <div className="relative aspect-video bg-light-primary overflow-hidden border-b border-light-outline">
        {videoSrc ? (
          <video
            ref={videoRef}
            src={videoSrc}
            poster={displayFrame}
            preload="metadata"
            playsInline
            onPlay={() => setIsPlaying(true)}
            onPause={() => setIsPlaying(false)}
            onError={() => {
              setFailedSrc(videoSrc);
              setIsPlaying(false);
            }}
            onTimeUpdate={() => {
              if (!videoRef.current) return;
              const sec = Math.floor(videoRef.current.currentTime);
              const pct = Math.min(
                100,
                Math.round((sec / Math.max(1, durationSeconds)) * 100)
              );
              setPlaybackState({ nonce: seekNonce, seconds: sec, pct });
            }}
            onEnded={() => setIsPlaying(false)}
            className="w-full h-full object-cover"
          />
        ) : (
          <EditorialImage
            src={displayFrame}
            alt={`Companion video frame from ${title}`}
            fallbackTitle={title}
            className="w-full h-full object-cover"
          />
        )}
        <div
          className={`absolute bottom-3 left-3 px-2.5 py-1 rounded-sm border font-mono text-xs font-medium tabular-nums ${timeBadgeClass}`}
        >
          <span>{formatSecondsToMMSS(currentSeconds)}</span> / {duration}
        </div>
      </div>

      <div className="p-4 flex flex-col gap-2">
        <div className="flex items-center gap-4">
          <button
            type="button"
            onClick={handleTogglePlay}
            aria-label={
              isPlaying ? 'Pause companion video' : 'Play companion video'
            }
            className={`w-9 h-9 rounded-sm ${accentBtnClass} flex items-center justify-center shrink-0 hover:bg-light-surface-butter hover:text-light-on-surface-butter transition-colors duration-150 cursor-pointer`}
          >
            {isPlaying ? (
              <Pause className="w-4 h-4" aria-hidden="true" />
            ) : (
              <Play className="w-4 h-4" aria-hidden="true" />
            )}
          </button>

          <div
            role="slider"
            tabIndex={0}
            aria-label="Video playback progress"
            aria-valuemin={0}
            aria-valuemax={durationSeconds}
            aria-valuenow={currentSeconds}
            onClick={handleScrub}
            onKeyDown={(e) => {
              if (e.key === 'ArrowRight') {
                e.preventDefault();
                seekTo(currentSeconds + 10);
              } else if (e.key === 'ArrowLeft') {
                e.preventDefault();
                seekTo(currentSeconds - 10);
              }
            }}
            className="flex-1 h-2.5 bg-light-surface-container rounded-sm overflow-hidden cursor-pointer"
          >
            <div
              className={`h-full ${progressFillClass} transition-all duration-300`}
              style={{ width: `${progressPct}%` }}
            />
          </div>

          <span className="font-mono text-xs font-medium text-light-outline-variant tabular-nums">
            {duration}
          </span>
        </div>

        {variant === 'cookbook' ? (
          <p className="font-body text-[15px] text-light-outline-variant pt-2 border-t border-light-outline">
            Click any ingredient or{' '}
            <span className="text-light-surface-butter font-medium">
              Watch this moment
            </span>{' '}
            link to jump here.
          </p>
        ) : variant === 'tutorial' ? (
          <div className="pt-2 border-t border-light-outline flex flex-col gap-1.5">
            <div className="flex items-center gap-2 min-w-0">
              <span className="px-2 py-0.5 rounded-sm bg-light-accent-pink text-light-on-accent-pink font-label text-xs font-semibold uppercase tracking-wider shrink-0">
                General
              </span>
              <span className="font-body text-[15px] text-light-on-primary truncate">
                {title}
              </span>
            </div>
            <p className="font-body text-sm text-light-outline-variant">
              Click any step or timestamp to jump to its frame.
            </p>
          </div>
        ) : (
          <div className="pt-2 border-t border-light-outline flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <span className="px-2 py-0.5 rounded-sm bg-light-accent-olive text-light-on-accent-olive font-label text-xs font-semibold uppercase tracking-wider shrink-0">
                LeetCode
              </span>
              <span className="font-body text-[15px] text-light-on-primary truncate">
                {title}
              </span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
