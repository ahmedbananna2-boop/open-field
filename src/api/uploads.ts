import type { Asset } from '../../shared/types.ts';
import {
  ApiClientError,
  NETWORK_ERROR_MESSAGE,
  apiErrorFromResponse,
  getAuthToken,
  getClientFetch,
  isAbortError,
} from './client.ts';

export interface UploadAssetOptions {
  signal?: AbortSignal;
  folderId?: string | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function abortLike(): Error {
  return new DOMException('The operation was aborted', 'AbortError');
}

/**
 * Upload a file as raw bytes to `POST /api/uploads?name=<encoded>`.
 *
 * The body is the file's raw bytes read into memory first (not the File
 * object itself, which Android WebViews can fail to stream with
 * ERR_UPLOAD_FILE_CHANGED), sent as a raw body (never multipart). The bearer
 * token is attached only when one is configured; 401 responses notify the
 * auth listener and every non-2xx/network failure becomes an ApiClientError,
 * while an unreadable picked file gets its own file_unreadable error instead
 * of being blamed on the server connection.
 */
export async function uploadAsset(file: File, opts: UploadAssetOptions = {}): Promise<Asset> {
  const params = [`name=${encodeURIComponent(file.name)}`];
  if (opts.folderId) {
    params.push(`folderId=${encodeURIComponent(opts.folderId)}`);
  }
  const path = `/api/uploads?${params.join('&')}`;

  const headers = new Headers();
  headers.set('Accept', 'application/json');
  headers.set('Content-Type', file.type || 'application/octet-stream');
  const token = getAuthToken();
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }

  let body: ArrayBuffer;
  try {
    body = await file.arrayBuffer();
  } catch {
    throw new ApiClientError(
      0,
      'file_unreadable',
      "Couldn't read the selected file. Choose it again; if it lives in the cloud, download it to this device first.",
    );
  }

  let response: Response;
  try {
    response = await getClientFetch()(path, {
      method: 'POST',
      headers,
      body,
      signal: opts.signal,
    });
  } catch (error) {
    if (isAbortError(error)) {
      throw error;
    }
    if (opts.signal?.aborted) {
      throw abortLike();
    }
    throw new ApiClientError(0, 'network_error', NETWORK_ERROR_MESSAGE);
  }

  if (!response.ok) {
    throw await apiErrorFromResponse(response);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(await response.text());
  } catch (error) {
    if (isAbortError(error)) {
      throw error;
    }
    throw new ApiClientError(
      response.status,
      'invalid_response',
      'The server returned an unexpected response.',
    );
  }
  if (!isRecord(parsed) || !isRecord(parsed.asset) || typeof parsed.asset.id !== 'string') {
    throw new ApiClientError(
      response.status,
      'invalid_response',
      'The server returned an unexpected response.',
    );
  }
  return parsed.asset as unknown as Asset;
}
