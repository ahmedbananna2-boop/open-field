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
  const prompt = i.prompt.trim();

  if (i.characterId !== undefined && typeof i.characterId !== 'string') {
    return fail('invalid_request', 'Intent characterId must be a string.');
  }
  const characterId =
    typeof i.characterId === 'string' && i.characterId.trim().length > 0
      ? i.characterId.trim()
      : undefined;

  if (i.negativePrompt !== undefined && typeof i.negativePrompt !== 'string') {
    return fail('invalid_request', 'Negative prompt must be a string.');
  }
  const negativePrompt =
    typeof i.negativePrompt === 'string' && i.negativePrompt.trim().length > 0
      ? i.negativePrompt.trim()
      : undefined;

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

  // Controls: trim strings, enforce the 300-character limit, and drop blanks so
  // the compiler only sees meaningful values. Unknown control fields are rejected.
  let normalizedControls: GenerationIntent['controls'] | undefined;
  if (i.controls !== undefined) {
    if (!isRecord(i.controls)) {
      return fail('invalid_request', 'Intent controls must be an object.');
    }
    const rawControls = i.controls as Record<string, unknown>;
    const allowedControlKeys = [
      'lookId',
      'cameraMoveIds',
      'lens',
      'lighting',
      'palette',
      'filmStock',
    ] as const;
    for (const key of Object.keys(rawControls)) {
      if (!(allowedControlKeys as readonly string[]).includes(key)) {
        return fail('invalid_request', `Unknown controls field "${key}".`);
      }
    }
    const controls: NonNullable<GenerationIntent['controls']> = {};

    if (rawControls.lookId !== undefined) {
      if (typeof rawControls.lookId !== 'string') {
        return fail('invalid_request', 'controls.lookId must be a string.');
      }
      if ([...rawControls.lookId.trim()].length > 300) {
        return fail('invalid_request', 'controls.lookId must not exceed 300 characters.');
      }
      if (rawControls.lookId.trim().length > 0) {
        controls.lookId = rawControls.lookId.trim();
      }
    }

    if (rawControls.cameraMoveIds !== undefined) {
      if (!Array.isArray(rawControls.cameraMoveIds)) {
        return fail('invalid_request', 'controls.cameraMoveIds must be an array of strings.');
      }
      const moves: string[] = [];
      for (const rawMove of rawControls.cameraMoveIds) {
        if (typeof rawMove !== 'string') {
          return fail('invalid_request', 'controls.cameraMoveIds must contain only strings.');
        }
        const move = rawMove.trim();
        if (move.length === 0) {
          return fail('invalid_request', 'controls.cameraMoveIds must not contain empty values.');
        }
        if ([...move].length > 300) {
          return fail(
            'invalid_request',
            'controls.cameraMoveIds entries must not exceed 300 characters.',
          );
        }
        moves.push(move);
      }
      if (moves.length > 0) {
        controls.cameraMoveIds = moves;
      }
    }

    for (const field of ['lens', 'lighting', 'palette', 'filmStock'] as const) {
      const rawValue = rawControls[field];
      if (rawValue === undefined) {
        continue;
      }
      if (typeof rawValue !== 'string') {
        return fail('invalid_request', `controls.${field} must be a string.`);
      }
      const cleaned = rawValue.trim();
      if ([...cleaned].length > 300) {
        return fail('invalid_request', `controls.${field} must not exceed 300 characters.`);
      }
      if (cleaned.length > 0) {
        controls[field] = cleaned;
      }
    }

    if (Object.keys(controls).length > 0) {
      normalizedControls = controls;
    }
  }

  const normalized: GenerationIntent = {
    kind,
    prompt,
    ...(characterId !== undefined ? { characterId } : {}),
    ...(negativePrompt !== undefined ? { negativePrompt } : {}),
    ...(inputs.length > 0 ? { inputs } : {}),
    ...(normalizedControls !== undefined ? { controls: normalizedControls } : {}),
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
  if (intent.characterId !== undefined && typeof intent.characterId !== 'string') {
    throw new ApiError(400, 'invalid_request', 'Intent characterId must be a string.');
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

// ---------------------------------------------------------------------------
// Manual capability overrides
// ---------------------------------------------------------------------------

function overridePath(base: string, key: string): string {
  return base.length > 0 ? `${base}.${key}` : key;
}

function invalidOverride(path: string, message: string): never {
  throw new ApiError(400, 'invalid_request', `Invalid overrides at ${path}: ${message}`, { path });
}

function hasOwn(source: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(source, key);
}

function asOverrideObject(value: unknown, path: string): Record<string, unknown> {
  if (!isRecord(value)) {
    invalidOverride(path, 'must be an object.');
  }
  return value;
}

function assertAllowedOverrideKeys(
  source: Record<string, unknown>,
  allowed: readonly string[],
  basePath: string,
): void {
  for (const key of Object.keys(source)) {
    if (!allowed.includes(key)) {
      invalidOverride(overridePath(basePath, key), 'is not a recognized override field.');
    }
  }
}

function readBoolean(value: unknown, path: string): boolean {
  if (typeof value !== 'boolean') {
    invalidOverride(path, 'must be a boolean.');
  }
  return value;
}

function readNonNegativeInteger(value: unknown, path: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    invalidOverride(path, 'must be a non-negative integer.');
  }
  return value;
}

function readNonNegativeNumber(value: unknown, path: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    invalidOverride(path, 'must be a non-negative number.');
  }
  return value;
}

function readStringArray(value: unknown, path: string): string[] {
  if (!Array.isArray(value)) {
    invalidOverride(path, 'must be an array of strings.');
  }
  return value.map((item, index) => {
    if (typeof item !== 'string' || item.trim().length === 0) {
      invalidOverride(`${path}[${index}]`, 'must be a non-empty string.');
    }
    return item;
  });
}

function readPositiveNumberArray(value: unknown, path: string): number[] {
  if (!Array.isArray(value)) {
    invalidOverride(path, 'must be an array of numbers.');
  }
  return value.map((item, index) => {
    if (typeof item !== 'number' || !Number.isFinite(item) || item <= 0) {
      invalidOverride(`${path}[${index}]`, 'must be a positive number.');
    }
    return item;
  });
}

function readLiteralArray(
  value: unknown,
  path: string,
  allowed: readonly string[],
): string[] {
  if (!Array.isArray(value)) {
    invalidOverride(path, 'must be an array.');
  }
  return value.map((item, index) => {
    if (typeof item !== 'string' || !allowed.includes(item)) {
      invalidOverride(`${path}[${index}]`, `must be one of ${allowed.join(', ')}.`);
    }
    return item;
  });
}

function copyBooleanFields(
  source: Record<string, unknown>,
  fields: readonly string[],
  basePath: string,
  target: Record<string, unknown>,
): void {
  for (const field of fields) {
    if (!hasOwn(source, field)) {
      continue;
    }
    target[field] = readBoolean(source[field], overridePath(basePath, field));
  }
}

function sanitizeChatOverrides(value: unknown, basePath: string): Record<string, unknown> {
  const source = asOverrideObject(value, basePath);
  const fields = ['vision', 'tools', 'streaming'] as const;
  assertAllowedOverrideKeys(source, fields, basePath);
  const out: Record<string, unknown> = {};
  copyBooleanFields(source, fields, basePath, out);
  return out;
}

function sanitizeImageEditOverrides(value: unknown, basePath: string): Record<string, unknown> {
  const source = asOverrideObject(value, basePath);
  assertAllowedOverrideKeys(source, ['references', 'mask', 'strength'], basePath);
  const referencesPath = overridePath(basePath, 'references');
  if (!hasOwn(source, 'references')) {
    invalidOverride(referencesPath, 'is required.');
  }
  const references = asOverrideObject(source.references, referencesPath);
  assertAllowedOverrideKeys(references, ['min', 'max'], referencesPath);
  if (!hasOwn(references, 'min')) {
    invalidOverride(`${referencesPath}.min`, 'is required.');
  }
  if (!hasOwn(references, 'max')) {
    invalidOverride(`${referencesPath}.max`, 'is required.');
  }
  const min = readNonNegativeInteger(references.min, `${referencesPath}.min`);
  const max = readNonNegativeInteger(references.max, `${referencesPath}.max`);
  if (min > max) {
    invalidOverride(`${referencesPath}.min`, 'must be less than or equal to max.');
  }
  const out: Record<string, unknown> = { references: { min, max } };
  if (hasOwn(source, 'mask')) {
    out.mask = readBoolean(source.mask, overridePath(basePath, 'mask'));
  }
  if (hasOwn(source, 'strength')) {
    out.strength = readBoolean(source.strength, overridePath(basePath, 'strength'));
  }
  return out;
}

function sanitizeImageOverrides(value: unknown, basePath: string): Record<string, unknown> {
  const source = asOverrideObject(value, basePath);
  const fields = [
    'generate',
    'edit',
    'maxN',
    'aspectRatios',
    'resolutions',
    'sizes',
    'seed',
    'negativePrompt',
    'quality',
    'outputFormats',
  ] as const;
  assertAllowedOverrideKeys(source, fields, basePath);
  const out: Record<string, unknown> = {};
  copyBooleanFields(source, ['generate', 'seed', 'negativePrompt'], basePath, out);
  if (hasOwn(source, 'edit')) {
    out.edit = sanitizeImageEditOverrides(source.edit, overridePath(basePath, 'edit'));
  }
  if (hasOwn(source, 'maxN')) {
    out.maxN = readNonNegativeInteger(source.maxN, overridePath(basePath, 'maxN'));
  }
  for (const field of ['aspectRatios', 'resolutions', 'sizes', 'quality', 'outputFormats'] as const) {
    if (hasOwn(source, field)) {
      out[field] = readStringArray(source[field], overridePath(basePath, field));
    }
  }
  return out;
}

const FRAME_ROLES = ['first_frame', 'last_frame'] as const;
const VIDEO_TASKS = ['generate', 'edit', 'extend'] as const;

function sanitizeVideoOverrides(value: unknown, basePath: string): Record<string, unknown> {
  const source = asOverrideObject(value, basePath);
  const fields = [
    'textToVideo',
    'imageToVideo',
    'referenceToVideo',
    'frameInputs',
    'maxReferenceImages',
    'maxReferenceVideos',
    'referenceAudio',
    'tasks',
    'durationsSec',
    'aspectRatios',
    'resolutions',
    'generateAudio',
    'seed',
  ] as const;
  assertAllowedOverrideKeys(source, fields, basePath);
  const out: Record<string, unknown> = {};
  copyBooleanFields(
    source,
    ['textToVideo', 'imageToVideo', 'referenceToVideo', 'referenceAudio', 'generateAudio', 'seed'],
    basePath,
    out,
  );
  if (hasOwn(source, 'frameInputs')) {
    out.frameInputs = readLiteralArray(
      source.frameInputs,
      overridePath(basePath, 'frameInputs'),
      FRAME_ROLES,
    );
  }
  if (hasOwn(source, 'tasks')) {
    out.tasks = readLiteralArray(source.tasks, overridePath(basePath, 'tasks'), VIDEO_TASKS);
  }
  for (const field of ['maxReferenceImages', 'maxReferenceVideos'] as const) {
    if (hasOwn(source, field)) {
      out[field] = readNonNegativeInteger(source[field], overridePath(basePath, field));
    }
  }
  if (hasOwn(source, 'durationsSec')) {
    out.durationsSec = readPositiveNumberArray(
      source.durationsSec,
      overridePath(basePath, 'durationsSec'),
    );
  }
  for (const field of ['aspectRatios', 'resolutions'] as const) {
    if (hasOwn(source, field)) {
      out[field] = readStringArray(source[field], overridePath(basePath, field));
    }
  }
  return out;
}

function sanitizeAudioOverrides(value: unknown, basePath: string): Record<string, unknown> {
  const source = asOverrideObject(value, basePath);
  const fields = ['speech', 'music', 'sfx', 'voiceClone'] as const;
  assertAllowedOverrideKeys(source, fields, basePath);
  const out: Record<string, unknown> = {};
  copyBooleanFields(source, ['music', 'sfx', 'voiceClone'], basePath, out);
  if (hasOwn(source, 'speech')) {
    const speechPath = overridePath(basePath, 'speech');
    const speech = asOverrideObject(source.speech, speechPath);
    assertAllowedOverrideKeys(speech, ['voices', 'formats'], speechPath);
    const outSpeech: Record<string, unknown> = {};
    for (const field of ['voices', 'formats'] as const) {
      if (hasOwn(speech, field)) {
        outSpeech[field] = readStringArray(speech[field], overridePath(speechPath, field));
      }
    }
    out.speech = outSpeech;
  }
  return out;
}

function sanitizePricingOverrides(value: unknown, basePath: string): Record<string, unknown> {
  const source = asOverrideObject(value, basePath);
  assertAllowedOverrideKeys(source, ['image', 'video', 'chat'], basePath);
  const out: Record<string, unknown> = {};

  if (hasOwn(source, 'image')) {
    const imagePath = overridePath(basePath, 'image');
    const image = asOverrideObject(source.image, imagePath);
    assertAllowedOverrideKeys(
      image,
      ['perImageUsd', 'byResolutionUsd', 'perMegapixelUsd'],
      imagePath,
    );
    const outImage: Record<string, unknown> = {};
    for (const field of ['perImageUsd', 'perMegapixelUsd'] as const) {
      if (hasOwn(image, field)) {
        outImage[field] = readNonNegativeNumber(image[field], overridePath(imagePath, field));
      }
    }
    if (hasOwn(image, 'byResolutionUsd')) {
      const mapPath = overridePath(imagePath, 'byResolutionUsd');
      const map = asOverrideObject(image.byResolutionUsd, mapPath);
      const outMap: Record<string, number> = {};
      for (const [key, entry] of Object.entries(map)) {
        outMap[key] = readNonNegativeNumber(entry, overridePath(mapPath, key));
      }
      outImage.byResolutionUsd = outMap;
    }
    out.image = outImage;
  }

  if (hasOwn(source, 'video')) {
    const videoPath = overridePath(basePath, 'video');
    const video = asOverrideObject(source.video, videoPath);
    assertAllowedOverrideKeys(video, ['perSecond'], videoPath);
    const listPath = overridePath(videoPath, 'perSecond');
    if (!hasOwn(video, 'perSecond')) {
      invalidOverride(listPath, 'is required.');
    }
    if (!Array.isArray(video.perSecond)) {
      invalidOverride(listPath, 'must be an array.');
    }
    const perSecond = video.perSecond.map((entry, index) => {
      const entryPath = `${listPath}[${index}]`;
      const record = asOverrideObject(entry, entryPath);
      assertAllowedOverrideKeys(record, ['resolutions', 'audio', 'usdPerSecond'], entryPath);
      const outEntry: Record<string, unknown> = {};
      if (hasOwn(record, 'resolutions')) {
        outEntry.resolutions = readStringArray(
          record.resolutions,
          overridePath(entryPath, 'resolutions'),
        );
      }
      if (hasOwn(record, 'audio')) {
        outEntry.audio = readBoolean(record.audio, overridePath(entryPath, 'audio'));
      }
      if (!hasOwn(record, 'usdPerSecond')) {
        invalidOverride(overridePath(entryPath, 'usdPerSecond'), 'is required.');
      }
      outEntry.usdPerSecond = readNonNegativeNumber(
        record.usdPerSecond,
        overridePath(entryPath, 'usdPerSecond'),
      );
      return outEntry;
    });
    out.video = { perSecond };
  }

  if (hasOwn(source, 'chat')) {
    const chatPath = overridePath(basePath, 'chat');
    const chat = asOverrideObject(source.chat, chatPath);
    assertAllowedOverrideKeys(chat, ['inputPerMTokUsd', 'outputPerMTokUsd'], chatPath);
    const outChat: Record<string, unknown> = {};
    for (const field of ['inputPerMTokUsd', 'outputPerMTokUsd'] as const) {
      if (hasOwn(chat, field)) {
        outChat[field] = readNonNegativeNumber(chat[field], overridePath(chatPath, field));
      }
    }
    out.chat = outChat;
  }

  return out;
}

/**
 * Validate untrusted manual capability overrides. Only fields declared in
 * ModelDescriptor sections are allowed; unknown keys, wrong types, negative
 * numbers, unknown frame roles/tasks, and reversed reference ranges throw
 * `ApiError(400, 'invalid_request')` with `details.path` naming the offense.
 *
 * Returns `null` for `null`, `undefined`, or an empty `{}` (no override).
 */
export function sanitizeCapabilityOverrides(input: unknown): CapabilityOverrides | null {
  if (input === null || input === undefined) {
    return null;
  }
  const source = asOverrideObject(input, 'overrides');
  const sections = ['chat', 'image', 'video', 'audio', 'pricing'] as const;
  assertAllowedOverrideKeys(source, sections, '');
  const out: Record<string, unknown> = {};
  for (const section of sections) {
    if (!hasOwn(source, section)) {
      continue;
    }
    const value = source[section];
    if (value === null || value === undefined) {
      continue;
    }
    switch (section) {
      case 'chat':
        out.chat = sanitizeChatOverrides(value, 'chat');
        break;
      case 'image':
        out.image = sanitizeImageOverrides(value, 'image');
        break;
      case 'video':
        out.video = sanitizeVideoOverrides(value, 'video');
        break;
      case 'audio':
        out.audio = sanitizeAudioOverrides(value, 'audio');
        break;
      case 'pricing':
        out.pricing = sanitizePricingOverrides(value, 'pricing');
        break;
    }
  }
  if (Object.keys(out).length === 0) {
    return null;
  }
  return out as CapabilityOverrides;
}
