import { ApiError, type ErrorCode } from './errors.ts';
import type {
  CapabilityOverrides,
  GenerationIntent,
  InputRole,
  ModelDescriptor,
  Target,
} from './types.ts';

export type ValidationResult =
  | { ok: true; normalized: GenerationIntent }
  | { ok: false; error: { code: ErrorCode; message: string; details?: unknown } };

function fail(code: ErrorCode, message: string, details?: unknown): ValidationResult {
  if (details !== undefined) {
    return { ok: false, error: { code, message, details } };
  }
  return { ok: false, error: { code, message } };
}

const INPUT_ROLES: readonly InputRole[] = ['reference', 'first_frame', 'last_frame'];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Validate a generation intent against a model descriptor.
 *
 * Returns a normalized intent (image n defaults to 1) or a typed error with
 * supported alternatives in `details.supported` for unsupported values.
 */
export function validateIntent(intent: unknown, descriptor: ModelDescriptor): ValidationResult {
  if (!isRecord(intent)) {
    return fail('invalid_request', 'Intent must be an object.');
  }

  const i = intent as Partial<GenerationIntent>;

  if (typeof i.prompt !== 'string' || i.prompt.trim().length === 0) {
    return fail('invalid_request', 'Prompt must be a non-empty string.');
  }
  if (i.prompt.length > 8000) {
    return fail('invalid_request', 'Prompt must not exceed 8000 characters.');
  }
  if (i.kind !== 'image' && i.kind !== 'video') {
    return fail('invalid_request', 'Intent kind must be "image" or "video".');
  }
  const kind = i.kind;

  const rawInputs = i.inputs ?? [];
  if (!Array.isArray(rawInputs)) {
    return fail('invalid_request', 'Intent inputs must be an array.');
  }
  const inputs: Array<{ assetId: string; role: InputRole }> = [];
  const seenAssets = new Set<string>();
  for (const raw of rawInputs) {
    if (!isRecord(raw) || typeof raw.assetId !== 'string' || raw.assetId.trim() === '') {
      return fail('invalid_request', 'Each input needs a non-empty assetId.');
    }
    if (typeof raw.role !== 'string' || !INPUT_ROLES.includes(raw.role as InputRole)) {
      return fail('invalid_request', 'Input role must be reference, first_frame, or last_frame.');
    }
    if (seenAssets.has(raw.assetId)) {
      return fail('invalid_request', 'Duplicate input assetId.', { assetId: raw.assetId });
    }
    seenAssets.add(raw.assetId);
    inputs.push({ assetId: raw.assetId, role: raw.role as InputRole });
  }

  if (i.output !== undefined && !isRecord(i.output)) {
    return fail('invalid_request', 'Intent output must be an object.');
  }
  const rawOutput: Record<string, unknown> = { ...(i.output ?? {}) };
  const nValue = rawOutput.n;
  if (nValue !== undefined && (typeof nValue !== 'number' || !Number.isInteger(nValue) || nValue < 1)) {
    return fail('unsupported_value', 'n must be a positive integer.', { supported: { min: 1 } });
  }
  const seedValue = rawOutput.seed;
  if (seedValue !== undefined && (typeof seedValue !== 'number' || !Number.isInteger(seedValue))) {
    return fail('unsupported_value', 'seed must be an integer.', { supported: 'integer' });
  }
  const durationValue = rawOutput.durationSec;
  if (durationValue !== undefined && (typeof durationValue !== 'number' || !Number.isFinite(durationValue) || durationValue <= 0)) {
    return fail('unsupported_value', 'durationSec must be a positive number.', { supported: 'positive number' });
  }

  if (i.target !== undefined) {
    if (!isRecord(i.target) || (i.target.mode !== 'auto' && i.target.mode !== 'pinned')) {
      return fail('invalid_request', 'Intent target must be {mode:"auto"} or a pinned target.');
    }
    if (i.target.mode === 'pinned') {
      if (typeof i.target.connectionId !== 'string' || typeof i.target.modelId !== 'string') {
        return fail('invalid_request', 'Pinned target requires connectionId and modelId.');
      }
    }
  }

  const output: GenerationIntent['output'] = {};

  if (kind === 'image') {
    const img = descriptor.image;
    if (!img) {
      return fail('missing_capability', 'Model does not support image generation.');
    }

    for (const input of inputs) {
      if (input.role !== 'reference') {
        return fail('unsupported_value', 'Frame inputs are only supported for video.', { supported: ['reference'] });
      }
    }

    if (inputs.length === 0) {
      if (img.generate === false) {
        return fail('missing_capability', 'Model does not support text-to-image generation.');
      }
    } else {
      if (!img.edit || !img.edit.references) {
        return fail('missing_capability', 'Model does not support reference image inputs.');
      }
      const min = img.edit.references.min ?? 0;
      const max = img.edit.references.max ?? Number.POSITIVE_INFINITY;
      if (inputs.length < min || inputs.length > max) {
        return fail(
          'unsupported_value',
          `This model accepts ${min}–${Number.isFinite(max) ? max : 'many'} reference image(s).`,
          { supported: { min, max: Number.isFinite(max) ? max : null } },
        );
      }
    }

    const n = (nValue as number | undefined) ?? 1;
    if (n > 1 && (img.maxN === undefined || n > img.maxN)) {
      return fail('unsupported_value', `This model produces at most ${img.maxN ?? 1} image(s) per request.`, {
        supported: img.maxN ?? 1,
      });
    }
    output.n = n;

    if (rawOutput.aspectRatio !== undefined) {
      const value = rawOutput.aspectRatio;
      if (typeof value !== 'string' || !img.aspectRatios || img.aspectRatios.length === 0 || !img.aspectRatios.includes(value)) {
        return fail('unsupported_value', 'Unsupported aspect ratio.', {
          supported: img.aspectRatios ?? [],
        });
      }
      output.aspectRatio = value;
    }
    if (rawOutput.resolution !== undefined) {
      const value = rawOutput.resolution;
      if (typeof value !== 'string' || !img.resolutions || img.resolutions.length === 0 || !img.resolutions.includes(value)) {
        return fail('unsupported_value', 'Unsupported resolution.', {
          supported: img.resolutions ?? [],
        });
      }
      output.resolution = value;
    }
    if (rawOutput.quality !== undefined) {
      const value = rawOutput.quality;
      if (typeof value !== 'string' || !img.quality || img.quality.length === 0 || !img.quality.includes(value)) {
        return fail('unsupported_value', 'Unsupported quality.', { supported: img.quality ?? [] });
      }
      output.quality = value;
    }
    if (rawOutput.outputFormat !== undefined) {
      const value = rawOutput.outputFormat;
      if (typeof value !== 'string' || !img.outputFormats || img.outputFormats.length === 0 || !img.outputFormats.includes(value)) {
        return fail('unsupported_value', 'Unsupported output format.', { supported: img.outputFormats ?? [] });
      }
      output.outputFormat = value;
    }
    if (seedValue !== undefined) {
      if (img.seed !== true) {
        return fail('unsupported_value', 'This model does not support seed.', { supported: false });
      }
      output.seed = seedValue as number;
    }
    if (rawOutput.generateAudio === true) {
      return fail('unsupported_value', 'generateAudio is only supported for video.', { supported: false });
    }
    if (durationValue !== undefined) {
      return fail('unsupported_value', 'durationSec is only supported for video.', { supported: null });
    }
  } else {
    const vid = descriptor.video;
    if (!vid) {
      return fail('missing_capability', 'Model does not support video generation.');
    }

    const frames = inputs.filter((inp) => inp.role === 'first_frame' || inp.role === 'last_frame');
    const refs = inputs.filter((inp) => inp.role === 'reference');
    if (frames.length > 0 && refs.length > 0) {
      return fail('invalid_request', 'Cannot mix frame inputs with reference inputs.');
    }

    if (inputs.length === 0) {
      if (vid.textToVideo === false) {
        return fail('missing_capability', 'Model does not support text-to-video generation.');
      }
    } else if (frames.length > 0) {
      const supportedFrames = vid.frameInputs ?? [];
      for (const frame of frames) {
        if (!supportedFrames.includes(frame.role as 'first_frame' | 'last_frame')) {
          return fail('unsupported_value', `Frame role ${frame.role} is not supported.`, {
            supported: supportedFrames,
          });
        }
      }
      if (frames.filter((f) => f.role === 'first_frame').length > 1) {
        return fail('unsupported_value', 'Only one first_frame input is allowed.', { supported: 1 });
      }
      if (frames.filter((f) => f.role === 'last_frame').length > 1) {
        return fail('unsupported_value', 'Only one last_frame input is allowed.', { supported: 1 });
      }
      if (vid.imageToVideo === false) {
        return fail('missing_capability', 'Model does not support image-to-video generation.');
      }
    } else if (refs.length > 0) {
      if (vid.referenceToVideo === false) {
        return fail('missing_capability', 'Model does not support reference-to-video generation.');
      }
      const maxRef = vid.maxReferenceImages ?? 0;
      if (refs.length > maxRef) {
        return fail('unsupported_value', `At most ${maxRef} reference image(s) are supported.`, {
          supported: maxRef,
        });
      }
    }

    if (durationValue !== undefined) {
      if (!vid.durationsSec || vid.durationsSec.length === 0 || !vid.durationsSec.includes(durationValue as number)) {
        return fail('unsupported_value', 'Unsupported duration.', { supported: vid.durationsSec ?? [] });
      }
      output.durationSec = durationValue as number;
    }
    if (rawOutput.resolution !== undefined) {
      const value = rawOutput.resolution;
      if (typeof value !== 'string' || !vid.resolutions || vid.resolutions.length === 0 || !vid.resolutions.includes(value)) {
        return fail('unsupported_value', 'Unsupported resolution.', { supported: vid.resolutions ?? [] });
      }
      output.resolution = value;
    }
    if (rawOutput.aspectRatio !== undefined) {
      const value = rawOutput.aspectRatio;
      if (typeof value !== 'string' || !vid.aspectRatios || vid.aspectRatios.length === 0 || !vid.aspectRatios.includes(value)) {
        return fail('unsupported_value', 'Unsupported aspect ratio.', { supported: vid.aspectRatios ?? [] });
      }
      output.aspectRatio = value;
    }
    if (rawOutput.generateAudio === true) {
      if (vid.generateAudio !== true) {
        return fail('unsupported_value', 'This model does not support audio generation.', { supported: false });
      }
      output.generateAudio = true;
    } else if (rawOutput.generateAudio === false) {
      output.generateAudio = false;
    }
    if (seedValue !== undefined) {
      if (vid.seed !== true) {
        return fail('unsupported_value', 'This model does not support seed.', { supported: false });
      }
      output.seed = seedValue as number;
    }
  }

  if (typeof rawOutput.negativePrompt === 'string') {
    // Negative prompts are handled by the compiler (native or prompt-guided).
  }

  const normalized: GenerationIntent = {
    kind,
    prompt: i.prompt,
    ...(typeof i.negativePrompt === 'string' ? { negativePrompt: i.negativePrompt } : {}),
    ...(inputs.length > 0 ? { inputs } : {}),
    ...(i.controls !== undefined ? { controls: i.controls } : {}),
    output,
    target: (i.target as Target | undefined) ?? { mode: 'auto' },
  };

  return { ok: true, normalized };
}

export function assertIntentShape(intent: unknown): asserts intent is GenerationIntent {
  if (!isRecord(intent)) {
    throw new ApiError(400, 'invalid_request', 'Intent must be an object.');
  }
  if (intent.kind !== 'image' && intent.kind !== 'video') {
    throw new ApiError(400, 'invalid_request', 'Intent kind must be "image" or "video".');
  }
  if (typeof intent.prompt !== 'string') {
    throw new ApiError(400, 'invalid_request', 'Intent prompt must be a string.');
  }
  if (intent.inputs !== undefined && !Array.isArray(intent.inputs)) {
    throw new ApiError(400, 'invalid_request', 'Intent inputs must be an array.');
  }
  if (intent.controls !== undefined && !isRecord(intent.controls)) {
    throw new ApiError(400, 'invalid_request', 'Intent controls must be an object.');
  }
  if (intent.output !== undefined && !isRecord(intent.output)) {
    throw new ApiError(400, 'invalid_request', 'Intent output must be an object.');
  }
  if (intent.target !== undefined) {
    const target = intent.target;
    if (!isRecord(target) || (target.mode !== 'auto' && target.mode !== 'pinned')) {
      throw new ApiError(400, 'invalid_request', 'Intent target must be {mode:"auto"} or a pinned target.');
    }
    if (target.mode === 'pinned' && (typeof target.connectionId !== 'string' || typeof target.modelId !== 'string')) {
      throw new ApiError(400, 'invalid_request', 'Pinned target requires connectionId and modelId.');
    }
  }
}

const OVERRIDE_SECTIONS = ['chat', 'image', 'video', 'audio', 'pricing'] as const;

/**
 * Apply manual overrides on top of a discovered descriptor. Overrides replace
 * whole sections; untouched sections keep following discovery. The result is
 * stamped `source: 'manual'` when at least one section is overridden.
 */
export function applyOverrides(
  base: ModelDescriptor,
  overrides?: CapabilityOverrides | null,
): ModelDescriptor {
  if (overrides === null || overrides === undefined) {
    return base;
  }
  const result: ModelDescriptor = { ...base };
  let applied = false;
  for (const section of OVERRIDE_SECTIONS) {
    const value = overrides[section];
    if (value !== undefined && value !== null) {
      (result as unknown as Record<string, unknown>)[section] = { ...(value as Record<string, unknown>) };
      applied = true;
    }
  }
  if (applied) {
    result.source = 'manual';
  }
  return result;
}

/** Merge override patches per section, keeping sections that are not in the patch. */
export function deepMergeOverrides(
  existing: CapabilityOverrides,
  patch: CapabilityOverrides,
): CapabilityOverrides {
  const result: Record<string, Record<string, unknown>> = {};
  for (const section of OVERRIDE_SECTIONS) {
    const current = existing[section];
    if (current !== undefined && current !== null) {
      result[section] = { ...(current as Record<string, unknown>) };
    }
  }
  for (const section of OVERRIDE_SECTIONS) {
    const value = patch[section];
    if (value === undefined || value === null) {
      continue;
    }
    result[section] = {
      ...(result[section] ?? {}),
      ...(value as Record<string, unknown>),
    };
  }
  return result as CapabilityOverrides;
}

/**
 * Whether a base URL points to a local or private-network service.
 * `demo://local` counts as local.
 */
export function isLocalBaseUrl(url: string): boolean {
  if (url === 'demo://local') {
    return true;
  }
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return false;
  }
  const hostname = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (hostname === 'localhost' || hostname === '::1' || hostname.endsWith('.local')) {
    return true;
  }
  if (hostname === '0.0.0.0') {
    return true;
  }
  if (/^127\./.test(hostname)) return true;
  if (/^10\./.test(hostname)) return true;
  if (/^192\.168\./.test(hostname)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(hostname)) return true;
  if (/^169\.254\./.test(hostname)) return true;
  if (/^f[cd][0-9a-f]{2}:/.test(hostname)) return true;
  return false;
}

/**
 * Map an aspect ratio + resolution tier to a pixel size for OpenAI-compatible
 * image endpoints. Square images use the tier edge (1K=1024, 2K=2048, 4K=4096);
 * non-square images use 1536px at 1K and scale by tier.
 */
export function openAiImageSize(
  aspectRatio: string | undefined,
  resolution: string | undefined,
): string {
  if (!aspectRatio || !resolution) {
    return '1024x1024';
  }
  const match = /^(\d+):(\d+)$/.exec(aspectRatio);
  if (!match) {
    return '1024x1024';
  }
  const w = Number(match[1]);
  const h = Number(match[2]);
  if (!Number.isInteger(w) || !Number.isInteger(h) || w <= 0 || h <= 0) {
    return '1024x1024';
  }
  const scale = resolution === '1K' ? 1 : resolution === '2K' ? 2 : resolution === '4K' ? 4 : null;
  if (scale === null) {
    return '1024x1024';
  }
  if (w === h) {
    const edge = 1024 * scale;
    return `${edge}x${edge}`;
  }
  const longEdge = 1536 * scale;
  const shortRaw = w > h ? (longEdge * h) / w : (longEdge * w) / h;
  const shortEdge = Math.max(8, Math.round(shortRaw / 8) * 8);
  return w > h ? `${longEdge}x${shortEdge}` : `${shortEdge}x${longEdge}`;
}
