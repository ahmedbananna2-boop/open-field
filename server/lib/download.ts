import { promises as dns } from 'node:dns';
import { ApiError } from '../../shared/errors.ts';
import { isPrivateHost, normalizeHostname } from './url.ts';

export interface DownloadOptions {
  headers?: Record<string, string>;
  maxBytes: number;
  signal: AbortSignal;
  fetchImpl?: typeof fetch;
  allowPrivate?: boolean;
  sameOriginOf?: string;
  redirects?: 'error' | 'follow';
}

/**
 * Validate a download URL against SSRF rules.
 * 
 * - Rejects URLs with username/password
 * - Requires https unless allowPrivate is set
 * - Rejects private/loopback/link-local/CGNAT/reserved hosts unless allowPrivate
 * - When not allowPrivate, resolves DNS and requires every resolved address to be public
 */
export async function assertDownloadUrl(
  raw: string,
  opts: { allowPrivate?: boolean } = {},
): Promise<URL> {
  const allowPrivate = opts.allowPrivate ?? false;

  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ApiError(502, 'invalid_provider_response', 'Invalid download URL');
  }

  // Reject credentials in URL
  if (url.username !== '' || url.password !== '') {
    throw new ApiError(502, 'invalid_provider_response', 'Download URL must not contain credentials');
  }

  // Protocol check
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new ApiError(502, 'invalid_provider_response', 'Download URL must use https');
  }
  if (!allowPrivate && url.protocol !== 'https:') {
    throw new ApiError(502, 'invalid_provider_response', 'Download URL must use https');
  }

  const hostname = normalizeHostname(url.hostname);
  if (!hostname) {
    throw new ApiError(502, 'invalid_provider_response', 'Download URL has no host');
  }

  // Check host against private range rules
  if (!allowPrivate && isPrivateHost(hostname)) {
    throw new ApiError(502, 'invalid_provider_response', 'Download URL points to a private address');
  }

  // DNS resolution check when not allowPrivate
  if (!allowPrivate) {
    // Only resolve if the hostname is not an IP literal (isPrivateHost already checked IP literals)
    const isIpLiteral = /^[\d.]+$/.test(hostname) || hostname.includes(':');
    if (!isIpLiteral) {
      try {
        const addresses = await dns.lookup(hostname, { all: true });
        if (addresses.length === 0) {
          throw new ApiError(502, 'invalid_provider_response', 'Download URL host did not resolve');
        }
        for (const addr of addresses) {
          if (isPrivateHost(addr.address)) {
            throw new ApiError(502, 'invalid_provider_response', 'Download URL resolves to a private address');
          }
        }
      } catch (error: any) {
        if (error instanceof ApiError) throw error;
        throw new ApiError(502, 'connection_failed', error.message ?? 'DNS lookup failed');
      }
    }
  }

  return url;
}

/**
 * Download bytes from a URL with SSRF protections and size limits.
 */
export async function downloadBytes(
  raw: string,
  opts: DownloadOptions,
): Promise<Uint8Array> {
  const allowPrivate = opts.allowPrivate ?? false;
  const redirects = opts.redirects ?? 'error';
  const maxRedirects = 3;
  const fetchImpl = opts.fetchImpl ?? fetch;

  let currentUrl = await assertDownloadUrl(raw, { allowPrivate });
  let currentHeaders: Record<string, string> = { ...(opts.headers ?? {}) };
  let isRedirected = false;

  // Validate sameOriginOf if set
  if (opts.sameOriginOf) {
    const expectedOrigin = new URL(opts.sameOriginOf).origin;
    if (currentUrl.origin !== expectedOrigin) {
      throw new ApiError(502, 'invalid_provider_response', 'Download URL does not match provider origin');
    }
  }

  let redirectsLeft = redirects === 'follow' ? maxRedirects : 0;

  while (true) {
    let response: Response;
    try {
      response = await fetchImpl(currentUrl.toString(), {
        method: 'GET',
        redirect: 'manual',
        headers: currentHeaders,
        signal: opts.signal,
      });
    } catch (error: any) {
      if (error?.name === 'AbortError' || error?.name === 'TimeoutError') {
        throw new ApiError(504, 'provider_timeout', 'Download timed out');
      }
      throw new ApiError(502, 'connection_failed', error?.message ?? 'Download failed');
    }

    // Handle redirects
    if (response.status >= 300 && response.status < 400) {
      if (redirects !== 'follow' || redirectsLeft <= 0) {
        throw new ApiError(502, 'invalid_provider_response', 'Download redirected');
      }
      const location = response.headers.get('location');
      if (!location) {
        throw new ApiError(502, 'invalid_provider_response', 'Redirect missing location');
      }

      let nextUrl: URL;
      try {
        nextUrl = new URL(location, currentUrl);
      } catch {
        throw new ApiError(502, 'invalid_provider_response', 'Invalid redirect location');
      }

      // Revalidate redirect target
      currentUrl = await assertDownloadUrl(nextUrl.toString(), { allowPrivate });

      // Re-check sameOriginOf if set
      if (opts.sameOriginOf) {
        const expectedOrigin = new URL(opts.sameOriginOf).origin;
        if (currentUrl.origin !== expectedOrigin) {
          throw new ApiError(502, 'invalid_provider_response', 'Redirect changed provider origin');
        }
      }

      // Drop all auth/custom headers on redirect
      currentHeaders = {};
      isRedirected = true;
      redirectsLeft -= 1;
      continue;
    }

    // Check content-length
    const contentLength = response.headers.get('content-length');
    if (contentLength !== null) {
      const length = Number(contentLength);
      if (Number.isFinite(length) && length > opts.maxBytes) {
        throw new ApiError(502, 'provider_response_too_large', 'Download exceeds maximum size');
      }
    }

    // Read response body with size cap
    if (!response.ok) {
      // Consume body briefly to avoid connection leaks
      try {
        await response.arrayBuffer();
      } catch {
        // ignore
      }
      if (response.status >= 400) {
        throw new ApiError(502, 'provider_error', `Download failed with status ${response.status}`, undefined, response.status >= 500);
      }
    }

    const reader = response.body?.getReader();
    if (!reader) {
      // No body stream; read arrayBuffer
      let buffer: ArrayBuffer;
      try {
        buffer = await response.arrayBuffer();
      } catch (error: any) {
        if (error?.name === 'AbortError' || error?.name === 'TimeoutError') {
          throw new ApiError(504, 'provider_timeout', 'Download timed out');
        }
        throw new ApiError(502, 'connection_failed', error?.message ?? 'Download failed');
      }
      if (buffer.byteLength > opts.maxBytes) {
        throw new ApiError(502, 'provider_response_too_large', 'Download exceeds maximum size');
      }
      return new Uint8Array(buffer);
    }

    const chunks: Uint8Array[] = [];
    let totalBytes = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          totalBytes += value.byteLength;
          if (totalBytes > opts.maxBytes) {
            reader.cancel().catch(() => {});
            throw new ApiError(502, 'provider_response_too_large', 'Download exceeds maximum size');
          }
          chunks.push(new Uint8Array(value));
        }
      }
    } catch (error: any) {
      if (error instanceof ApiError) throw error;
      if (error?.name === 'AbortError' || error?.name === 'TimeoutError') {
        throw new ApiError(504, 'provider_timeout', 'Download timed out');
      }
      throw new ApiError(502, 'connection_failed', error?.message ?? 'Download failed');
    }

    // Concatenate chunks
    const result = new Uint8Array(totalBytes);
    let offset = 0;
    for (const chunk of chunks) {
      result.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return result;
  }
}