import { ApiError, errorStatus, type ErrorCode } from '../../shared/errors.ts';
import { redactSecrets, type SecretList } from './redact.ts';

export interface FetchJsonOptions {
  signal?: AbortSignal;
  timeoutMs: number;
  maxBytes: number;
  fetchImpl?: typeof fetch;
  /** Extra secret values to redact from provider errors (headers are inspected automatically). */
  secrets?: SecretList;
}

export interface FetchJsonResult {
  data: unknown;
  status: number;
  headers: Headers;
}

const ERROR_BODY_LIMIT = 64 * 1024;

function abortError(): Error {
  const error = new Error('The operation was aborted');
  error.name = 'AbortError';
  return error;
}

function isAbortLike(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const name = (error as { name?: unknown }).name;
  return name === 'AbortError' || name === 'TimeoutError';
}

function extractNetworkCode(error: unknown): string | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current && typeof current === 'object'; depth += 1) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === 'string' && code.length > 0) return code;
    current = (current as { cause?: unknown }).cause;
  }
  return undefined;
}

function timeoutError(): ApiError {
  return new ApiError(
    errorStatus('provider_timeout'),
    'provider_timeout',
    'Provider request timed out.',
    undefined,
    true,
  );
}

type HeaderInitLike =
  | Headers
  | ReadonlyArray<readonly [string, string]>
  | Record<string, string | undefined>;

function headerEntries(headers: HeaderInitLike | undefined): Array<[string, string]> {
  if (!headers) return [];
  if (headers instanceof Headers) {
    const entries: Array<[string, string]> = [];
    headers.forEach((value, name) => entries.push([name, value]));
    return entries;
  }
  if (Array.isArray(headers)) {
    return headers.map(([name, value]) => [String(name), String(value)]);
  }
  return Object.entries(headers)
    .filter(([, value]) => value !== undefined)
    .map(([name, value]) => [name, String(value)]);
}

function secretsFromHeaders(headers: HeaderInitLike | undefined): string[] {
  const secrets: string[] = [];
  const ignored = new Set([
    'accept',
    'accept-encoding',
    'content-length',
    'content-type',
    'user-agent',
  ]);
  for (const [name, value] of headerEntries(headers)) {
    const lower = name.toLowerCase();
    if (ignored.has(lower)) continue;
    const trimmed = value.trim();
    if (!trimmed) continue;
    secrets.push(trimmed);
    const bearer = /^Bearer\s+(.+)$/i.exec(trimmed);
    if (bearer?.[1]) {
      secrets.push(bearer[1].trim());
    }
  }
  return secrets;
}

export function extractProviderMessage(bodyText: string): string {
  const trimmed = bodyText.trim();
  if (!trimmed) return '';
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (typeof parsed === 'string') return parsed;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const record = parsed as Record<string, unknown>;
      const error = record.error;
      if (typeof error === 'string' && error.trim()) return error;
      if (error && typeof error === 'object') {
        const message = (error as Record<string, unknown>).message;
        if (typeof message === 'string' && message.trim()) return message;
      }
      if (typeof record.message === 'string' && record.message.trim()) return record.message;
      if (typeof record.detail === 'string' && record.detail.trim()) return record.detail;
    }
  } catch {
    // Not JSON; fall through to raw text.
  }
  return trimmed.length > 500 ? `${trimmed.slice(0, 500)}…` : trimmed;
}

export function httpError(
  status: number,
  bodyText: string,
  _headers: Headers,
  secrets: SecretList = [],
): ApiError {
  const detailRaw = extractProviderMessage(bodyText);
  const detail = detailRaw ? redactSecrets(detailRaw, secrets) : '';
  let code: ErrorCode;
  let retryable = false;
  if (status === 401 || status === 403) {
    code = 'provider_auth';
  } else if (status === 402) {
    code = 'payment_required';
  } else if (status === 429) {
    code = 'rate_limited';
    retryable = true;
  } else if (status >= 500) {
    code = 'provider_error';
    retryable = true;
  } else {
    code = 'provider_error';
  }
  const base = `Provider request failed (${status})`;
  const message = redactSecrets(detail ? `${base}: ${detail}` : base, secrets);
  return new ApiError(errorStatus(code), code, message, { status }, retryable);
}

async function readBodyCapped(
  response: Response,
  maxBytes: number,
  signal: AbortSignal,
): Promise<{ text: string; exceeded: boolean }> {
  const reader = response.body?.getReader();
  if (!reader) {
    const buffer = new Uint8Array(await response.arrayBuffer());
    if (buffer.byteLength > maxBytes) return { text: '', exceeded: true };
    return { text: new TextDecoder().decode(buffer), exceeded: false };
  }

  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      if (signal.aborted) throw abortError();
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        reader.cancel().catch(() => {});
        return { text: '', exceeded: true };
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock?.();
  }
  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { text: new TextDecoder().decode(combined), exceeded: false };
}

/**
 * Fetch JSON from a provider. Redirects are never followed. Every failure is
 * normalized to a stable ApiError code; provider messages are redacted using
 * secrets found in request headers (plus any explicit `secrets`).
 */
export async function fetchJson(
  url: string,
  init: RequestInit = {},
  opts: FetchJsonOptions,
): Promise<FetchJsonResult> {
  const { timeoutMs, maxBytes, fetchImpl = fetch, signal: external } = opts;
  if (external?.aborted) {
    throw abortError();
  }

  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const onAbort = () => controller.abort();
  external?.addEventListener('abort', onAbort, { once: true });
  const cleanup = () => {
    clearTimeout(timer);
    external?.removeEventListener('abort', onAbort);
  };

  const secrets: string[] = [...secretsFromHeaders(init.headers), ...(opts.secrets ?? [])]
    .filter((secret): secret is string => typeof secret === 'string' && secret.length > 0);

  try {
    let response: Response;
    try {
      response = await fetchImpl(url, {
        ...init,
        redirect: 'manual',
        signal: controller.signal,
      });
    } catch (error) {
      if (timedOut) throw timeoutError();
      if (external?.aborted || isAbortLike(error)) throw abortError();
      const networkCode = extractNetworkCode(error);
      throw new ApiError(
        errorStatus('connection_failed'),
        'connection_failed',
        `Could not reach provider${networkCode ? ` (${networkCode})` : ''}.`,
        networkCode ? { networkCode } : undefined,
        true,
      );
    }

    if (response.status >= 300 && response.status < 400) {
      void response.body?.cancel().catch(() => {});
      throw new ApiError(
        errorStatus('connection_failed'),
        'connection_failed',
        `Provider responded with a redirect (${response.status}); redirects are not followed.`,
        { status: response.status },
        false,
      );
    }

    if (!response.ok) {
      let bodyText = '';
      try {
        const result = await readBodyCapped(response, ERROR_BODY_LIMIT, controller.signal);
        bodyText = result.text;
      } catch (error) {
        if (timedOut) throw timeoutError();
        if (external?.aborted || isAbortLike(error)) throw abortError();
        // Ignore unreadable error bodies; status mapping still applies.
      }
      throw httpError(response.status, bodyText, response.headers, secrets);
    }

    let text: string;
    try {
      const result = await readBodyCapped(response, maxBytes, controller.signal);
      if (result.exceeded) {
        throw new ApiError(
          errorStatus('provider_response_too_large'),
          'provider_response_too_large',
          `Provider response exceeded ${maxBytes} bytes.`,
          undefined,
          false,
        );
      }
      text = result.text;
    } catch (error) {
      if (error instanceof ApiError) throw error;
      if (timedOut) throw timeoutError();
      if (external?.aborted || isAbortLike(error)) throw abortError();
      throw new ApiError(
        errorStatus('connection_failed'),
        'connection_failed',
        'Failed to read provider response.',
        undefined,
        true,
      );
    }

    let data: unknown;
    try {
      data = JSON.parse(text) as unknown;
    } catch {
      throw new ApiError(
        errorStatus('invalid_provider_response'),
        'invalid_provider_response',
        'Provider returned a non-JSON response.',
        undefined,
        false,
      );
    }
    return { data, status: response.status, headers: response.headers };
  } finally {
    cleanup();
  }
}

/**
 * Merge an external abort signal with a timeout. Uses the platform
 * AbortSignal primitives so no timers leak.
 */
export function mergeSignals(signal: AbortSignal | undefined, timeoutMs: number): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  if (!signal) return timeout;
  return AbortSignal.any([signal, timeout]);
}
