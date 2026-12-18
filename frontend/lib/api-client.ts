import { getAuthToken } from './auth';
import type {
  CreateGuidePayload,
  ExploreCategoryFilter,
  GuideFilterGroup,
  GuideListResponse,
  GuideRecord,
  PresignUploadPayload,
  PresignUploadResponse,
  RetryGuideResponse,
  VisibilityResponse,
} from './types';

export function getApiBaseUrl(): string {
  return (
    process.env.NEXT_PUBLIC_API_BASE_URL?.trim() || 'http://localhost:3001'
  ).replace(/\/+$/, '');
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(
    status: number,
    code: string,
    message: string,
    details?: unknown
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  return 'Something went wrong. Please try again.';
}

function parseErrorEnvelope(
  status: number,
  rawBody: string,
  fallbackMessage: string
): ApiError {
  try {
    const parsed = JSON.parse(rawBody) as {
      error?: { code?: unknown; message?: unknown; details?: unknown };
    };
    const code =
      typeof parsed.error?.code === 'string'
        ? parsed.error.code
        : `HTTP_${status}`;
    const message =
      typeof parsed.error?.message === 'string'
        ? parsed.error.message
        : fallbackMessage;
    return new ApiError(status, code, message, parsed.error?.details);
  } catch {
    return new ApiError(
      status,
      `HTTP_${status}`,
      rawBody.trim() || fallbackMessage
    );
  }
}

interface RequestOptions {
  method?: string;
  body?: unknown;
  signal?: AbortSignal;
  auth?: boolean;
}

async function request<T>(
  path: string,
  options: RequestOptions = {}
): Promise<T> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
  };

  if (options.auth !== false) {
    const token = await getAuthToken();
    if (token) headers.Authorization = `Bearer ${token}`;
  }

  let body: string | undefined;
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(options.body);
  }

  let res: Response;
  try {
    res = await fetch(`${getApiBaseUrl()}${path}`, {
      method: options.method ?? 'GET',
      headers,
      body,
      signal: options.signal,
      cache: 'no-store',
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') {
      throw error;
    }
    throw new ApiError(
      0,
      'NETWORK_ERROR',
      'Unable to reach the ReelGuide API. Is the backend running?'
    );
  }

  if (res.status === 204) {
    return undefined as T;
  }

  const text = await res.text();
  if (!res.ok) {
    throw parseErrorEnvelope(res.status, text, `Request failed (${res.status})`);
  }

  if (!text) return undefined as T;
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new ApiError(
      res.status,
      'INVALID_RESPONSE',
      'The server returned an unreadable response.'
    );
  }
}

export function presignUpload(
  payload: PresignUploadPayload
): Promise<PresignUploadResponse> {
  return request<PresignUploadResponse>('/api/uploads/presign', {
    method: 'POST',
    body: payload,
  });
}

export interface UploadToUrlOptions {
  contentType: string;
  onProgress?: (loaded: number, total: number) => void;
  signal?: AbortSignal;
}

/**
 * PUTs a file directly to a presigned upload URL using XMLHttpRequest so the
 * progress bar reflects real transferred bytes.
 */
export function uploadFileToUrl(
  uploadUrl: string,
  file: File,
  options: UploadToUrlOptions
): Promise<void> {
  return new Promise((resolve, reject) => {
    if (options.signal?.aborted) {
      reject(new DOMException('Upload aborted', 'AbortError'));
      return;
    }

    const xhr = new XMLHttpRequest();
    xhr.open('PUT', uploadUrl, true);
    xhr.setRequestHeader('Content-Type', options.contentType);

    const cleanup = () => {
      options.signal?.removeEventListener('abort', handleAbort);
    };
    const handleAbort = () => xhr.abort();
    options.signal?.addEventListener('abort', handleAbort, { once: true });

    xhr.upload.onprogress = (event) => {
      const total = event.lengthComputable ? event.total : file.size;
      options.onProgress?.(event.loaded, total);
    };

    xhr.onload = () => {
      cleanup();
      if (xhr.status >= 200 && xhr.status < 300) {
        options.onProgress?.(file.size, file.size);
        resolve();
      } else {
        reject(
          parseErrorEnvelope(
            xhr.status,
            xhr.responseText,
            `Upload failed (${xhr.status})`
          )
        );
      }
    };

    xhr.onerror = () => {
      cleanup();
      reject(
        new ApiError(
          0,
          'NETWORK_ERROR',
          'Unable to upload the video. Is the backend running?'
        )
      );
    };

    xhr.onabort = () => {
      cleanup();
      reject(new DOMException('Upload aborted', 'AbortError'));
    };

    xhr.send(file);
  });
}

export function createGuide(payload: CreateGuidePayload): Promise<GuideRecord> {
  return request<GuideRecord>('/api/guides', {
    method: 'POST',
    body: payload,
  });
}

export function fetchExploreGuides(
  category: ExploreCategoryFilter = 'all',
  signal?: AbortSignal
): Promise<GuideRecord[]> {
  const params = new URLSearchParams({ category });
  return request<GuideListResponse>(`/api/guides/explore?${params}`, {
    signal,
    auth: false,
  }).then((data) => data.items);
}

export function fetchMyGuides(
  status: GuideFilterGroup = 'all',
  signal?: AbortSignal
): Promise<GuideRecord[]> {
  const params = new URLSearchParams({ status });
  return request<GuideListResponse>(`/api/guides?${params}`, {
    signal,
  }).then((data) => data.items);
}

export function fetchGuide(
  id: string,
  signal?: AbortSignal
): Promise<GuideRecord> {
  return request<GuideRecord>(`/api/guides/${encodeURIComponent(id)}`, {
    signal,
  });
}

export function updateGuideVisibility(
  id: string,
  isPublic: boolean
): Promise<VisibilityResponse> {
  return request<VisibilityResponse>(
    `/api/guides/${encodeURIComponent(id)}/visibility`,
    {
      method: 'PATCH',
      body: { isPublic },
    }
  );
}

export function retryGuide(id: string): Promise<RetryGuideResponse> {
  return request<RetryGuideResponse>(
    `/api/guides/${encodeURIComponent(id)}/retry`,
    { method: 'POST' }
  );
}

export function deleteGuide(id: string): Promise<void> {
  return request<void>(`/api/guides/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}
