import { ApiError, errorStatus } from '../../shared/errors.ts';
import { isLocalBaseUrl, openAiImageSize } from '../../shared/capabilities.ts';
import type { CompileReport, Connection, ModelDescriptor, RequestPreview } from '../../shared/types.ts';
import { inferOpenAiModel } from '../capabilities/infer.ts';
import { downloadBytes } from '../lib/download.ts';
import { fetchJson, httpError } from '../lib/fetch.ts';
import type {
  ChatRequest,
  ChatResult,
  ConnectionSecret,
  ConnectionTestResult,
  DiscoveryResult,
  InputMeta,
  LoadedInput,
  ProviderAdapter,
  ProviderResult,
  RawOutput,
} from './types.ts';

const DEFAULT_MAX_BYTES = 64 * 1024 * 1024;
const TEST_TIMEOUT_MS = 8_000;
const DISCOVERY_TIMEOUT_MS = 15_000;
const IMAGE_TIMEOUT_MS = 120_000;
const CHAT_TIMEOUT_MS = 120_000;
const SPEECH_TIMEOUT_MS = 120_000;

export interface OpenAiAdapterOptions {
  fetchImpl?: typeof fetch;
  maxBytes?: number;
  allowPrivateDownloads?: boolean;
}

export interface OpenAiSpeechInput {
  model: string;
  input: string;
  voice: string;
  responseFormat?: string;
}

export interface OpenAiSpeechRequest {
  url: string;
  headers: Record<string, string>;
  body: { model: string; input: string; voice: string; response_format: string };
}

function joinUrl(baseUrl: string, route: string): string {
  return `${baseUrl.replace(/\/+$/, '')}${route}`;
}

function authHeaders(
  conn: Pick<Connection, 'headers'> & { apiKey?: string | null },
  extra?: Record<string, string>,
): Record<string, string> {
  const headers: Record<string, string> = { ...(conn.headers ?? {}) };
  if (conn.apiKey) {
    headers.Authorization = `Bearer ${conn.apiKey}`;
  }
  if (extra) Object.assign(headers, extra);
  return headers;
}

function invalidResponse(message: string): ApiError {
  return new ApiError(
    errorStatus('invalid_provider_response'),
    'invalid_provider_response',
    message,
    undefined,
    false,
  );
}

function parseModelList(data: unknown): Array<{ id: string }> {
  if (typeof data !== 'object' || data === null || !Array.isArray((data as { data?: unknown }).data)) {
    throw invalidResponse('Provider returned an unexpected models list.');
  }
  const models: Array<{ id: string }> = [];
  for (const item of (data as { data: unknown[] }).data) {
    if (typeof item !== 'object' || item === null) continue;
    const id = (item as { id?: unknown }).id;
    if (typeof id !== 'string' || id.trim() === '') continue;
    models.push({ id });
  }
  return models;
}

function captureAbortError(): Error {
  const error = new Error('The operation was aborted');
  error.name = 'AbortError';
  return error;
}

function sniffImageMime(bytes: Uint8Array): string {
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
  return 'image/png';
}

function nativeParamsOf(report: Omit<CompileReport, 'request'>): Record<string, unknown> {
  return report.nativeParams ?? {};
}

function imageSizeFor(params: Record<string, unknown>): string {
  return openAiImageSize(
    typeof params.aspectRatio === 'string' ? params.aspectRatio : undefined,
    typeof params.resolution === 'string' ? params.resolution : undefined,
  );
}

function imageNFor(params: Record<string, unknown>): number {
  return typeof params.n === 'number' && Number.isInteger(params.n) && params.n > 0 ? params.n : 1;
}

function buildImageJsonBody(report: Omit<CompileReport, 'request'>): Record<string, unknown> {
  const params = nativeParamsOf(report);
  const body: Record<string, unknown> = {
    model: report.target.modelId,
    prompt: report.finalPrompt ?? report.prompt,
    n: imageNFor(params),
    size: imageSizeFor(params),
    response_format: 'b64_json',
  };
  if (params.seed !== undefined) body.seed = params.seed;
  if (params.negativePrompt !== undefined) body.negative_prompt = params.negativePrompt;
  return body;
}

function buildEditForm(report: Omit<CompileReport, 'request'>, inputs: LoadedInput[]): FormData {
  const params = nativeParamsOf(report);
  const form = new FormData();
  form.append('model', report.target.modelId);
  form.append('prompt', report.finalPrompt ?? report.prompt);
  form.append('n', String(imageNFor(params)));
  form.append('size', imageSizeFor(params));
  for (let index = 0; index < inputs.length; index += 1) {
    const input = inputs[index]!;
    const mime = input.mime || 'image/png';
    const ext = input.ext || 'png';
    form.append(
      'image[]',
      new Blob([new Uint8Array(input.bytes)], { type: mime }),
      `input-${index}.${ext}`,
    );
  }
  if (params.seed !== undefined) form.append('seed', String(params.seed));
  if (params.negativePrompt !== undefined) {
    form.append('negative_prompt', String(params.negativePrompt));
  }
  return form;
}

function extractChatText(data: unknown): string {
  if (typeof data !== 'object' || data === null) {
    throw invalidResponse('Provider returned an unexpected chat response.');
  }
  const choices = (data as { choices?: unknown }).choices;
  if (!Array.isArray(choices) || choices.length === 0) {
    throw invalidResponse('Provider returned no chat choices.');
  }
  const first = choices[0];
  if (typeof first !== 'object' || first === null) {
    throw invalidResponse('Provider returned an unexpected chat choice.');
  }
  const message = (first as { message?: unknown }).message;
  if (typeof message !== 'object' || message === null) {
    throw invalidResponse('Provider returned no chat message.');
  }
  const content = (message as { content?: unknown }).content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const part of content) {
      if (typeof part === 'string') {
        parts.push(part);
      } else if (typeof part === 'object' && part !== null) {
        const text = (part as { text?: unknown }).text;
        if (typeof text === 'string') parts.push(text);
      }
    }
    return parts.join('');
  }
  throw invalidResponse('Provider returned an unexpected chat message content.');
}

function extractImageResponseItems(data: unknown): unknown[] {
  if (typeof data !== 'object' || data === null || !Array.isArray((data as { data?: unknown }).data)) {
    throw invalidResponse('Provider returned an unexpected image response.');
  }
  const items = (data as { data: unknown[] }).data;
  if (items.length === 0) {
    throw invalidResponse('Provider returned no images.');
  }
  return items;
}

/**
 * Build the JSON request for an OpenAI-compatible speech endpoint.
 * Exported for Phase 2 use; tested in Task 5.
 */
export function buildOpenAiSpeechRequest(
  conn: ConnectionSecret | Connection,
  req: OpenAiSpeechInput,
  baseUrl: string = conn.baseUrl,
): OpenAiSpeechRequest {
  const apiKey = 'apiKey' in conn ? conn.apiKey : null;
  const headers = authHeaders({ headers: conn.headers, apiKey });
  headers['Content-Type'] = 'application/json';
  return {
    url: joinUrl(baseUrl, '/audio/speech'),
    headers,
    body: {
      model: req.model,
      input: req.input,
      voice: req.voice,
      response_format: req.responseFormat ?? 'mp3',
    },
  };
}

/** Execute an OpenAI-compatible speech request and return the audio bytes. */
export async function executeSpeech(
  conn: ConnectionSecret,
  req: OpenAiSpeechInput,
  opts: {
    baseUrl?: string;
    signal?: AbortSignal;
    fetchImpl?: typeof fetch;
    maxBytes?: number;
  } = {},
): Promise<{ bytes: Uint8Array; mime: string }> {
  const built = buildOpenAiSpeechRequest(conn, req, opts.baseUrl ?? conn.baseUrl);
  const fetchImpl = opts.fetchImpl ?? fetch;
  const maxBytes = opts.maxBytes ?? DEFAULT_MAX_BYTES;
  if (opts.signal?.aborted) throw captureAbortError();

  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, SPEECH_TIMEOUT_MS);
  const onAbort = () => controller.abort();
  opts.signal?.addEventListener('abort', onAbort, { once: true });

  const secrets = [conn.apiKey ?? '', ...Object.values(conn.headers ?? {})];
  try {
    let response: Response;
    try {
      response = await fetchImpl(built.url, {
        method: 'POST',
        headers: built.headers,
        body: JSON.stringify(built.body),
        redirect: 'manual',
        signal: controller.signal,
      });
    } catch (error) {
      if (timedOut) {
        throw new ApiError(
          errorStatus('provider_timeout'),
          'provider_timeout',
          'Speech request timed out.',
          undefined,
          true,
        );
      }
      if (opts.signal?.aborted || (error as { name?: string })?.name === 'AbortError') {
        throw captureAbortError();
      }
      const networkCode = ((error as { cause?: { code?: string } })?.cause?.code ??
        (error as { code?: string })?.code) as string | undefined;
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
      );
    }
    if (!response.ok) {
      let text = '';
      try {
        text = await response.text();
      } catch {
        // ignore body read failure
      }
      throw httpError(response.status, text, response.headers, secrets);
    }

    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength > maxBytes) {
      throw new ApiError(
        errorStatus('provider_response_too_large'),
        'provider_response_too_large',
        `Speech response exceeded ${maxBytes} bytes.`,
      );
    }
    const format = built.body.response_format;
    const contentType = response.headers.get('content-type')?.split(';')[0]?.trim();
    const fallbackMime =
      format === 'wav'
        ? 'audio/wav'
        : format === 'opus'
          ? 'audio/opus'
          : format === 'aac'
            ? 'audio/aac'
            : format === 'flac'
              ? 'audio/flac'
              : 'audio/mpeg';
    return { bytes, mime: contentType || fallbackMime };
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener('abort', onAbort);
  }
}

export function createOpenAiAdapter(opts: OpenAiAdapterOptions = {}): ProviderAdapter {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const maxBytes = opts.maxBytes ?? DEFAULT_MAX_BYTES;
  const allowPrivateDownloads = opts.allowPrivateDownloads ?? false;

  const fetchOpts = (signal?: AbortSignal) => ({
    signal,
    maxBytes,
    fetchImpl,
  });

  const downloadGeneratedImage = async (
    rawUrl: string,
    conn: ConnectionSecret,
    signal: AbortSignal,
  ): Promise<Uint8Array> => {
    let target: URL;
    try {
      target = new URL(rawUrl, conn.baseUrl);
    } catch {
      throw invalidResponse('Provider returned an invalid image URL.');
    }
    let base: URL;
    try {
      base = new URL(conn.baseUrl);
    } catch {
      base = target;
    }
    if (target.origin === base.origin) {
      return downloadBytes(target.toString(), {
        headers: authHeaders(conn),
        maxBytes,
        signal,
        fetchImpl,
        allowPrivate: true,
        sameOriginOf: conn.baseUrl,
        redirects: 'follow',
      });
    }
    return downloadBytes(target.toString(), {
      maxBytes,
      signal,
      fetchImpl,
      allowPrivate: allowPrivateDownloads,
      redirects: 'follow',
    });
  };

  const parseImageOutputs = async (
    data: unknown,
    conn: ConnectionSecret,
    signal: AbortSignal,
  ): Promise<RawOutput[]> => {
    const items = extractImageResponseItems(data);
    const outputs: RawOutput[] = [];
    for (const item of items) {
      if (typeof item !== 'object' || item === null) {
        throw invalidResponse('Provider returned an invalid image item.');
      }
      const record = item as Record<string, unknown>;
      if (typeof record.b64_json === 'string' && record.b64_json.length > 0) {
        const raw = record.b64_json.startsWith('data:')
          ? record.b64_json.slice(record.b64_json.indexOf(',') + 1)
          : record.b64_json;
        const bytes = new Uint8Array(Buffer.from(raw, 'base64'));
        if (bytes.byteLength === 0) {
          throw invalidResponse('Provider returned an empty image.');
        }
        outputs.push({ kind: 'image', bytes, mime: sniffImageMime(bytes) });
      } else if (typeof record.url === 'string' && record.url.trim() !== '') {
        const bytes = await downloadGeneratedImage(record.url, conn, signal);
        outputs.push({ kind: 'image', bytes, mime: sniffImageMime(bytes) });
      } else {
        throw invalidResponse('Provider returned an image without b64_json or url.');
      }
    }
    return outputs;
  };

  return {
    kind: 'openai',
    defaultConcurrency: 1,

    async testConnection(conn: ConnectionSecret, signal?: AbortSignal): Promise<ConnectionTestResult> {
      try {
        const result = await fetchJson(
          joinUrl(conn.baseUrl, '/models'),
          { method: 'GET', headers: authHeaders(conn) },
          { ...fetchOpts(signal), timeoutMs: TEST_TIMEOUT_MS },
        );
        const models = parseModelList(result.data);
        return { ok: true, modelCount: models.length };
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

    async discoverModels(conn: ConnectionSecret, signal?: AbortSignal): Promise<DiscoveryResult> {
      const result = await fetchJson(
        joinUrl(conn.baseUrl, '/models'),
        { method: 'GET', headers: authHeaders(conn) },
        { ...fetchOpts(signal), timeoutMs: DISCOVERY_TIMEOUT_MS },
      );
      const list = parseModelList(result.data);
      const models: ModelDescriptor[] = [];
      const excluded: string[] = [];
      for (const { id } of list) {
        const descriptor = inferOpenAiModel(conn.id, id);
        if (descriptor) {
          models.push(descriptor);
        } else {
          excluded.push(id);
        }
      }
      const warnings =
        excluded.length > 0
          ? [`Excluded ${excluded.length} unsupported model(s): ${excluded.join(', ')}`]
          : [];
      return { models, warnings };
    },

    previewRequest(conn: Connection, report, inputs: InputMeta[]): RequestPreview {
      if (report.kind !== 'image') {
        throw new ApiError(
          errorStatus('missing_capability'),
          'missing_capability',
          'This model does not support video generation.',
        );
      }
      const params = nativeParamsOf(report);
      const baseBody = buildImageJsonBody(report);
      if (inputs.length === 0) {
        return {
          adapter: 'openai',
          method: 'POST',
          url: joinUrl(conn.baseUrl, '/images/generations'),
          body: baseBody,
        };
      }
      const editBody: Record<string, unknown> = {
        model: report.target.modelId,
        prompt: report.finalPrompt ?? report.prompt,
        n: imageNFor(params),
        size: imageSizeFor(params),
        'image[]': `[multipart: image[] = ${inputs.length} file(s)]`,
      };
      if (params.seed !== undefined) editBody.seed = params.seed;
      if (params.negativePrompt !== undefined) editBody.negative_prompt = params.negativePrompt;
      return {
        adapter: 'openai',
        method: 'POST',
        url: joinUrl(conn.baseUrl, '/images/edits'),
        body: editBody,
      };
    },

    async execute(conn: ConnectionSecret, report, inputs: LoadedInput[], ctx): Promise<ProviderResult> {
      if (report.kind !== 'image') {
        throw new ApiError(
          errorStatus('missing_capability'),
          'missing_capability',
          'This model does not support video generation.',
        );
      }
      let data: unknown;
      if (inputs.length === 0) {
        const result = await fetchJson(
          joinUrl(conn.baseUrl, '/images/generations'),
          {
            method: 'POST',
            headers: authHeaders(conn, { 'Content-Type': 'application/json' }),
            body: JSON.stringify(buildImageJsonBody(report)),
          },
          { ...fetchOpts(ctx.signal), timeoutMs: IMAGE_TIMEOUT_MS },
        );
        data = result.data;
      } else {
        const form = buildEditForm(report, inputs);
        const result = await fetchJson(
          joinUrl(conn.baseUrl, '/images/edits'),
          {
            method: 'POST',
            headers: authHeaders(conn),
            body: form,
          },
          { ...fetchOpts(ctx.signal), timeoutMs: IMAGE_TIMEOUT_MS },
        );
        data = result.data;
      }
      const outputs = await parseImageOutputs(data, conn, ctx.signal);
      return {
        outputs,
        costActualUsd: isLocalBaseUrl(conn.baseUrl) ? 0 : null,
      };
    },

    async chat(conn: ConnectionSecret, req: ChatRequest, signal?: AbortSignal): Promise<ChatResult> {
      const body: Record<string, unknown> = {
        model: req.model,
        messages: req.messages,
        stream: false,
      };
      if (req.temperature !== undefined) body.temperature = req.temperature;
      const maxTokens = req.max_tokens ?? req.maxTokens;
      if (maxTokens !== undefined) body.max_tokens = maxTokens;

      const result = await fetchJson(
        joinUrl(conn.baseUrl, '/chat/completions'),
        {
          method: 'POST',
          headers: authHeaders(conn, { 'Content-Type': 'application/json' }),
          body: JSON.stringify(body),
        },
        { ...fetchOpts(signal), timeoutMs: CHAT_TIMEOUT_MS },
      );
      return {
        text: extractChatText(result.data),
        costActualUsd: isLocalBaseUrl(conn.baseUrl) ? 0 : null,
      };
    },
  };
}
