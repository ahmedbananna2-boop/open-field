import { ApiError, errorStatus } from '../../shared/errors.ts';
import type { CompileReport } from '../../shared/types.ts';
import { mapOpenRouterModels } from '../capabilities/openrouter.ts';
import { downloadBytes } from '../lib/download.ts';
import { fetchJson } from '../lib/fetch.ts';
import { redactSecrets, type SecretList } from '../lib/redact.ts';
import type {
  ConnectionSecret,
  InputMeta,
  LoadedInput,
  ProviderAdapter,
  RawOutput,
} from './types.ts';

const DEFAULT_MAX_BYTES = 64 * 1024 * 1024;
const TEST_TIMEOUT_MS = 8_000;
const DISCOVERY_TIMEOUT_MS = 15_000;
const ENDPOINT_CONCURRENCY = 6;
const SUBMIT_TIMEOUT_MS = 120_000;
const POLL_TIMEOUT_MS = 30_000;
const CHAT_TIMEOUT_MS = 120_000;
const AMBIGUOUS_MESSAGE =
  'Provider outcome unknown — check your provider dashboard before retrying.';
const NON_AMBIGUOUS_NETWORK_CODES = new Set([
  'ECONNREFUSED',
  'ENOTFOUND',
  'EHOSTUNREACH',
  'ENETUNREACH',
]);

const NATIVE_PARAM_FIELDS: ReadonlyArray<readonly [string, string]> = [
  ['aspectRatio', 'aspect_ratio'],
  ['resolution', 'resolution'],
  ['durationSec', 'duration'],
  ['generateAudio', 'generate_audio'],
  ['seed', 'seed'],
  ['quality', 'quality'],
  ['outputFormat', 'output_format'],
  ['negativePrompt', 'negative_prompt'],
  ['n', 'n'],
];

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

function basePathOf(baseUrl: string): string {
  try {
    return new URL(baseUrl).pathname.replace(/\/$/, '');
  } catch {
    return '';
  }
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

function secretsOf(conn: Pick<ConnectionSecret, 'apiKey' | 'headers'>): SecretList {
  return [conn.apiKey, ...Object.values(conn.headers ?? {})];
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

function invalidProviderResponse(message: string): ApiError {
  return new ApiError(
    errorStatus('invalid_provider_response'),
    'invalid_provider_response',
    message,
    undefined,
    false,
  );
}

function ambiguousSubmission(): ApiError {
  return new ApiError(504, 'ambiguous_submission', AMBIGUOUS_MESSAGE, undefined, false);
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

function assertProviderUrl(
  raw: unknown,
  conn: Pick<ConnectionSecret, 'baseUrl'>,
  kind: 'image' | 'video',
): string {
  if (typeof raw !== 'string' || raw.trim() === '') {
    throw invalidProviderResponse('Unexpected provider URL');
  }
  let url: URL;
  let base: URL;
  try {
    base = new URL(conn.baseUrl);
    const baseForRelative = conn.baseUrl.endsWith('/') ? conn.baseUrl : `${conn.baseUrl}/`;
    url = new URL(raw, baseForRelative);
  } catch {
    throw invalidProviderResponse('Unexpected provider URL');
  }
  const prefix =
    kind === 'image'
      ? `${basePathOf(conn.baseUrl)}/images/jobs/`
      : `${basePathOf(conn.baseUrl)}/videos/`;
  if (
    url.origin !== base.origin ||
    !url.pathname.startsWith(prefix) ||
    url.pathname.length <= prefix.length
  ) {
    throw invalidProviderResponse('Unexpected provider URL');
  }
  return url.toString();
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

function mappedNativeParams(nativeParams: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [source, target] of NATIVE_PARAM_FIELDS) {
    if (nativeParams[source] !== undefined) out[target] = nativeParams[source];
  }
  return out;
}

function promptOf(report: Omit<CompileReport, 'request'> | CompileReport): string {
  return report.finalPrompt || report.prompt;
}

function dataUrl(input: LoadedInput): string {
  const mime = input.mime || 'image/png';
  return `data:${mime};base64,${Buffer.from(input.bytes).toString('base64')}`;
}

function placeholderUrl(input: InputMeta): string {
  return `[asset:${input.assetId} image data URL]`;
}

function buildImageAsyncBody(report: CompileReport): Record<string, unknown> {
  return {
    model: report.target.modelId,
    prompt: promptOf(report),
    ...mappedNativeParams(report.nativeParams ?? {}),
  };
}

function pickImageEditDetails(inputs: LoadedInput[]): unknown[] | undefined {
  let count = 0;
  let picked: unknown[] | undefined;
  for (const input of inputs) {
    const details = input.meta?.openrouterImageEditDetails;
    if (Array.isArray(details) && details.length > 0) {
      count += 1;
      picked = [details[0]];
    }
  }
  return count === 1 ? picked : undefined;
}

function buildImageEditBody(report: CompileReport, inputs: LoadedInput[]): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model: report.target.modelId,
    prompt: promptOf(report),
    ...mappedNativeParams(report.nativeParams ?? {}),
    response_format: 'url',
    input_references: inputs.map((input) => ({
      type: 'image_url',
      image_url: { url: dataUrl(input) },
    })),
  };
  const editDetails = pickImageEditDetails(inputs);
  if (editDetails) body.image_edit_details = editDetails;
  return body;
}

function buildVideoBody(report: CompileReport, inputs: LoadedInput[]): Record<string, unknown> {
  const frames = inputs.filter(
    (input) => input.role === 'first_frame' || input.role === 'last_frame',
  );
  const references = inputs.filter((input) => input.role === 'reference');
  if (frames.length > 0 && references.length > 0) {
    throw new ApiError(
      errorStatus('invalid_request'),
      'invalid_request',
      'Cannot mix frame inputs with reference inputs.',
    );
  }
  const body: Record<string, unknown> = {
    model: report.target.modelId,
    prompt: promptOf(report),
    ...mappedNativeParams(report.nativeParams ?? {}),
  };
  if (frames.length > 0) {
    body.frame_images = frames.map((input) => ({
      type: 'image_url',
      image_url: { url: dataUrl(input) },
      frame_type: input.role,
    }));
  } else if (references.length > 0) {
    body.input_references = references.map((input) => ({
      type: 'image_url',
      image_url: { url: dataUrl(input) },
    }));
  }
  return body;
}

function decodeBase64(value: string): Uint8Array {
  const raw = value.startsWith('data:') ? value.slice(value.indexOf(',') + 1) : value;
  return new Uint8Array(Buffer.from(raw, 'base64'));
}

function sniffMime(bytes: Uint8Array, kind: 'image' | 'video'): string {
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'image/png';
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    bytes.length >= 6 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38
  ) {
    return 'image/gif';
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp';
  }
  if (
    bytes.length >= 12 &&
    bytes[4] === 0x66 &&
    bytes[5] === 0x74 &&
    bytes[6] === 0x79 &&
    bytes[7] === 0x70
  ) {
    return 'video/mp4';
  }
  if (bytes.length >= 4 && bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) {
    return 'video/webm';
  }
  return kind === 'video' ? 'video/mp4' : 'image/png';
}

function numericUsageCost(data: unknown): number | null {
  if (!isRecord(data) || !isRecord(data.usage)) return null;
  const cost = data.usage.cost;
  return typeof cost === 'number' && Number.isFinite(cost) ? cost : null;
}

function providerMessageOf(data: unknown, fallback: string): string {
  if (!isRecord(data)) return fallback;
  const nested = data.error;
  if (typeof nested === 'string' && nested.trim() !== '') return nested;
  if (isRecord(nested) && typeof nested.message === 'string' && nested.message.trim() !== '') {
    return nested.message;
  }
  if (typeof data.message === 'string' && data.message.trim() !== '') return data.message;
  return fallback;
}

function extractChatText(data: unknown): string {
  if (!isRecord(data)) {
    throw invalidProviderResponse('Provider returned an unexpected chat response.');
  }
  const choices = data.choices;
  if (!Array.isArray(choices) || choices.length === 0) {
    throw invalidProviderResponse('Provider returned no chat choices.');
  }
  const first = choices[0];
  if (!isRecord(first)) {
    throw invalidProviderResponse('Provider returned an unexpected chat choice.');
  }
  const message = first.message;
  if (!isRecord(message)) {
    throw invalidProviderResponse('Provider returned no chat message.');
  }
  const content = message.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const part of content) {
      if (typeof part === 'string') {
        parts.push(part);
      } else if (isRecord(part) && typeof part.text === 'string') {
        parts.push(part.text);
      }
    }
    return parts.join('');
  }
  throw invalidProviderResponse('Provider returned an unexpected chat message content.');
}

function mapSubmitError(error: unknown): never {
  if (error instanceof ApiError) {
    if (error.code === 'provider_timeout') throw ambiguousSubmission();
    if (error.code === 'connection_failed') {
      const details = isRecord(error.details) ? error.details : undefined;
      const networkCode = typeof details?.networkCode === 'string' ? details.networkCode : undefined;
      if (networkCode && NON_AMBIGUOUS_NETWORK_CODES.has(networkCode)) throw error;
      throw ambiguousSubmission();
    }
    throw error;
  }
  throw error;
}

export function createOpenRouterAdapter(opts: OpenRouterAdapterOptions = {}): ProviderAdapter {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const maxBytes = opts.maxBytes ?? DEFAULT_MAX_BYTES;
  const allowPrivateDownloads = opts.allowPrivateDownloads ?? false;
  const now = opts.now ?? Date.now;

  const fetchOptions = (signal: AbortSignal | undefined, timeoutMs: number) => ({
    signal,
    timeoutMs,
    maxBytes,
    fetchImpl,
  });

  const postJson = async (
    conn: ConnectionSecret,
    url: string,
    body: Record<string, unknown>,
    signal: AbortSignal | undefined,
    timeoutMs: number,
  ): Promise<unknown> => {
    try {
      const result = await fetchJson(
        url,
        {
          method: 'POST',
          headers: authHeaders(conn, { 'Content-Type': 'application/json' }),
          body: JSON.stringify(body),
        },
        fetchOptions(signal, timeoutMs),
      );
      return result.data;
    } catch (error) {
      mapSubmitError(error);
    }
  };

  const downloadImage = async (url: string, signal: AbortSignal): Promise<Uint8Array> => {
    return downloadBytes(url, {
      maxBytes,
      signal,
      fetchImpl,
      allowPrivate: allowPrivateDownloads,
      redirects: 'follow',
    });
  };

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
        throw (
          firstFailure?.reason ??
          new ApiError(
            errorStatus('provider_error'),
            'provider_error',
            'Could not discover OpenRouter models.',
          )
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
          const message =
            result.reason instanceof Error ? result.reason.message : String(result.reason);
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

    previewRequest(conn, report, inputs) {
      const baseUrl = baseUrlOf(conn);
      if (report.kind === 'video') {
        const frames = inputs.filter(
          (input) => input.role === 'first_frame' || input.role === 'last_frame',
        );
        const references = inputs.filter((input) => input.role === 'reference');
        if (frames.length > 0 && references.length > 0) {
          throw new ApiError(
            errorStatus('invalid_request'),
            'invalid_request',
            'Cannot mix frame inputs with reference inputs.',
          );
        }
        const body: Record<string, unknown> = {
          model: report.target.modelId,
          prompt: promptOf(report),
          ...mappedNativeParams(report.nativeParams ?? {}),
        };
        if (frames.length > 0) {
          body.frame_images = frames.map((input) => ({
            type: 'image_url',
            image_url: { url: placeholderUrl(input) },
            frame_type: input.role,
          }));
        } else if (references.length > 0) {
          body.input_references = references.map((input) => ({
            type: 'image_url',
            image_url: { url: placeholderUrl(input) },
          }));
        }
        return {
          adapter: 'openrouter',
          method: 'POST',
          url: `${baseUrl}/videos`,
          body,
        };
      }

      if (inputs.length === 0) {
        return {
          adapter: 'openrouter',
          method: 'POST',
          url: `${baseUrl}/images/jobs`,
          body: {
            model: report.target.modelId,
            prompt: promptOf(report),
            ...mappedNativeParams(report.nativeParams ?? {}),
          },
        };
      }

      return {
        adapter: 'openrouter',
        method: 'POST',
        url: `${baseUrl}/images`,
        body: {
          model: report.target.modelId,
          prompt: promptOf(report),
          ...mappedNativeParams(report.nativeParams ?? {}),
          response_format: 'url',
          input_references: inputs.map((input) => ({
            type: 'image_url',
            image_url: { url: placeholderUrl(input) },
          })),
        },
      };
    },

    async execute(conn, report, inputs, ctx) {
      requireApiKey(conn);
      const baseUrl = baseUrlOf(conn);

      if (report.kind === 'video') {
        const body = buildVideoBody(report, inputs);
        const data = await postJson(
          conn,
          `${baseUrl}/videos`,
          body,
          ctx.signal,
          SUBMIT_TIMEOUT_MS,
        );
        if (
          !isRecord(data) ||
          typeof data.id !== 'string' ||
          data.id.trim() === '' ||
          typeof data.polling_url !== 'string'
        ) {
          throw invalidProviderResponse('Provider returned an invalid video job.');
        }
        const pollingUrl = assertProviderUrl(data.polling_url, conn, 'video');
        return {
          outputs: [],
          providerJob: {
            providerJobId: data.id,
            pollingUrl,
            pollKind: 'video',
            submittedAt: now(),
          },
        };
      }

      if (inputs.length === 0) {
        const data = await postJson(
          conn,
          `${baseUrl}/images/jobs`,
          buildImageAsyncBody(report),
          ctx.signal,
          SUBMIT_TIMEOUT_MS,
        );
        if (
          !isRecord(data) ||
          typeof data.id !== 'string' ||
          data.id.trim() === '' ||
          typeof data.polling_url !== 'string'
        ) {
          throw invalidProviderResponse('Provider returned an invalid image job.');
        }
        const pollingUrl = assertProviderUrl(data.polling_url, conn, 'image');
        return {
          outputs: [],
          providerJob: {
            providerJobId: data.id,
            pollingUrl,
            pollKind: 'image',
            submittedAt: now(),
          },
        };
      }

      const data = await postJson(
        conn,
        `${baseUrl}/images`,
        buildImageEditBody(report, inputs),
        ctx.signal,
        SUBMIT_TIMEOUT_MS,
      );
      if (!isRecord(data) || !Array.isArray(data.data)) {
        throw invalidProviderResponse('Provider returned an unexpected image response.');
      }
      if (data.data.length === 0) {
        throw invalidProviderResponse('Provider returned no images.');
      }
      const outputs: RawOutput[] = [];
      for (const item of data.data) {
        if (!isRecord(item)) {
          throw invalidProviderResponse('Provider returned an invalid image item.');
        }
        let bytes: Uint8Array;
        if (typeof item.b64_json === 'string' && item.b64_json.length > 0) {
          bytes = decodeBase64(item.b64_json);
        } else if (typeof item.url === 'string' && item.url.trim() !== '') {
          bytes = await downloadImage(item.url, ctx.signal);
        } else {
          throw invalidProviderResponse('Provider returned an image without url or b64_json.');
        }
        const output: RawOutput = {
          kind: 'image',
          bytes,
          mime: sniffMime(bytes, 'image'),
        };
        if (item.image_edit_details !== undefined) {
          output.meta = { openrouterImageEditDetails: item.image_edit_details };
        }
        outputs.push(output);
      }
      return {
        outputs,
        costActualUsd: numericUsageCost(data),
      };
    },

    async pollJob(conn, ref, ctx) {
      requireApiKey(conn);
      const url = assertProviderUrl(ref.pollingUrl, conn, ref.pollKind);
      const result = await fetchJson(
        url,
        { method: 'GET', headers: authHeaders(conn) },
        fetchOptions(ctx.signal, POLL_TIMEOUT_MS),
      );
      const data = result.data;
      if (!isRecord(data)) {
        throw invalidProviderResponse('Provider returned an unexpected job status.');
      }
      const status = data.status;

      if (status === 'pending') return { status: 'pending' };
      if (status === 'in_progress') return { status: 'running' };

      if (ref.pollKind === 'image') {
        if (status === 'failed') {
          const message = redactSecrets(
            providerMessageOf(data, 'Provider image job failed.'),
            secretsOf(conn),
          );
          return { status: 'failed', error: { message } };
        }
        if (status !== 'completed') {
          throw invalidProviderResponse('Provider job returned an unknown status.');
        }
        const urls = data.urls;
        if (
          !Array.isArray(urls) ||
          urls.length === 0 ||
          urls.some((url) => typeof url !== 'string' || url.trim() === '')
        ) {
          throw invalidProviderResponse('Provider returned no image URLs.');
        }
        const outputs: RawOutput[] = [];
        for (const imageUrl of urls as string[]) {
          const bytes = await downloadImage(imageUrl, ctx.signal);
          outputs.push({ kind: 'image', bytes, mime: sniffMime(bytes, 'image') });
        }
        return {
          status: 'completed',
          outputs,
          costActualUsd: numericUsageCost(data),
        };
      }

      if (status === 'failed' || status === 'cancelled' || status === 'expired') {
        const message = redactSecrets(
          providerMessageOf(data, `Provider video job ${status}.`),
          secretsOf(conn),
        );
        return { status: 'failed', error: { message } };
      }
      if (status !== 'completed') {
        throw invalidProviderResponse('Provider job returned an unknown status.');
      }
      const videoUrls = data.unsigned_urls;
      if (
        !Array.isArray(videoUrls) ||
        videoUrls.length === 0 ||
        videoUrls.some((url) => typeof url !== 'string' || url.trim() === '')
      ) {
        throw invalidProviderResponse('Provider returned no video URLs.');
      }
      const outputs: RawOutput[] = [];
      for (const rawVideoUrl of videoUrls as string[]) {
        const validated = assertProviderUrl(rawVideoUrl, conn, 'video');
        const bytes = await downloadBytes(validated, {
          headers: authHeaders(conn),
          maxBytes,
          signal: ctx.signal,
          fetchImpl,
          allowPrivate: allowPrivateDownloads,
          sameOriginOf: new URL(conn.baseUrl).origin,
          redirects: 'error',
        });
        outputs.push({ kind: 'video', bytes, mime: sniffMime(bytes, 'video') });
      }
      return {
        status: 'completed',
        outputs,
        costActualUsd: numericUsageCost(data),
      };
    },

    async chat(conn, req, signal) {
      requireApiKey(conn);
      const body: Record<string, unknown> = {
        model: req.model,
        messages: req.messages,
        stream: false,
      };
      if (req.temperature !== undefined) body.temperature = req.temperature;
      const maxTokens = req.max_tokens ?? req.maxTokens;
      if (maxTokens !== undefined) body.max_tokens = maxTokens;
      const result = await fetchJson(
        `${baseUrlOf(conn)}/chat/completions`,
        {
          method: 'POST',
          headers: authHeaders(conn, { 'Content-Type': 'application/json' }),
          body: JSON.stringify(body),
        },
        fetchOptions(signal, CHAT_TIMEOUT_MS),
      );
      return {
        text: extractChatText(result.data),
        costActualUsd: numericUsageCost(result.data),
      };
    },
  };

  return adapter;
}
