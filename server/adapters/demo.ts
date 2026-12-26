import { readFileSync } from 'node:fs';
import path from 'node:path';
import { ApiError, errorStatus } from '../../shared/errors.ts';
import type { CompileReport, ModelDescriptor, RequestPreview } from '../../shared/types.ts';
import type {
  ChatMessage,
  ChatRequest,
  InputMeta,
  ProviderAdapter,
} from './types.ts';

export const DEMO_WARNING =
  'Demo mode returns bundled sample media; requested settings are simulated.';

const DEFAULT_IMAGE_DELAY_MS = 250;
const DEFAULT_VIDEO_DELAY_MS = 900;
const DEFAULT_IMAGE_ASPECT = '16:9';

interface DemoManifestImage {
  file: string;
  width: number;
  height: number;
  aspectRatio: string;
  name: string;
}

interface DemoManifestVideo {
  file: string;
  mime: string;
  sourceUrl: string;
  license: string;
}

interface DemoManifest {
  images: DemoManifestImage[];
  videos: DemoManifestVideo[];
}

export interface DemoAdapterOptions {
  assetsDir?: string;
  delayMs?: { image?: number; video?: number };
}

function createDemoImageDescriptor(nowIso: string): ModelDescriptor {
  return {
    connectionId: 'demo',
    modelId: 'demo-image',
    displayName: 'Demo Image',
    source: 'discovered',
    updatedAt: nowIso,
    image: {
      generate: true,
      edit: { references: { min: 1, max: 1 } },
      maxN: 4,
      aspectRatios: ['16:9', '3:4', '1:1'],
      resolutions: ['1K'],
      seed: true,
      negativePrompt: false,
      outputFormats: ['png'],
    },
  };
}

function createDemoVideoDescriptor(nowIso: string): ModelDescriptor {
  return {
    connectionId: 'demo',
    modelId: 'demo-video',
    displayName: 'Demo Video',
    source: 'discovered',
    updatedAt: nowIso,
    video: {
      textToVideo: true,
      imageToVideo: true,
      referenceToVideo: true,
      frameInputs: ['first_frame', 'last_frame'],
      maxReferenceImages: 2,
      tasks: ['generate'],
      durationsSec: [4, 6, 8],
      aspectRatios: ['16:9', '3:4', '1:1'],
      resolutions: ['1K'],
      generateAudio: true,
      seed: true,
    },
  };
}

function createDemoChatDescriptor(nowIso: string): ModelDescriptor {
  return {
    connectionId: 'demo',
    modelId: 'demo-chat',
    displayName: 'Demo Chat',
    source: 'discovered',
    updatedAt: nowIso,
    chat: { vision: false, tools: false },
  };
}

export function createDemoModels(nowIso: string): ModelDescriptor[] {
  return [
    createDemoImageDescriptor(nowIso),
    createDemoVideoDescriptor(nowIso),
    createDemoChatDescriptor(nowIso),
  ];
}

export function demoEnhancePrompt(prompt: string, kind: 'image' | 'video'): string {
  const subject = prompt.trim().length > 0 ? prompt : 'A quiet open field at first light';
  if (kind === 'video') {
    return `${subject} — slow cinematic push-in with gentle parallax, drifting light and natural motion, warm rim light, 24fps filmic movement, rich atmospheric depth.`;
  }
  return `${subject} — photographed on a 35mm lens at golden hour, soft directional light, shallow depth of field, delicate highlights and rich natural detail.`;
}

function messageText(message: ChatMessage): string {
  if (typeof message.content === 'string') return message.content;
  if (!Array.isArray(message.content)) return '';
  const parts: string[] = [];
  for (const part of message.content) {
    if (part.type === 'text' && typeof part.text === 'string') {
      parts.push(part.text);
    }
  }
  return parts.join(' ');
}

function enhanceKindFromMessages(messages: ChatMessage[]): 'image' | 'video' {
  const systemText = messages
    .filter((message) => message.role === 'system')
    .map((message) => messageText(message))
    .join('\n');
  return /\bvideo\b/i.test(systemText) ? 'video' : 'image';
}

function lastUserText(messages: ChatMessage[]): string {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!;
    if (message.role !== 'user') continue;
    const text = messageText(message).trim();
    if (text) return text;
  }
  return 'A quiet open field at first light';
}

function missingCapability(message: string, details?: unknown): ApiError {
  return new ApiError(
    errorStatus('missing_capability'),
    'missing_capability',
    message,
    details,
  );
}

function abortErrorFrom(signal: AbortSignal): Error {
  const reason = signal.reason;
  if (reason instanceof Error && reason.name === 'AbortError') return reason;
  const error = new Error('The operation was aborted.');
  error.name = 'AbortError';
  return error;
}

function waitAbortable(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(abortErrorFrom(signal));
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortErrorFrom(signal));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function hashText(text: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

function requestPrompt(report: CompileReport | Omit<CompileReport, 'request'>): string {
  return report.finalPrompt || report.prompt;
}

function seedOf(nativeParams: Record<string, unknown> | undefined): string {
  const seed = nativeParams?.seed;
  if (typeof seed === 'number' && Number.isFinite(seed)) return String(seed);
  if (typeof seed === 'string') return seed;
  return '';
}

function imageCountOf(nativeParams: Record<string, unknown> | undefined): number {
  const raw = nativeParams?.n;
  let count = 1;
  if (typeof raw === 'number' && Number.isFinite(raw)) count = Math.trunc(raw);
  else if (typeof raw === 'string' && /^\d+$/.test(raw.trim())) count = Number(raw.trim());
  return Math.min(4, Math.max(1, count));
}

function requestedAspect(nativeParams: Record<string, unknown> | undefined): string {
  const aspect = nativeParams?.aspectRatio;
  return typeof aspect === 'string' && aspect.trim() !== '' ? aspect : DEFAULT_IMAGE_ASPECT;
}

function mappedPreviewBody(
  report: CompileReport | Omit<CompileReport, 'request'>,
  inputs: InputMeta[],
): Record<string, unknown> {
  return {
    model: report.target.modelId,
    prompt: requestPrompt(report),
    nativeParams: { ...(report.nativeParams ?? {}) },
    inputs: inputs.map((input) => ({
      assetId: input.assetId,
      role: input.role,
      kind: input.kind,
      mime: input.mime ?? 'application/octet-stream',
      source: `[asset:${input.assetId} ${input.kind} input]`,
    })),
  };
}

export function createDemoAdapter(opts: DemoAdapterOptions = {}): ProviderAdapter {
  const assetsDir = opts.assetsDir ?? path.resolve(import.meta.dirname, '../demo-assets');
  const delayMs = {
    image: opts.delayMs?.image ?? DEFAULT_IMAGE_DELAY_MS,
    video: opts.delayMs?.video ?? DEFAULT_VIDEO_DELAY_MS,
  };
  let cachedManifest: DemoManifest | null = null;
  const cachedBytes = new Map<string, Uint8Array>();

  const loadManifest = (): DemoManifest => {
    if (cachedManifest) return cachedManifest;
    const raw = readFileSync(path.join(assetsDir, 'manifest.json'), 'utf8');
    cachedManifest = JSON.parse(raw) as DemoManifest;
    return cachedManifest;
  };

  const loadAsset = (file: string): Uint8Array => {
    const cached = cachedBytes.get(file);
    if (cached) return cached;
    const bytes = new Uint8Array(readFileSync(path.join(assetsDir, file)));
    cachedBytes.set(file, bytes);
    return bytes;
  };

  const adapter: ProviderAdapter = {
    kind: 'demo',
    defaultConcurrency: 1,

    async testConnection() {
      return { ok: true, modelCount: 3 };
    },

    async discoverModels(conn, signal) {
      if (signal?.aborted) throw abortErrorFrom(signal);
      const models = createDemoModels(new Date().toISOString()).map((model) => ({
        ...model,
        connectionId: conn.id,
      }));
      return { models, warnings: [] };
    },

    previewRequest(conn, report, inputs) {
      const kind = report.kind === 'video' ? 'videos' : 'images';
      const baseUrl = conn.baseUrl.replace(/\/+$/, '');
      return {
        adapter: 'demo',
        method: 'POST',
        url: `${baseUrl}/${kind}`,
        body: mappedPreviewBody(report, inputs),
      } satisfies RequestPreview;
    },

    async execute(_conn, report, inputs, ctx) {
      if (report.kind !== 'image' && report.kind !== 'video') {
        throw missingCapability('Demo mode supports image and video generation only.', {
          kind: report.kind,
        });
      }
      const descriptor = createDemoModels(new Date().toISOString()).find(
        (model) => model.modelId === report.target.modelId,
      );
      if (!descriptor || (report.kind === 'image' ? !descriptor.image : !descriptor.video)) {
        throw missingCapability('The selected demo model does not support this request.', {
          kind: report.kind,
          modelId: report.target.modelId,
        });
      }
      if (report.kind === 'image' && inputs.length > 0 && !descriptor.image?.edit) {
        throw missingCapability('The selected demo model does not support image edits.', {
          kind: report.kind,
          modelId: report.target.modelId,
        });
      }

      const manifest = loadManifest();
      if (report.kind === 'image') {
        await waitAbortable(delayMs.image, ctx.signal);
        const images = manifest.images;
        if (images.length === 0) {
          throw new ApiError(
            errorStatus('internal_error'),
            'internal_error',
            'Demo media manifest has no images.',
          );
        }
        const nativeParams = report.nativeParams ?? {};
        const aspect = requestedAspect(nativeParams);
        const matchingIndex = images.findIndex((image) => image.aspectRatio === aspect);
        const hash = hashText(`${requestPrompt(report)}:${seedOf(nativeParams)}`);
        const count = imageCountOf(nativeParams);
        const outputs = Array.from({ length: count }, (_, index) => {
          const image =
            images[
              matchingIndex >= 0 ? matchingIndex : (hash + index) % images.length
            ]!;
          return {
            kind: 'image' as const,
            bytes: loadAsset(image.file),
            mime: 'image/png',
            meta: { demo: true, sample: image.file },
          };
        });
        return { outputs, costActualUsd: 0, warnings: [DEMO_WARNING] };
      }

      await waitAbortable(delayMs.video, ctx.signal);
      const videos = manifest.videos;
      if (videos.length === 0) {
        throw new ApiError(
          errorStatus('internal_error'),
          'internal_error',
          'Demo media manifest has no videos.',
        );
      }
      const hash = hashText(
        `${requestPrompt(report)}:${seedOf(report.nativeParams ?? {})}`,
      );
      const clip = videos[hash % videos.length]!;
      return {
        outputs: [
          {
            kind: 'video',
            bytes: loadAsset(clip.file),
            mime: clip.mime,
            meta: { demo: true, sample: clip.file },
          },
        ],
        costActualUsd: 0,
        warnings: [DEMO_WARNING],
      };
    },

    async chat(_conn, req: ChatRequest, signal) {
      if (signal?.aborted) throw abortErrorFrom(signal);
      const kind = enhanceKindFromMessages(req.messages);
      return {
        text: demoEnhancePrompt(lastUserText(req.messages), kind),
        costActualUsd: 0,
      };
    },
  };

  return adapter;
}
