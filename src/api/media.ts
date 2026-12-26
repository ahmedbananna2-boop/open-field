import type { Asset } from '../../shared/types.ts';
import {
  ApiClientError,
  NETWORK_ERROR_MESSAGE,
  apiErrorFromResponse,
  getClientFetch,
  getClientToken,
  isAbortError,
} from './client.ts';

export function mediaFilePath(assetId: string): string {
  return `/api/assets/${encodeURIComponent(assetId)}/file`;
}

export interface FetchMediaOptions {
  signal?: AbortSignal;
}

function abortError(): Error {
  return new DOMException('The operation was aborted', 'AbortError');
}

/**
 * Fetch an asset file with the same auth/fetch hooks as the API client.
 * Required in token mode because `<img>`/`<video>`/`<a>` cannot send headers.
 */
export async function fetchMediaBlob(path: string, options: FetchMediaOptions = {}): Promise<Blob> {
  const headers = new Headers();
  const token = getClientToken();
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  try {
    const response = await getClientFetch()(path, {
      method: 'GET',
      headers,
      signal: options.signal,
    });
    if (!response.ok) {
      throw await apiErrorFromResponse(response);
    }
    return await response.blob();
  } catch (error) {
    if (error instanceof ApiClientError) {
      throw error;
    }
    if (isAbortError(error)) {
      throw error;
    }
    if (options.signal?.aborted) {
      throw abortError();
    }
    throw new ApiClientError(0, 'network_error', NETWORK_ERROR_MESSAGE);
  }
}

interface DownloadAnchor {
  href: string;
  download: string;
  rel?: string;
  style?: { display?: string };
  click(): void;
  remove?(): void;
}

interface DownloadRuntime {
  document?: {
    createElement(tag: 'a'): DownloadAnchor;
    body?: { appendChild(node: DownloadAnchor): void } | null;
  };
  URL: {
    createObjectURL?(blob: Blob): string;
    revokeObjectURL?(url: string): void;
  };
}

function downloadRuntime(): DownloadRuntime {
  return globalThis as unknown as DownloadRuntime;
}

function stripUnsafeFilenameChars(value: string): string {
  let out = '';
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (code <= 0x1f || code === 0x7f || char === '/' || char === '\\') {
      continue;
    }
    out += char;
  }
  return out;
}

function sanitizeDownloadFilename(name: string, ext: string): string {
  const cleaned = stripUnsafeFilenameChars(name)
    .trim()
    .replace(/^\.+/, '')
    .trim();
  const base = cleaned.length > 0 ? cleaned.slice(0, 180) : 'asset';
  let cleanExt = '';
  for (const char of ext) {
    if (/[A-Za-z0-9]/.test(char)) {
      cleanExt += char;
    }
  }
  return cleanExt.length > 0 ? `${base}.${cleanExt}` : base;
}

function clickDownload(href: string, filename: string): void {
  const doc = downloadRuntime().document;
  if (!doc) {
    return;
  }
  const anchor = doc.createElement('a');
  anchor.href = href;
  anchor.download = filename;
  anchor.rel = 'noopener';
  if (anchor.style) {
    anchor.style.display = 'none';
  }
  doc.body?.appendChild(anchor);
  try {
    anchor.click();
  } finally {
    anchor.remove?.();
  }
}

/**
 * Download an asset. Without an auth token this uses a direct
 * `?download=1` link (the browser handles the response); with a token it
 * fetches the file as an authenticated blob, clicks a temporary object-URL
 * link, and revokes the URL.
 */
export async function saveAssetFile(
  asset: Pick<Asset, 'id' | 'name' | 'ext'>,
): Promise<void> {
  const filename = sanitizeDownloadFilename(asset.name, asset.ext);
  const path = mediaFilePath(asset.id);
  if (!getClientToken()) {
    clickDownload(`${path}?download=1`, filename);
    return;
  }
  const blob = await fetchMediaBlob(path);
  const runtime = downloadRuntime();
  const createObjectURL = runtime.URL.createObjectURL;
  const revokeObjectURL = runtime.URL.revokeObjectURL;
  if (typeof createObjectURL !== 'function' || typeof revokeObjectURL !== 'function') {
    throw new ApiClientError(0, 'internal_error', 'File downloads are not supported here.');
  }
  const objectUrl = createObjectURL.call(runtime.URL, blob);
  try {
    clickDownload(objectUrl, filename);
  } finally {
    revokeObjectURL.call(runtime.URL, objectUrl);
  }
}
