import { createHash, timingSafeEqual } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { isIP } from 'node:net';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { ApiError, type ErrorCode } from '../../shared/errors.ts';
import type { Config } from '../config.ts';
import { redactSecrets, type LogSink, type SecretList } from './redact.ts';
import { isLoopbackHost, normalizeHostname } from './url.ts';

export const JSON_BODY_LIMIT = 2 * 1024 * 1024;

// ---------------------------------------------------------------------------
// JSON responses and API error envelope
// ---------------------------------------------------------------------------

export function sendJson(
  res: ServerResponse,
  status: number,
  body: unknown,
  headers: Record<string, string | number> = {},
): void {
  const payload = Buffer.from(JSON.stringify(body), 'utf8');
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': payload.byteLength,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...headers,
  });
  if (res.req?.method === 'HEAD') {
    res.end();
    return;
  }
  res.end(payload);
}

export interface ApiErrorPayload {
  error: {
    code: ErrorCode;
    message: string;
    details?: unknown;
  };
}

function redactValue(value: unknown, secrets: SecretList, seen: WeakSet<object>): unknown {
  if (typeof value === 'string') {
    return redactSecrets(value, secrets);
  }
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (seen.has(value)) {
    return '[Circular]';
  }
  seen.add(value);
  if (Array.isArray(value)) {
    return value.map((item) => redactValue(item, secrets, seen));
  }
  if (value instanceof Error) {
    return redactSecrets(value.message, secrets);
  }
  const output: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    output[key] = redactValue(entry, secrets, seen);
  }
  return output;
}

export function toErrorPayload(error: ApiError, secrets: SecretList = []): ApiErrorPayload {
  const payload: ApiErrorPayload = {
    error: { code: error.code, message: redactSecrets(error.message, secrets) },
  };
  if (error.details !== undefined) {
    payload.error.details = redactValue(error.details, secrets, new WeakSet());
  }
  return payload;
}

export interface ErrorOptions {
  secrets?: SecretList;
  logger?: LogSink;
}

/**
 * Send any thrown value as the API error envelope:
 * `{ error: { code, message, details? } }`. Known ApiErrors keep their status
 * and (redacted) message; anything else is logged redacted and returned as a
 * generic 500 internal_error so stack traces and internals never leak.
 */
export function sendApiError(
  _req: IncomingMessage,
  res: ServerResponse,
  error: unknown,
  options: ErrorOptions = {},
): void {
  const { secrets = [], logger = console } = options;
  if (res.headersSent || res.writableEnded) {
    if (!res.writableEnded) {
      res.end();
    }
    return;
  }
  if (error instanceof ApiError) {
    const headers: Record<string, string> = {};
    if (error.status === 401) {
      headers['WWW-Authenticate'] = 'Bearer realm="open-field"';
    }
    sendJson(res, error.status, toErrorPayload(error, secrets), headers);
    return;
  }
  const detail = error instanceof Error ? (error.stack ?? error.message) : String(error);
  logger.error(`[open-field] Unhandled request error: ${redactSecrets(detail, secrets)}`);
  sendJson(res, 500, { error: { code: 'internal_error', message: 'Internal server error' } });
}

// ---------------------------------------------------------------------------
// JSON request bodies
// ---------------------------------------------------------------------------

export interface JsonBodyOptions {
  maxBytes?: number;
}

/**
 * Read and parse a JSON request body. Mutating JSON routes must use this:
 * requires `Content-Type: application/json` (415 otherwise) and caps the body
 * at 2 MiB by default (413 payload_too_large). Oversized bodies are drained
 * without buffering so the client receives the 413 cleanly.
 */
export async function readJsonBody(req: IncomingMessage, options: JsonBodyOptions = {}): Promise<unknown> {
  const maxBytes = options.maxBytes ?? JSON_BODY_LIMIT;
  const contentType = req.headers['content-type'];
  const mediaType = (Array.isArray(contentType) ? contentType[0] : contentType) ?? '';
  if (mediaType.split(';', 1)[0]?.trim().toLowerCase() !== 'application/json') {
    throw new ApiError(415, 'unsupported_media_type', 'Content-Type must be application/json.');
  }

  const chunks: Buffer[] = [];
  let total = 0;
  let tooLarge = false;
  try {
    for await (const chunk of req as AsyncIterable<Buffer | string>) {
      const buffer = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
      total += buffer.byteLength;
      if (total > maxBytes) {
        tooLarge = true;
        chunks.length = 0;
        continue;
      }
      if (!tooLarge) {
        chunks.push(buffer);
      }
    }
  } catch {
    throw new ApiError(400, 'invalid_request', 'Request body could not be read.');
  }

  if (tooLarge) {
    throw new ApiError(413, 'payload_too_large', 'Request body is too large.');
  }

  const text = Buffer.concat(chunks).toString('utf8').replace(/^\uFEFF/, '');
  if (text.trim() === '') {
    throw new ApiError(400, 'invalid_request', 'Request body is required.');
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    // Never echo the parser message: it can contain body fragments or secrets.
    throw new ApiError(400, 'invalid_request', 'Request body must be valid JSON.');
  }
}

/**
 * Read a raw request body up to `maxBytes`. The byte count is tracked while
 * streaming and buffered chunks are dropped as soon as the cap is exceeded, so
 * an oversized upload is never fully buffered. Throws 413 payload_too_large
 * over the cap, 400 invalid_request for an empty body or read failure.
 */
export async function readRawBody(req: IncomingMessage, maxBytes: number): Promise<Buffer> {
  const limit = Number.isFinite(maxBytes) && maxBytes > 0 ? Math.floor(maxBytes) : JSON_BODY_LIMIT;
  const chunks: Buffer[] = [];
  let total = 0;
  let tooLarge = false;
  try {
    for await (const chunk of req as AsyncIterable<Buffer | string>) {
      const buffer = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
      total += buffer.byteLength;
      if (total > limit) {
        tooLarge = true;
        chunks.length = 0;
        continue;
      }
      chunks.push(buffer);
    }
  } catch {
    throw new ApiError(400, 'invalid_request', 'Request body could not be read.');
  }
  if (tooLarge) {
    throw new ApiError(413, 'payload_too_large', 'Request body is too large.');
  }
  if (total === 0) {
    throw new ApiError(400, 'invalid_request', 'Request body is required.');
  }
  return Buffer.concat(chunks);
}

// ---------------------------------------------------------------------------
// Host allowlist and bearer-token auth
// ---------------------------------------------------------------------------

export function parseHostHeader(hostHeader: string | undefined): string | null {
  if (!hostHeader) {
    return null;
  }
  const value = hostHeader.trim();
  if (!value || /[\s/\\?#@]/.test(value)) {
    return null;
  }
  try {
    const url = new URL(`http://${value}`);
    if (
      url.username !== '' ||
      url.password !== '' ||
      url.pathname !== '/' ||
      url.search !== '' ||
      url.hash !== '' ||
      !url.hostname
    ) {
      return null;
    }
    return normalizeHostname(url.hostname);
  } catch {
    return null;
  }
}

/**
 * Loopback configurations (authRequired=false) accept only loopback Host
 * names (localhost, 127.0.0.1, ::1) to blunt DNS rebinding. Non-loopback
 * configurations require a bearer token and accept only the configured
 * host; when bound to a wildcard address they also accept wildcard IP
 * literals and `.local` names, but loopback spellings are rejected even
 * though the request may carry valid credentials.
 */
export function isHostAllowed(
  hostHeader: string | undefined,
  config: Pick<Config, 'host' | 'authRequired'>,
): boolean {
  const hostname = parseHostHeader(hostHeader);
  if (!hostname) {
    return false;
  }
  if (!config.authRequired) {
    return isLoopbackHost(hostname);
  }
  const configured = normalizeHostname(config.host);
  if (hostname === configured) {
    return true;
  }
  if (isLoopbackHost(hostname)) {
    return false;
  }
  if (configured === '0.0.0.0' || configured === '::' || configured === '0:0:0:0:0:0:0:0') {
    return isIP(hostname) !== 0 || hostname.endsWith('.local');
  }
  return false;
}

export function assertHostAllowed(
  req: IncomingMessage,
  config: Pick<Config, 'host' | 'authRequired'>,
): void {
  if (!isHostAllowed(req.headers.host, config)) {
    throw new ApiError(403, 'unauthorized', 'Host not allowed.');
  }
}

export function getBearerToken(req: IncomingMessage): string | null {
  const header = req.headers.authorization;
  if (typeof header !== 'string') {
    return null;
  }
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  const token = match?.[1]?.trim() ?? '';
  return token.length > 0 ? token : null;
}

/**
 * Secrets that must never appear in an error response or log for this
 * request: the configured token plus any supplied Authorization value.
 */
export function requestSecrets(req: IncomingMessage, config: Pick<Config, 'token'>): string[] {
  const secrets: string[] = [];
  if (config.token) {
    secrets.push(config.token);
  }
  const bearer = getBearerToken(req);
  if (bearer) {
    secrets.push(bearer);
  } else {
    const raw = req.headers.authorization;
    if (typeof raw === 'string' && raw.trim() !== '') {
      secrets.push(raw.trim());
    }
  }
  return secrets;
}

/** Constant-time comparison of two secrets (hashing hides length differences). */
export function safeEqual(a: string, b: string): boolean {
  if (!a || !b) {
    return false;
  }
  const left = createHash('sha256').update(a, 'utf8').digest();
  const right = createHash('sha256').update(b, 'utf8').digest();
  return timingSafeEqual(left, right);
}

/** Enforce bearer auth when `config.authRequired`; fail closed on any mismatch. */
export function assertAuthorized(
  req: IncomingMessage,
  config: Pick<Config, 'authRequired' | 'token'>,
): void {
  if (!config.authRequired) {
    return;
  }
  const expected = config.token;
  const presented = getBearerToken(req);
  if (!expected || !presented || !safeEqual(presented, expected)) {
    throw new ApiError(401, 'unauthorized', 'Authentication required.');
  }
}

// ---------------------------------------------------------------------------
// Asset file serving (Range, HEAD, 416, Content-Disposition)
// ---------------------------------------------------------------------------

export interface ServeAssetFileOptions {
  download?: boolean;
}

function encodeRfc5987(value: string): string {
  return encodeURIComponent(value).replace(
    /['()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

/** Build a safe Content-Disposition header value from an untrusted filename. */
export function contentDisposition(type: 'inline' | 'attachment', filename: string): string {
  let sanitized = '';
  for (const char of filename) {
    const code = char.codePointAt(0) ?? 0;
    if (code <= 0x1f || code === 0x7f) {
      sanitized += ' ';
    } else if (char === '"' || char === '\\') {
      sanitized += '_';
    } else {
      sanitized += char;
    }
  }
  const cleaned = [...sanitized.trim()].slice(0, 200).join('') || 'file';
  const fallback = cleaned.replace(/[^\x20-\x7e]/g, '_') || 'file';
  return `${type}; filename="${fallback}"; filename*=UTF-8''${encodeRfc5987(cleaned)}`;
}

function parseSingleRange(header: string, size: number): { start: number; end: number } | null {
  if (size <= 0) {
    return null;
  }
  const value = header.trim();
  if (value.includes(',')) {
    // Multi-range requests are rejected rather than partially served.
    return null;
  }
  const match = /^bytes\s*=\s*(\d*)-(\d*)$/i.exec(value);
  if (!match) {
    return null;
  }
  const rawStart = match[1] ?? '';
  const rawEnd = match[2] ?? '';
  if (rawStart === '' && rawEnd === '') {
    return null;
  }
  if (rawStart === '') {
    const suffix = Number(rawEnd);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) {
      return null;
    }
    return { start: Math.max(0, size - suffix), end: size - 1 };
  }
  const start = Number(rawStart);
  if (!Number.isSafeInteger(start) || start < 0 || start >= size) {
    return null;
  }
  if (rawEnd === '') {
    return { start, end: size - 1 };
  }
  const requestedEnd = Number(rawEnd);
  if (!Number.isSafeInteger(requestedEnd) || requestedEnd < start) {
    return null;
  }
  return { start, end: Math.min(requestedEnd, size - 1) };
}

/**
 * Serve a stored asset file with byte-range support.
 *
 * - 200 with the full file (or 206 for a single valid `bytes=` range)
 * - 416 with `Content-Range: bytes *\/<size>` for malformed, multi-range, or
 *   unsatisfiable ranges (including non-`bytes` units and zero-byte files)
 * - HEAD returns headers only
 * - Missing or non-regular files throw ApiError(404, 'not_found')
 * - Sends Content-Disposition (inline by default, attachment with
 *   `{ download: true }`), nosniff, CSP sandbox, Accept-Ranges and Length.
 */
export async function serveAssetFile(
  req: IncomingMessage,
  res: ServerResponse,
  filePath: string,
  mime: string,
  filename: string,
  options: ServeAssetFileOptions = {},
): Promise<void> {
  const method = (req.method ?? 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'HEAD') {
    throw new ApiError(404, 'not_found', 'Not found');
  }

  let size: number;
  try {
    const stats = await stat(filePath);
    if (!stats.isFile()) {
      throw new ApiError(404, 'not_found', 'Asset file not found.');
    }
    size = stats.size;
  } catch (error) {
    if (error instanceof ApiError) {
      throw error;
    }
    throw new ApiError(404, 'not_found', 'Asset file not found.');
  }

  const rangeHeader = req.headers.range;
  if (rangeHeader !== undefined) {
    const range = parseSingleRange(Array.isArray(rangeHeader) ? rangeHeader.join(',') : rangeHeader, size);
    if (!range) {
      const payload = Buffer.from(
        JSON.stringify(toErrorPayload(new ApiError(416, 'invalid_request', 'Range not satisfiable.'))),
        'utf8',
      );
      res.writeHead(416, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': payload.byteLength,
        'Content-Range': `bytes */${size}`,
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; sandbox",
      });
      if (method === 'HEAD') {
        res.end();
      } else {
        res.end(payload);
      }
      return;
    }

    const length = range.end - range.start + 1;
    res.writeHead(206, {
      'Content-Type': mime || 'application/octet-stream',
      'Content-Length': length,
      'Content-Range': `bytes ${range.start}-${range.end}/${size}`,
      'Accept-Ranges': 'bytes',
      'Content-Disposition': contentDisposition(options.download ? 'attachment' : 'inline', filename),
      'Cache-Control': 'private, max-age=0, must-revalidate',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
    });
    if (method === 'HEAD') {
      res.end();
      return;
    }
    try {
      await pipeline(createReadStream(filePath, { start: range.start, end: range.end }), res);
    } catch {
      res.destroy();
    }
    return;
  }

  res.writeHead(200, {
    'Content-Type': mime || 'application/octet-stream',
    'Content-Length': size,
    'Accept-Ranges': 'bytes',
    'Content-Disposition': contentDisposition(options.download ? 'attachment' : 'inline', filename),
    'Cache-Control': 'private, max-age=0, must-revalidate',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; sandbox",
  });
  if (method === 'HEAD' || size === 0) {
    res.end();
    return;
  }
  try {
    await pipeline(createReadStream(filePath), res);
  } catch {
    res.destroy();
  }
}

// ---------------------------------------------------------------------------
// Static file + SPA serving
// ---------------------------------------------------------------------------
//
// Task 18 (PWA) edits this section: `staticHeaders()` is the single place for
// static cache/MIME headers (sw.js no-cache, manifest MIME, immutable
// /assets), and `serveStatic()` owns the SPA fallback / 404 decisions.

const STATIC_MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.avif': 'image/avif',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4',
  '.flac': 'audio/flac',
  '.wasm': 'application/wasm',
};

export function staticMimeType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  return STATIC_MIME_TYPES[ext] ?? 'application/octet-stream';
}

export function staticHeaders(filePath: string, size: number): Record<string, string | number> {
  const headers: Record<string, string | number> = {
    'Content-Type': staticMimeType(filePath),
    'Content-Length': size,
    'Cache-Control': 'no-cache',
    'X-Content-Type-Options': 'nosniff',
  };
  if (path.basename(filePath) === 'sw.js') {
    headers['Cache-Control'] = 'no-cache, no-store, must-revalidate';
    headers['Service-Worker-Allowed'] = '/';
  }
  return headers;
}

async function fileSize(filePath: string): Promise<number | null> {
  try {
    const stats = await stat(filePath);
    return stats.isFile() ? stats.size : null;
  } catch {
    return null;
  }
}

/**
 * Serve a file from `staticDir` for GET/HEAD, with SPA fallback to
 * `index.html` for extension-less paths. Returns true when a response was
 * sent; returns false (without writing) for unsupported methods. Throws
 * ApiError for malformed paths (400) and misses (404), which the caller turns
 * into the JSON error envelope.
 */
export async function serveStatic(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  staticDir: string,
): Promise<boolean> {
  const method = (req.method ?? 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'HEAD') {
    return false;
  }

  let decoded: string;
  try {
    decoded = decodeURIComponent(url.pathname);
  } catch {
    throw new ApiError(400, 'invalid_request', 'Malformed URL encoding.');
  }
  if (decoded.includes('\0')) {
    throw new ApiError(400, 'invalid_request', 'Malformed URL path.');
  }

  const root = path.resolve(staticDir);
  const candidate = path.resolve(root, decoded.replace(/^\/+/, ''));
  if (candidate !== root && !candidate.startsWith(root + path.sep)) {
    throw new ApiError(404, 'not_found', 'Not found');
  }

  let filePath: string | null = null;
  let size: number | null = null;

  if (candidate !== root) {
    size = await fileSize(candidate);
    if (size !== null) {
      filePath = candidate;
    }
  }
  if (filePath === null && (path.extname(candidate) === '' || decoded.endsWith('/'))) {
    const indexPath = path.join(root, 'index.html');
    const indexSize = await fileSize(indexPath);
    if (indexSize !== null) {
      filePath = indexPath;
      size = indexSize;
    }
  }
  if (filePath === null || size === null) {
    throw new ApiError(404, 'not_found', 'Not found');
  }

  res.writeHead(200, staticHeaders(filePath, size));
  if (method === 'HEAD' || size === 0) {
    res.end();
    return true;
  }
  try {
    await pipeline(createReadStream(filePath), res);
  } catch {
    res.destroy();
  }
  return true;
}
