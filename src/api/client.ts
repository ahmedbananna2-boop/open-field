/**
 * Typed JSON API client for the Open Field browser app.
 *
 * This module is also imported by Node tests, so it must stay free of DOM-only
 * globals and browser-only APIs.
 */

export const NETWORK_ERROR_MESSAGE = "Can't reach the Open Field server. Is it running?";

export class ApiClientError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;
  readonly retryable?: boolean;

  constructor(
    status: number,
    code: string,
    message: string,
    details?: unknown,
    retryable?: boolean,
  ) {
    super(message);
    this.name = 'ApiClientError';
    this.status = status;
    this.code = code;
    if (details !== undefined) {
      this.details = details;
    }
    if (retryable !== undefined) {
      this.retryable = retryable;
    }
  }
}

export interface ClientConfig {
  fetchImpl?: typeof fetch;
  getToken?: () => string | null;
  onUnauthorized?: () => void;
}

export type ApiHeaders = Headers | Record<string, string> | Array<[string, string]>;

export interface ApiRequestOptions {
  method?: string;
  body?: unknown;
  signal?: AbortSignal;
  headers?: ApiHeaders;
}

let config: ClientConfig = {};
let authToken: string | null = null;

/** Configure client hooks (intended for auth wiring and tests). Replaces prior hooks. */
export function configureClient(next: ClientConfig = {}): void {
  config = { ...next };
}

export function setAuthToken(token: string | null): void {
  authToken = typeof token === 'string' && token.length > 0 ? token : null;
}

export function getAuthToken(): string | null {
  return authToken;
}

/** Runtime fetch implementation: the test hook when configured, otherwise global fetch. */
export function getClientFetch(): typeof fetch {
  const configured = config.fetchImpl;
  if (configured) {
    return configured;
  }
  return ((input: string, init?: RequestInit) =>
    globalThis.fetch(input, init)) as typeof fetch;
}

export function getClientToken(): string | null {
  const getter = config.getToken ?? getAuthToken;
  try {
    return getter();
  } catch {
    return null;
  }
}

export function notifyUnauthorized(): void {
  const callback = config.onUnauthorized;
  if (!callback) {
    return;
  }
  try {
    callback();
  } catch {
    // A faulty auth listener must never mask the API error.
  }
}

export function isAbortError(error: unknown): boolean {
  if (!error || typeof error !== 'object') {
    return false;
  }
  const name = (error as { name?: unknown }).name;
  return name === 'AbortError' || name === 'TimeoutError';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function abortLike(): Error {
  return new DOMException('The operation was aborted', 'AbortError');
}

/**
 * Convert a non-2xx response into an ApiClientError. Reads the server's
 * `{error:{code,message,details?}}` envelope when present; falls back to
 * `http_<status>`. 401 responses notify `onUnauthorized`.
 */
export async function apiErrorFromResponse(response: Response): Promise<ApiClientError> {
  let text = '';
  try {
    text = await response.text();
  } catch {
    text = '';
  }
  if (response.status === 401) {
    notifyUnauthorized();
  }
  if (text.trim().length > 0) {
    try {
      const parsed: unknown = JSON.parse(text);
      if (isRecord(parsed) && isRecord(parsed.error)) {
        const code = parsed.error.code;
        const message = parsed.error.message;
        if (typeof code === 'string' && code.length > 0 && typeof message === 'string') {
          const details = parsed.error.details;
          return new ApiClientError(response.status, code, message, details);
        }
      }
    } catch {
      // Not JSON; use the status fallback below.
    }
  }
  const suffix = response.statusText ? ` (${response.statusText})` : '';
  return new ApiClientError(
    response.status,
    `http_${response.status}`,
    `Request failed with status ${response.status}${suffix}.`,
  );
}

/**
 * Send a JSON API request. Bodies are JSON-serialized with an
 * `application/json` content type; 204 responses resolve `undefined`.
 * Bearer auth is attached only when a token is configured.
 */
export async function api<T>(path: string, options: ApiRequestOptions = {}): Promise<T> {
  const headers = new Headers(options.headers);
  headers.set('Accept', 'application/json');

  const token = getClientToken();
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }

  const method = (options.method ?? 'GET').toUpperCase();
  let serializedBody: string | undefined;
  if (options.body !== undefined) {
    headers.set('Content-Type', 'application/json');
    serializedBody = JSON.stringify(options.body);
  }

  const init: RequestInit = {
    method,
    headers,
    signal: options.signal,
  };
  if (serializedBody !== undefined) {
    init.body = serializedBody;
  }

  let response: Response;
  try {
    response = await getClientFetch()(path, init);
  } catch (error) {
    if (isAbortError(error)) {
      throw error;
    }
    if (options.signal?.aborted) {
      throw abortLike();
    }
    throw new ApiClientError(0, 'network_error', NETWORK_ERROR_MESSAGE);
  }

  if (!response.ok) {
    throw await apiErrorFromResponse(response);
  }
  if (response.status === 204) {
    return undefined as T;
  }

  let text = '';
  try {
    text = await response.text();
  } catch (error) {
    if (isAbortError(error)) {
      throw error;
    }
    throw new ApiClientError(0, 'network_error', NETWORK_ERROR_MESSAGE);
  }
  if (text.trim() === '') {
    return undefined as T;
  }
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new ApiClientError(
      response.status,
      'invalid_response',
      'The server returned an unexpected response.',
    );
  }
}
