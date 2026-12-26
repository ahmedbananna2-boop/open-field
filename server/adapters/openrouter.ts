import { ApiError, errorStatus } from '../../shared/errors.ts';
import { mapOpenRouterModels } from '../capabilities/openrouter.ts';
import { fetchJson } from '../lib/fetch.ts';
import type { ProviderAdapter, ConnectionSecret } from './types.ts';

const DEFAULT_MAX_BYTES = 64 * 1024 * 1024;
const TEST_TIMEOUT_MS = 8_000;
const DISCOVERY_TIMEOUT_MS = 15_000;
const ENDPOINT_CONCURRENCY = 6;

export interface OpenRouterAdapterOptions {
  fetchImpl?: typeof fetch;
  maxBytes?: number;
  allowPrivateDownloads?: boolean;
  now?: () => number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function baseUrlOf(conn: Pick<ConnectionSecret, 'baseUrl'>): string {
  return conn.baseUrl.replace(/\/+$/, '');
}

function authHeaders(
  conn: Pick<ConnectionSecret, 'headers' | 'apiKey'>,
  extra?: Record<string, string>,
): Record<string, string> {
  const headers: Record<string, string> = { ...(conn.headers ?? {}) };
  if (conn.apiKey) headers.Authorization = `Bearer ${conn.apiKey}`;
  if (extra) Object.assign(headers, extra);
  return headers;
}

function requireApiKey(conn: Pick<ConnectionSecret, 'apiKey'>): string {
  if (!conn.apiKey || conn.apiKey.trim() === '') {
    throw new ApiError(
      errorStatus('provider_auth'),
      'provider_auth',
      'OpenRouter requires an API key',
    );
  }
  return conn.apiKey;
}

function extractDataList(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  if (isRecord(value) && Array.isArray(value.data)) return value.data;
  return [];
}

function resolveEndpointUrl(raw: string, baseUrl: string): string | null {
  try {
    const base = new URL(baseUrl);
    const target = new URL(raw, `${baseUrl}/`);
    if (target.origin !== base.origin) return null;
    return target.toString();
  } catch {
    return null;
  }
}

async function runWithConcurrency<T>(
  items: T[],
  limit: number,
  worker: (item: T, index: number) => Promise<void>,
): Promise<void> {
  let nextIndex = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const index = nextIndex;
      nextIndex += 1;
      if (index >= items.length) return;
      await worker(items[index]!, index);
    }
  });
  await Promise.all(runners);
}

export function createOpenRouterAdapter(opts: OpenRouterAdapterOptions = {}): ProviderAdapter {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const maxBytes = opts.maxBytes ?? DEFAULT_MAX_BYTES;
  const now = opts.now ?? Date.now;

  const fetchOptions = (signal: AbortSignal | undefined, timeoutMs: number) => ({
    signal,
    timeoutMs,
    maxBytes,
    fetchImpl,
  });

  const adapter: ProviderAdapter = {
    kind: 'openrouter',
    defaultConcurrency: 4,

    async testConnection(conn, signal) {
      if (!conn.apiKey || conn.apiKey.trim() === '') {
        return { ok: false, code: 'provider_auth', message: 'OpenRouter requires an API key' };
      }
      try {
        const result = await fetchJson(
          `${baseUrlOf(conn)}/models`,
          { method: 'GET', headers: authHeaders(conn) },
          fetchOptions(signal, TEST_TIMEOUT_MS),
        );
        const list = extractDataList(result.data);
        return { ok: true, modelCount: list.length };
      } catch (error) {
        if (error instanceof ApiError) {
          return { ok: false, code: error.code, message: error.message };
        }
        return {
          ok: false,
          code: 'provider_error',
          message: error instanceof Error ? error.message : 'Connection test failed.',
        };
      }
    },

    async discoverModels(conn, signal) {
      requireApiKey(conn);
      const baseUrl = baseUrlOf(conn);
      const urls = {
        models: `${baseUrl}/models`,
        images: `${baseUrl}/images/models`,
        videos: `${baseUrl}/videos/models`,
      };
      const entries = Object.entries(urls) as Array<[keyof typeof urls, string]>;

      const settled = await Promise.allSettled(
        entries.map(([, url]) =>
          fetchJson(
            url,
            { method: 'GET', headers: authHeaders(conn) },
            fetchOptions(signal, DISCOVERY_TIMEOUT_MS),
          ),
        ),
      );

      const warnings: string[] = [];
      const firstFailure = settled.find(
        (result): result is PromiseRejectedResult => result.status === 'rejected',
      );
      if (settled.every((result) => result.status === 'rejected')) {
        throw firstFailure?.reason ?? new ApiError(
          errorStatus('provider_error'),
          'provider_error',
          'Could not discover OpenRouter models.',
        );
      }

      const data: Record<keyof typeof urls, unknown> = {
        models: undefined,
        images: undefined,
        videos: undefined,
      };
      entries.forEach(([key, url], index) => {
        const result = settled[index]!;
        if (result.status === 'fulfilled') {
          data[key] = result.value.data;
        } else {
          const message = result.reason instanceof Error ? result.reason.message : String(result.reason);
          warnings.push(`Failed to fetch ${url}: ${message}`);
        }
      });

      const endpointJobs: Array<{ modelId: string; endpoints: string }> = [];
      const seenJobs = new Set<string>();
      for (const source of [data.models, data.images]) {
        for (const raw of extractDataList(source)) {
          if (!isRecord(raw)) continue;
          const modelId = typeof raw.id === 'string' ? raw.id : '';
          const endpoints = raw.endpoints;
          if (!modelId || typeof endpoints !== 'string' || endpoints.trim() === '') continue;
          const key = `${modelId}\u0000${endpoints}`;
          if (seenJobs.has(key)) continue;
          seenJobs.add(key);
          endpointJobs.push({ modelId, endpoints });
        }
      }

      const imageEndpoints: Record<string, unknown> = {};
      await runWithConcurrency(endpointJobs, ENDPOINT_CONCURRENCY, async (job) => {
        const url = resolveEndpointUrl(job.endpoints, baseUrl);
        if (!url) return;
        try {
          const result = await fetchJson(
            url,
            { method: 'GET', headers: authHeaders(conn) },
            fetchOptions(signal, DISCOVERY_TIMEOUT_MS),
          );
          imageEndpoints[job.modelId] = result.data;
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          warnings.push(`Failed to fetch endpoints for ${job.modelId}: ${message}`);
        }
      });

      const models = mapOpenRouterModels(
        {
          models: data.models,
          images: data.images,
          imageEndpoints,
          videos: data.videos,
        },
        conn.id,
        new Date(now()).toISOString(),
      );
      return { models, warnings };
    },

    previewRequest() {
      throw new ApiError(501, 'invalid_request', 'not implemented');
    },

    async execute() {
      throw new ApiError(501, 'invalid_request', 'not implemented');
    },
  };

  return adapter;
}
