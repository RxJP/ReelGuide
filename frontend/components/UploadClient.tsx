'use client';

import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { ArrowRight, Check, FileVideo, Film, Upload } from 'lucide-react';
import {
  createGuide,
  getErrorMessage,
  presignUpload,
  uploadFileToUrl,
} from '@/lib/api-client';
import type {
  ExtractedVideoFrame,
  GuideTemplate,
  NarrationLanguage,
} from '@/lib/types';
import {
  formatBytes,
  inspectAndExtractVideoFrames,
} from '@/lib/video-utils';
import { EditorialImage } from './EditorialImage';

type AllowedContentType = 'video/mp4' | 'video/quicktime' | 'video/webm';

const ALLOWED_CONTENT_TYPES = new Set<AllowedContentType>([
  'video/mp4',
  'video/quicktime',
  'video/webm',
]);

const MAX_FILE_BYTES = 500 * 1024 * 1024;

const SAMPLE_PRESETS = {
  cooking: {
    url: '/samples/sample-cooking.mp4',
    fileName: 'brioche_cinnamon_rolls.mp4',
    title: 'Brioche Cinnamon Rolls',
    template: 'cookbook' as GuideTemplate,
  },
  leetcode: {
    url: '/samples/sample-leetcode.mp4',
    fileName: 'leetcode_239_sliding_window.mp4',
    title: 'Sliding Window Maximum',
    template: 'leetcode' as GuideTemplate,
  },
  tutorial: {
    url: '/samples/sample-tutorial.mp4',
    fileName: 'watercolor_basics_tutorial.mp4',
    title: 'A Beginner’s Guide to Watercolor Sketching',
    template: 'tutorial' as GuideTemplate,
  },
} as const;

function resolveVideoContentType(file: File): AllowedContentType | null {
  const rawType = file.type.toLowerCase();
  if (ALLOWED_CONTENT_TYPES.has(rawType as AllowedContentType)) {
    return rawType as AllowedContentType;
  }
  const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
  if (ext === 'mp4' || ext === 'm4v') return 'video/mp4';
  if (ext === 'mov') return 'video/quicktime';
  if (ext === 'webm') return 'video/webm';
  return null;
}

interface VideoInfo {
  fileName: string;
  sizeLabel: string;
  durationLabel: string;
  durationSeconds: number;
  resolution: string;
  frames: ExtractedVideoFrame[];
  isSample: boolean;
}

type SubmitPhase = 'idle' | 'uploading' | 'creating';

export function UploadClient() {
  const router = useRouter();
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [template, setTemplate] = useState<GuideTemplate>('cookbook');
  const [language, setLanguage] = useState<NarrationLanguage>('en-US');
  const [guideTitle, setGuideTitle] = useState('The Art of Homemade Ramen');
  const [notes, setNotes] = useState('');
  const [isDragging, setIsDragging] = useState(false);
  const [isInspecting, setIsInspecting] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [videoInfo, setVideoInfo] = useState<VideoInfo | null>(null);
  const [submitPhase, setSubmitPhase] = useState<SubmitPhase>('idle');
  const [uploadPct, setUploadPct] = useState(0);
  const [uploadedBytes, setUploadedBytes] = useState(0);

  const isSubmitting = submitPhase !== 'idle';
  const isBusy = isInspecting || isSubmitting;

  const inspectFile = async (
    file: File,
    options: { autoTitle: boolean; isSample: boolean }
  ) => {
    setUploadError(null);

    const contentType = resolveVideoContentType(file);
    if (!contentType) {
      setUploadError(
        'Unsupported video format. Please choose an MP4, MOV, or WebM file.'
      );
      return;
    }
    if (file.size === 0) {
      setUploadError('That file is empty. Choose a non-empty video.');
      return;
    }
    if (file.size > MAX_FILE_BYTES) {
      setUploadError('File exceeds the 500 MB upload limit.');
      return;
    }

    if (options.autoTitle) {
      const baseNameTitle = file.name
        .replace(/\.[^/.]+$/, '')
        .replace(/[_-]+/g, ' ')
        .replace(/\b\w/g, (c) => c.toUpperCase());
      setGuideTitle(baseNameTitle || 'Uploaded Video Guide');
    }

    const sizeLabel = formatBytes(file.size);
    setSelectedFile(file);
    setSubmitPhase('idle');
    setUploadPct(0);
    setUploadedBytes(0);
    setVideoInfo({
      fileName: file.name,
      sizeLabel,
      durationLabel: 'Reading…',
      durationSeconds: 200,
      resolution: 'Reading…',
      frames: [],
      isSample: options.isSample,
    });

    setIsInspecting(true);
    try {
      const inspected = await inspectAndExtractVideoFrames(file);
      setVideoInfo({
        fileName: file.name,
        sizeLabel,
        durationLabel: inspected.durationFormatted,
        durationSeconds: inspected.durationSeconds,
        resolution: inspected.resolution,
        frames: inspected.frames,
        isSample: options.isSample,
      });
    } catch {
      // The backend probes metadata with ffprobe and extracts the real frames,
      // so a browser codec limitation is not fatal.
      setVideoInfo({
        fileName: file.name,
        sizeLabel,
        durationLabel: '03:20',
        durationSeconds: 200,
        resolution: '1280×720 MP4',
        frames: [],
        isSample: options.isSample,
      });
    } finally {
      setIsInspecting(false);
    }
  };

  const handleVideoFile = async (file: File) => {
    if (isBusy) return;
    await inspectFile(file, { autoTitle: true, isSample: false });
  };

  const handleFileInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file) {
      void handleVideoFile(file);
    }
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    if (isBusy) return;
    const file = e.dataTransfer.files?.[0];
    if (file) {
      void handleVideoFile(file);
    }
  };

  const loadSamplePreset = async (
    preset: 'cooking' | 'leetcode' | 'tutorial'
  ) => {
    if (isBusy) return;
    setUploadError(null);
    const config = SAMPLE_PRESETS[preset];
    try {
      const res = await fetch(config.url);
      if (!res.ok) {
        throw new Error(`Sample clip could not be loaded (${res.status}).`);
      }
      const blob = await res.blob();
      const file = new File([blob], config.fileName, { type: 'video/mp4' });
      setTemplate(config.template);
      setGuideTitle(config.title);
      await inspectFile(file, { autoTitle: false, isSample: true });
    } catch (error) {
      setUploadError(getErrorMessage(error));
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isBusy) return;
    if (!selectedFile || !videoInfo) {
      setUploadError('Choose a video file before starting.');
      return;
    }

    const title = guideTitle.trim();
    if (!title) {
      setUploadError('Add a guide title before starting.');
      return;
    }

    const contentType = resolveVideoContentType(selectedFile);
    if (!contentType) {
      setUploadError(
        'Unsupported video format. Please choose an MP4, MOV, or WebM file.'
      );
      return;
    }

    setUploadError(null);
    setSubmitPhase('uploading');
    setUploadPct(0);
    setUploadedBytes(0);

    try {
      const presign = await presignUpload({
        fileName: selectedFile.name,
        contentType,
        fileSizeBytes: selectedFile.size,
      });

      await uploadFileToUrl(presign.uploadUrl, selectedFile, {
        contentType,
        onProgress: (loaded, total) => {
          setUploadedBytes(loaded);
          setUploadPct(
            Math.min(100, Math.round((loaded / Math.max(1, total)) * 100))
          );
        },
      });

      setUploadPct(100);
      setSubmitPhase('creating');

      const guide = await createGuide({
        guideId: presign.guideId,
        s3Key: presign.s3Key,
        title,
        template,
        language,
        notes: notes.trim() || undefined,
        isPublic: true,
        videoFileName: selectedFile.name,
        videoFileSizeLabel: videoInfo.sizeLabel,
        videoResolution: videoInfo.resolution,
        duration: videoInfo.durationLabel,
        durationSeconds: videoInfo.durationSeconds,
      });

      router.push(`/processing/${guide.id}`);
    } catch (error) {
      setSubmitPhase('idle');
      setUploadPct(0);
      setUploadedBytes(0);
      setUploadError(getErrorMessage(error));
    }
  };

  const displayPct =
    submitPhase === 'uploading'
      ? uploadPct
      : submitPhase === 'creating'
        ? 100
        : 0;
  const loadedLabel = !videoInfo
    ? 'Choose a video to begin'
    : submitPhase === 'uploading'
      ? `${formatBytes(uploadedBytes)} of ${formatBytes(selectedFile?.size ?? 0)}`
      : submitPhase === 'creating'
        ? `${videoInfo.sizeLabel} uploaded · Starting pipeline…`
        : `Ready to upload · ${videoInfo.sizeLabel}`;
  const frames = videoInfo?.frames ?? [];

  return (
    <main className="flex-1 max-w-[1120px] w-full mx-auto px-4 md:px-8 py-8 md:py-16">
      {/* Editorial Page Header */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 pb-8 border-b border-light-outline-variant">
        <div className="flex flex-col gap-2">
          <span className="font-label text-xs font-semibold uppercase tracking-wider text-light-accent-burgundy">
            Studio Desk · New Edition
          </span>
          <h1 className="font-headline text-[30px] leading-[34px] lg:text-[48px] lg:leading-[54px] tracking-[-1px] font-semibold text-light-on-surface text-balance">
            Got a video?{' '}
            <span className="italic">Let&apos;s make something out of it.</span>
          </h1>
        </div>
        <p className="font-body text-[15px] leading-6 text-light-on-surface-variant max-w-sm">
          Drop a narrated cooking clip, coding walkthrough, or general
          tutorial. We transcribe, extract key frames, and typeset your guide.
        </p>
      </div>

      <form onSubmit={handleSubmit} className="mt-8 flex flex-col gap-8">
        {/* Step 01: Dashed Upload Zone */}
        <section aria-labelledby="step-upload" className="flex flex-col gap-4">
          <div className="flex items-baseline gap-2">
            <span className="font-headline text-2xl font-semibold text-light-accent-orange tabular-nums">
              01
            </span>
            <h2
              id="step-upload"
              className="font-headline text-2xl font-semibold text-light-on-surface"
            >
              Upload your video
            </h2>
          </div>

          <div
            onDragOver={(e) => {
              e.preventDefault();
              if (!isBusy) setIsDragging(true);
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={handleDrop}
            className={`border-2 border-dashed rounded-lg p-8 flex flex-col items-center text-center gap-4 transition-colors duration-150 ${
              isDragging
                ? 'border-light-accent-orange bg-light-surface-butter/40'
                : 'border-light-primary bg-light-surface-container-low'
            }`}
          >
            <input
              ref={fileInputRef}
              type="file"
              accept="video/mp4,video/quicktime,video/webm"
              onChange={handleFileInputChange}
              className="sr-only"
              aria-label="Choose video file"
            />

            <div className="w-12 h-12 rounded-sm bg-light-surface-butter border border-light-primary flex items-center justify-center text-light-on-surface-butter">
              <Film className="w-6 h-6" aria-hidden="true" />
            </div>

            <div className="flex flex-col gap-1">
              <p className="font-headline text-xl font-semibold text-light-on-surface">
                Drag and drop your narrated video here
              </p>
              <p className="font-body text-[15px] text-light-on-surface-variant">
                Supports MP4, MOV, and WebM · Max file size 500 MB · Up to 45
                minutes
              </p>
            </div>

            <div className="flex flex-wrap items-center justify-center gap-3">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={isBusy}
                className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-sm bg-light-primary text-light-on-primary border border-light-primary hover:bg-light-accent-burgundy hover:border-light-accent-burgundy transition-colors duration-150 cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-60 disabled:cursor-not-allowed"
              >
                <Upload className="w-4 h-4" aria-hidden="true" />
                <span className="font-label text-sm font-semibold">
                  {isInspecting ? 'Reading video frames...' : 'Select video'}
                </span>
              </button>

              <button
                type="button"
                onClick={() => void loadSamplePreset('cooking')}
                disabled={isBusy}
                className="inline-flex items-center justify-center px-4 py-2.5 rounded-sm bg-light-surface text-light-on-surface border border-light-outline-variant hover:border-light-primary font-label text-xs font-semibold transition-colors duration-150 cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-60 disabled:cursor-not-allowed"
              >
                Try sample cooking clip
              </button>

              <button
                type="button"
                onClick={() => void loadSamplePreset('leetcode')}
                disabled={isBusy}
                className="inline-flex items-center justify-center px-4 py-2.5 rounded-sm bg-light-surface text-light-on-surface border border-light-outline-variant hover:border-light-primary font-label text-xs font-semibold transition-colors duration-150 cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-60 disabled:cursor-not-allowed"
              >
                Try sample LeetCode clip
              </button>

              <button
                type="button"
                onClick={() => void loadSamplePreset('tutorial')}
                disabled={isBusy}
                className="inline-flex items-center justify-center px-4 py-2.5 rounded-sm bg-light-surface text-light-on-surface border border-light-outline-variant hover:border-light-primary font-label text-xs font-semibold transition-colors duration-150 cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-60 disabled:cursor-not-allowed"
              >
                Try sample tutorial clip
              </button>
            </div>

            {uploadError ? (
              <p
                role="alert"
                className="font-body text-sm text-light-error bg-light-error-container border border-light-error px-3 py-1.5 rounded-sm"
              >
                {uploadError}
              </p>
            ) : null}

            {/* Upload Progress Bar */}
            <div className="w-full max-w-lg mt-2 bg-light-surface border border-light-outline-variant rounded-sm p-4 text-left">
              <div className="flex items-center justify-between gap-2 mb-2">
                <div className="flex items-center gap-2 min-w-0">
                  <FileVideo
                    className="w-4 h-4 text-light-accent-burgundy shrink-0"
                    aria-hidden="true"
                  />
                  <span className="font-label text-sm font-semibold text-light-on-surface truncate">
                    {videoInfo?.fileName ?? 'No video selected'}
                  </span>
                </div>
                <span className="font-mono text-xs font-medium text-light-on-surface-variant tabular-nums shrink-0">
                  {displayPct}%
                </span>
              </div>
              <div className="w-full h-2.5 bg-light-surface-container rounded-sm border border-light-outline-variant overflow-hidden">
                <div
                  className="h-full bg-light-accent-orange transition-all duration-300"
                  style={{ width: `${displayPct}%` }}
                />
              </div>
              <div className="flex items-center justify-between mt-1.5 gap-2">
                <span className="font-mono text-xs text-light-on-surface-variant tabular-nums truncate">
                  {loadedLabel}
                </span>
                <span className="font-mono text-xs text-light-on-surface-variant tabular-nums shrink-0">
                  {videoInfo
                    ? `${videoInfo.durationLabel} duration`
                    : 'Select a file to begin'}
                </span>
              </div>

              {frames.length > 0 ? (
                <div className="mt-3 pt-3 border-t border-light-outline-variant">
                  <span className="font-label text-xs font-semibold uppercase tracking-wider text-light-on-surface-variant block mb-2">
                    Extracted Keyframes Preview
                  </span>
                  <div className="grid grid-cols-4 gap-2">
                    {frames.map((frame, idx) => (
                      <div
                        key={`${frame.time}-${idx}`}
                        className="border border-light-outline-variant rounded-sm overflow-hidden bg-light-surface-container-low"
                      >
                        <div className="aspect-video overflow-hidden">
                          <EditorialImage
                            src={frame.dataUrl}
                            alt={`Keyframe at ${frame.time}`}
                            className="w-full h-full object-cover"
                          />
                        </div>
                        <span className="block px-1.5 py-0.5 font-mono text-[11px] text-light-on-surface-variant tabular-nums">
                          {frame.time}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              ) : null}
            </div>

            {/* Guide Title & Optional Notes */}
            <div className="w-full max-w-lg grid grid-cols-1 gap-3 text-left mt-1">
              <div>
                <label
                  htmlFor="guide-title-input"
                  className="block font-label text-xs font-semibold uppercase tracking-wider text-light-on-surface-variant mb-1"
                >
                  Guide Title
                </label>
                <input
                  id="guide-title-input"
                  type="text"
                  value={guideTitle}
                  maxLength={200}
                  disabled={isSubmitting}
                  onChange={(e) => setGuideTitle(e.target.value)}
                  placeholder="e.g. Crispy Sourdough Focaccia, Binary Search, or Watercolor Basics"
                  className="w-full px-3.5 py-2 rounded-sm bg-light-surface border border-light-outline-variant focus:border-light-primary text-light-on-surface font-body text-[15px] disabled:opacity-60"
                />
              </div>
              <div>
                <label
                  htmlFor="guide-notes-input"
                  className="block font-label text-xs font-semibold uppercase tracking-wider text-light-on-surface-variant mb-1"
                >
                  Optional Context / Summary Note
                </label>
                <input
                  id="guide-notes-input"
                  type="text"
                  value={notes}
                  maxLength={5000}
                  disabled={isSubmitting}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Add an editorial subtitle or key takeaway (optional)"
                  className="w-full px-3.5 py-2 rounded-sm bg-light-surface border border-light-outline-variant focus:border-light-primary text-light-on-surface font-body text-[15px] disabled:opacity-60"
                />
              </div>
            </div>
          </div>
        </section>

        {/* Step 02: Template Selection */}
        <section aria-labelledby="step-template" className="flex flex-col gap-4">
          <div className="flex items-baseline gap-2">
            <span className="font-headline text-2xl font-semibold text-light-accent-orange tabular-nums">
              02
            </span>
            <h2
              id="step-template"
              className="font-headline text-2xl font-semibold text-light-on-surface"
            >
              Choose a guide template
            </h2>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {/* Cookbook Template Card */}
            <label
              className={`cursor-pointer group block rounded-lg overflow-hidden transition-colors duration-150 ${
                template === 'cookbook'
                  ? 'bg-light-surface-butter border-2 border-light-primary'
                  : 'bg-light-surface-container-low border border-light-outline-variant hover:border-light-primary'
              }`}
            >
              <input
                type="radio"
                name="template"
                value="cookbook"
                checked={template === 'cookbook'}
                disabled={isSubmitting}
                onChange={() => setTemplate('cookbook')}
                className="sr-only"
              />
              <div
                className={`aspect-[16/9] overflow-hidden border-b ${
                  template === 'cookbook'
                    ? 'border-light-primary'
                    : 'border-light-outline-variant'
                }`}
              >
                <EditorialImage
                  src="/images/croissant_pastry.jpg"
                  alt="Freshly baked croissants on a bakery rack"
                  fallbackTitle="Cookbook Template"
                  className="w-full h-full object-cover group-hover:scale-[1.03] transition-transform duration-300"
                />
              </div>
              <div className="p-6 flex items-start justify-between gap-4">
                <div className="flex flex-col gap-1">
                  <div className="flex items-center gap-2">
                    <span className="px-2.5 py-0.5 rounded-sm bg-light-surface-butter text-light-on-surface-butter border border-light-primary font-label text-xs font-semibold uppercase tracking-wider">
                      Cookbook
                    </span>
                  </div>
                  <p className="font-headline text-2xl leading-[30px] font-semibold text-light-on-surface-butter mt-1">
                    From video to recipe. Ingredients, instructions, tips, and
                    all.
                  </p>
                </div>
                <span
                  className={`w-6 h-6 rounded-sm flex items-center justify-center shrink-0 mt-1 ${
                    template === 'cookbook'
                      ? 'bg-light-primary text-light-on-primary'
                      : 'bg-light-surface border border-light-outline-variant text-transparent'
                  }`}
                >
                  <Check className="w-4 h-4" aria-hidden="true" />
                </span>
              </div>
            </label>

            {/* LeetCode Template Card */}
            <label
              className={`cursor-pointer group block rounded-lg overflow-hidden transition-colors duration-150 ${
                template === 'leetcode'
                  ? 'bg-light-surface-butter border-2 border-light-primary'
                  : 'bg-light-surface-container-low border border-light-outline-variant hover:border-light-primary'
              }`}
            >
              <input
                type="radio"
                name="template"
                value="leetcode"
                checked={template === 'leetcode'}
                disabled={isSubmitting}
                onChange={() => setTemplate('leetcode')}
                className="sr-only"
              />
              <div
                className={`aspect-[16/9] overflow-hidden border-b ${
                  template === 'leetcode'
                    ? 'border-light-primary'
                    : 'border-light-outline-variant'
                }`}
              >
                <EditorialImage
                  src="/images/coding_binary_search.jpg"
                  alt="Mechanical keyboard and programming diagram on monitor"
                  fallbackTitle="LeetCode Template"
                  className="w-full h-full object-cover group-hover:scale-[1.03] transition-transform duration-300"
                />
              </div>
              <div className="p-6 flex items-start justify-between gap-4">
                <div className="flex flex-col gap-1">
                  <div className="flex items-center gap-2">
                    <span className="px-2.5 py-0.5 rounded-sm bg-light-accent-olive text-light-on-accent-olive font-label text-xs font-semibold uppercase tracking-wider">
                      LeetCode
                    </span>
                  </div>
                  <p className="font-headline text-2xl leading-[30px] font-semibold text-light-on-surface mt-1">
                    From walkthrough to understanding. Approaches, code, and
                    complexity.
                  </p>
                </div>
                <span
                  className={`w-6 h-6 rounded-sm flex items-center justify-center shrink-0 mt-1 ${
                    template === 'leetcode'
                      ? 'bg-light-primary text-light-on-primary'
                      : 'bg-light-surface border border-light-outline-variant text-transparent'
                  }`}
                >
                  <Check className="w-4 h-4" aria-hidden="true" />
                </span>
              </div>
            </label>

            {/* General Tutorial Template Card */}
            <label
              className={`cursor-pointer group block rounded-lg overflow-hidden transition-colors duration-150 ${
                template === 'tutorial'
                  ? 'bg-light-accent-pink border-2 border-light-primary'
                  : 'bg-light-surface-container-low border border-light-outline-variant hover:border-light-primary'
              }`}
            >
              <input
                type="radio"
                name="template"
                value="tutorial"
                checked={template === 'tutorial'}
                disabled={isSubmitting}
                onChange={() => setTemplate('tutorial')}
                className="sr-only"
              />
              <div
                className={`aspect-[16/9] overflow-hidden border-b ${
                  template === 'tutorial'
                    ? 'border-light-primary'
                    : 'border-light-outline-variant'
                }`}
              >
                <EditorialImage
                  src="/images/general_tutorial.jpg"
                  alt="Warm desk with an open notebook, pencil, tea, and small plant"
                  fallbackTitle="General Tutorial Template"
                  className="w-full h-full object-cover group-hover:scale-[1.03] transition-transform duration-300"
                />
              </div>
              <div className="p-6 flex items-start justify-between gap-4">
                <div className="flex flex-col gap-1">
                  <div className="flex items-center gap-2">
                    <span className="px-2.5 py-0.5 rounded-sm bg-light-primary text-light-on-primary font-label text-xs font-semibold uppercase tracking-wider">
                      General
                    </span>
                  </div>
                  <p
                    className={`font-headline text-2xl leading-[30px] font-semibold mt-1 ${
                      template === 'tutorial'
                        ? 'text-light-on-accent-pink'
                        : 'text-light-on-surface'
                    }`}
                  >
                    From demonstration to practical skill. Takeaways, steps,
                    and tips.
                  </p>
                </div>
                <span
                  className={`w-6 h-6 rounded-sm flex items-center justify-center shrink-0 mt-1 ${
                    template === 'tutorial'
                      ? 'bg-light-primary text-light-on-primary'
                      : 'bg-light-surface border border-light-outline-variant text-transparent'
                  }`}
                >
                  <Check className="w-4 h-4" aria-hidden="true" />
                </span>
              </div>
            </label>
          </div>
        </section>

        {/* Step 03: Spoken Language & Submit */}
        <section
          aria-labelledby="step-language"
          className="flex flex-col md:flex-row md:items-end justify-between gap-6 pt-6 border-t border-light-outline-variant"
        >
          <div className="flex flex-col gap-4">
            <div className="flex items-baseline gap-2">
              <span className="font-headline text-2xl font-semibold text-light-accent-orange tabular-nums">
                03
              </span>
              <h2
                id="step-language"
                className="font-headline text-2xl font-semibold text-light-on-surface"
              >
                Narration language
              </h2>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {(
                [
                  { value: 'en-US', label: 'English (US)' },
                  { value: 'en-IN', label: 'English (India)' },
                  { value: 'hi-IN', label: 'Hindi (India)' },
                ] as const
              ).map((option) => {
                const selected = language === option.value;
                return (
                  <label key={option.value} className="cursor-pointer">
                    <input
                      type="radio"
                      name="language"
                      value={option.value}
                      checked={selected}
                      disabled={isSubmitting}
                      onChange={() => setLanguage(option.value)}
                      className="sr-only"
                    />
                    <span
                      className={`inline-flex items-center px-4 py-2 rounded-sm font-label text-sm font-semibold border transition-colors duration-150 whitespace-nowrap shrink-0 ${
                        selected
                          ? 'bg-light-primary text-light-on-primary border-light-primary'
                          : 'bg-light-surface text-light-on-surface border-light-outline-variant hover:border-light-primary'
                      }`}
                    >
                      {option.label}
                    </span>
                  </label>
                );
              })}
            </div>
          </div>

          <button
            type="submit"
            disabled={!selectedFile || isBusy}
            className="inline-flex items-center justify-center gap-2 px-7 py-3.5 rounded-sm bg-light-accent-orange text-light-on-accent-orange border border-light-primary hover:bg-light-surface-butter hover:text-light-on-surface-butter transition-colors duration-150 cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-60 disabled:cursor-not-allowed"
          >
            <span className="font-label text-sm font-semibold">
              {submitPhase === 'uploading'
                ? `Uploading ${uploadPct}%…`
                : submitPhase === 'creating'
                  ? 'Starting pipeline…'
                  : 'Start Building Guide'}
            </span>
            <ArrowRight className="w-4 h-4" aria-hidden="true" />
          </button>
        </section>
      </form>
    </main>
  );
}
