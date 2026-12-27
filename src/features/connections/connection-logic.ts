import { CONNECTION_TEMPLATES } from '../../../shared/connection-templates.ts';
import { favoriteKey } from '../../../shared/types.ts';
import type {
  AdapterKind,
  CapabilityOverrides,
  Connection,
  GenerationKind,
  ModelDescriptor,
  ModelRecord,
} from '../../../shared/types.ts';

export interface ConnectionDraft {
  templateId?: string;
  name: string;
  adapter: AdapterKind;
  baseUrl: string;
  apiKey: string;
  removeKey: boolean;
  headers: Array<{ key: string; value: string }>;
  enabled: boolean;
  routingPriority: number;
  concurrency: number;
}

export interface ConnectionPayload {
  name: string;
  adapter: AdapterKind;
  baseUrl: string;
  apiKey?: string | null;
  headers: Record<string, string>;
  enabled: boolean;
  routingPriority: number;
  concurrency: number;
}

export type BuildConnectionResult =
  | { ok: true; payload: ConnectionPayload }
  | { ok: false; errors: Record<string, string> };

const ADAPTERS: readonly AdapterKind[] = ['openai', 'openrouter', 'demo'];
const DEFAULT_CONCURRENCY: Record<AdapterKind, number> = {
  openai: 1,
  openrouter: 2,
  demo: 1,
};
const FORBIDDEN_HEADERS = new Set([
  'host',
  'content-length',
  'transfer-encoding',
  'connection',
  'upgrade',
  'authorization',
]);
const HEADER_NAME_RE = /^[A-Za-z0-9!#$%&'*+\-.^_`|~]+$/;

function templateOrDefault(templateId: string) {
  return (
    CONNECTION_TEMPLATES.find((template) => template.id === templateId) ??
    CONNECTION_TEMPLATES.find((template) => template.id === 'custom')!
  );
}

export function draftFromTemplate(templateId: string): ConnectionDraft {
  const template = templateOrDefault(templateId);
  return {
    templateId: template.id,
    name: template.name,
    adapter: template.adapter,
    baseUrl: template.baseUrl,
    apiKey: '',
    removeKey: false,
    headers: [],
    enabled: true,
    routingPriority: 100,
    concurrency: DEFAULT_CONCURRENCY[template.adapter],
  };
}

export function draftFromConnection(connection: Connection): ConnectionDraft {
  return {
    templateId: undefined,
    name: connection.name,
    adapter: connection.adapter,
    baseUrl: connection.baseUrl,
    apiKey: '',
    removeKey: false,
    headers: Object.entries(connection.headers).map(([key, value]) => ({ key, value })),
    enabled: connection.enabled,
    routingPriority: connection.routingPriority,
    concurrency: connection.concurrency,
  };
}

export function normalizeClientBaseUrl(
  raw: string,
  adapter: AdapterKind,
): { ok: true; baseUrl: string } | { ok: false; message: string } {
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  if (adapter === 'demo') {
    if (trimmed === '' || /^demo:\/\/local\/?$/i.test(trimmed)) {
      return { ok: true, baseUrl: 'demo://local' };
    }
    return {
      ok: false,
      message: 'Demo connections use demo://local as their base URL.',
    };
  }
  if (trimmed === '') {
    return { ok: false, message: 'Base URL is required.' };
  }
  const hasControl = [...trimmed].some((char) => {
    const code = char.codePointAt(0) ?? 0;
    return code <= 0x1f || code === 0x7f;
  });
  if (hasControl || /\s/.test(trimmed)) {
    return {
      ok: false,
      message: 'Base URL must not contain whitespace or control characters.',
    };
  }
  if (trimmed.includes('?') || trimmed.includes('#')) {
    return { ok: false, message: 'Base URL must not include a query string or fragment.' };
  }
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return { ok: false, message: 'Base URL must be an http:// or https:// URL.' };
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return { ok: false, message: 'Base URL must be an http:// or https:// URL.' };
  }
  if (url.username !== '' || url.password !== '') {
    return { ok: false, message: 'Base URL must not include credentials.' };
  }
  if (!url.hostname) {
    return { ok: false, message: 'Base URL must be an http:// or https:// URL.' };
  }
  const pathname = url.pathname.replace(/\/+$/, '');
  return { ok: true, baseUrl: `${url.protocol}//${url.host}${pathname}` };
}

export function buildConnectionPayload(
  draft: ConnectionDraft,
  mode: 'create' | 'update',
): BuildConnectionResult {
  const errors: Record<string, string> = {};
  const name = typeof draft.name === 'string' ? draft.name.trim() : '';
  if (name.length === 0 || name.length > 80) {
    errors.name = 'Name must be 1–80 characters.';
  }

  const adapter = draft.adapter;
  if (!ADAPTERS.includes(adapter)) {
    errors.adapter = 'Adapter must be openai, openrouter, or demo.';
  }

  const baseUrlResult = normalizeClientBaseUrl(draft.baseUrl, adapter);
  if (!baseUrlResult.ok) {
    errors.baseUrl = baseUrlResult.message;
  }

  if (!Number.isInteger(draft.concurrency) || draft.concurrency < 1 || draft.concurrency > 4) {
    errors.concurrency = 'Concurrency must be a whole number between 1 and 4.';
  }
  if (
    !Number.isInteger(draft.routingPriority) ||
    draft.routingPriority < 0 ||
    draft.routingPriority > 9999
  ) {
    errors.routingPriority = 'Routing priority must be a whole number between 0 and 9999.';
  }

  const headers: Record<string, string> = {};
  const seenHeaderNames = new Set<string>();
  let headerCount = 0;
  for (let index = 0; index < draft.headers.length; index += 1) {
    const row = draft.headers[index]!;
    const rawKey = typeof row.key === 'string' ? row.key : '';
    const key = rawKey.trim();
    const value = typeof row.value === 'string' ? row.value : '';
    if (key === '' && value === '') {
      continue;
    }
    headerCount += 1;
    if (key === '') {
      errors[`headers.${index}.key`] = 'Header name is required when a value is entered.';
      continue;
    }
    if (!HEADER_NAME_RE.test(key)) {
      errors[`headers.${index}.key`] = `Header name "${key}" contains invalid characters.`;
      continue;
    }
    const lower = key.toLowerCase();
    if (FORBIDDEN_HEADERS.has(lower)) {
      errors[`headers.${index}.key`] =
        `Header "${key}" is not allowed; use the API key field for authorization.`;
      continue;
    }
    if (seenHeaderNames.has(lower)) {
      errors[`headers.${index}.key`] = `Header "${key}" is duplicated.`;
      continue;
    }
    if (/[\r\n]/.test(value)) {
      errors[`headers.${index}.value`] = `Header "${key}" value must not contain CR or LF.`;
      continue;
    }
    seenHeaderNames.add(lower);
    headers[key] = value;
  }
  if (headerCount > 20) {
    errors.headers = 'Headers must have at most 20 entries.';
  }

  if (Object.keys(errors).length > 0 || !baseUrlResult.ok) {
    return { ok: false, errors };
  }

  const payload: ConnectionPayload = {
    name,
    adapter,
    baseUrl: baseUrlResult.baseUrl,
    headers,
    enabled: Boolean(draft.enabled),
    routingPriority: draft.routingPriority,
    concurrency: adapter === 'demo' ? 1 : draft.concurrency,
  };

  const trimmedKey = typeof draft.apiKey === 'string' ? draft.apiKey.trim() : '';
  if (mode === 'create') {
    if (trimmedKey.length > 0) {
      payload.apiKey = trimmedKey;
    }
  } else if (draft.removeKey) {
    payload.apiKey = null;
  } else if (trimmedKey.length > 0) {
    payload.apiKey = trimmedKey;
  }

  return { ok: true, payload };
}

export interface ModelOption {
  record: ModelRecord;
  favorite: boolean;
  disabledReason: string | null;
}

export interface ModelOptionGroup {
  connection: Connection;
  models: ModelOption[];
}

export interface GroupModelOptionsSettings {
  chatOnly?: boolean;
  kind?: GenerationKind;
  compatible?: (record: ModelRecord, connection: Connection) => string | null;
  favorites?: string[];
  includeDisabled?: boolean;
  includeDemo?: boolean;
}

export function modelMatchesFilter(
  descriptor: ModelDescriptor,
  filter: { chatOnly?: boolean; kind?: GenerationKind },
): boolean {
  if (filter.chatOnly) {
    return Boolean(descriptor.chat);
  }
  if (filter.kind === 'image') {
    return Boolean(descriptor.image);
  }
  if (filter.kind === 'video') {
    return Boolean(descriptor.video);
  }
  return true;
}

export function groupModelOptions(
  connections: Connection[],
  modelsByConnection: Record<string, ModelRecord[]>,
  options: GroupModelOptionsSettings = {},
): ModelOptionGroup[] {
  const favorites = new Set(options.favorites ?? []);
  const includeDisabled = options.includeDisabled ?? false;
  const includeDemo = options.includeDemo ?? true;
  const groups: ModelOptionGroup[] = [];

  for (const connection of connections) {
    if (!includeDisabled && !connection.enabled) {
      continue;
    }
    if (!includeDemo && connection.adapter === 'demo') {
      continue;
    }
    const listed = modelsByConnection[connection.id] ?? [];
    const filtered = listed.filter((record) => modelMatchesFilter(record.descriptor, options));
    if (filtered.length === 0) {
      continue;
    }
    const models: ModelOption[] = filtered.map((record) => ({
      record,
      favorite: favorites.has(favoriteKey(record.connectionId, record.modelId)),
      disabledReason: options.compatible
        ? options.compatible(record, connection)
        : null,
    }));
    groups.push({ connection, models });
  }
  return groups;
}

export function keyLabel(hasKey: boolean, last4: string | null): string {
  if (!hasKey) {
    return 'No key saved';
  }
  return last4 ? `Saved key •••• ${last4}` : 'Saved key';
}

export function modelBadges(descriptor: ModelDescriptor): string[] {
  const badges: string[] = [];
  const chat = descriptor.chat;
  if (chat?.vision) {
    badges.push('Chat · vision');
  }
  if (chat?.tools) {
    badges.push('Chat · tools');
  }
  if (chat?.streaming) {
    badges.push('Chat · streaming');
  }

  const image = descriptor.image;
  if (image?.generate) {
    badges.push('Image · generate');
  }
  if (image?.edit?.references) {
    const { min, max } = image.edit.references;
    if (min === max) {
      badges.push(`Image · edit ${min} ${min === 1 ? 'ref' : 'refs'}`);
    } else {
      badges.push(`Image · edit ${min}–${max} refs`);
    }
  }

  const video = descriptor.video;
  if (video) {
    const frames = video.frameInputs ?? [];
    const hasFirst = frames.includes('first_frame');
    const hasLast = frames.includes('last_frame');
    if (hasFirst && hasLast) {
      badges.push('Video · first/last frame');
    } else if (hasFirst) {
      badges.push('Video · first frame');
    } else if (hasLast) {
      badges.push('Video · last frame');
    }
    if (video.referenceToVideo) {
      const maxRefs = video.maxReferenceImages;
      if (typeof maxRefs === 'number' && maxRefs > 0) {
        badges.push(`Video · refs ≤${maxRefs}`);
      } else {
        badges.push('Video · references');
      }
    }
  }

  if (descriptor.image?.seed || descriptor.video?.seed) {
    badges.push('Seed');
  }
  if (descriptor.image?.negativePrompt) {
    badges.push('Negative prompt');
  }
  if (descriptor.video?.generateAudio) {
    badges.push('Audio');
  }
  return badges;
}

export function sourceLabel(record: ModelRecord): string {
  if (record.overrides !== null || record.descriptor.source === 'manual') {
    return 'Manual override';
  }
  if (
    record.discoveredSource === 'inferred' ||
    record.descriptor.source === 'inferred'
  ) {
    return 'Inferred';
  }
  return 'Discovered';
}

// ---------------------------------------------------------------------------
// Model capability override drafts
// ---------------------------------------------------------------------------

export interface ChatOverrideDraft {
  enabled: boolean;
  dirty: boolean;
  vision: boolean;
  tools: boolean;
  streaming: boolean;
}

export interface ImageOverrideDraft {
  enabled: boolean;
  dirty: boolean;
  generate: boolean;
  editEnabled: boolean;
  editMin: string;
  editMax: string;
  mask: boolean;
  strength: boolean;
  maxN: string;
  aspectRatios: string;
  resolutions: string;
  sizes: string;
  quality: string;
  outputFormats: string;
  seed: boolean;
  negativePrompt: boolean;
}

export interface VideoOverrideDraft {
  enabled: boolean;
  dirty: boolean;
  textToVideo: boolean;
  imageToVideo: boolean;
  referenceToVideo: boolean;
  frameInputs: { first_frame: boolean; last_frame: boolean };
  maxReferenceImages: string;
  maxReferenceVideos: string;
  referenceAudio: boolean;
  tasks: { generate: boolean; edit: boolean; extend: boolean };
  durationsSec: string;
  aspectRatios: string;
  resolutions: string;
  generateAudio: boolean;
  seed: boolean;
}

export interface PricingResolutionDraft {
  resolution: string;
  usd: string;
}

export interface PricingVideoRowDraft {
  resolutions: string;
  audio: boolean;
  usdPerSecond: string;
}

export interface PricingOverrideDraft {
  enabled: boolean;
  dirty: boolean;
  imagePerImageUsd: string;
  imagePerMegapixelUsd: string;
  imageByResolution: PricingResolutionDraft[];
  videoPerSecond: PricingVideoRowDraft[];
  chatInputPerMTokUsd: string;
  chatOutputPerMTokUsd: string;
}

export interface OverrideDraft {
  chat: ChatOverrideDraft;
  image: ImageOverrideDraft;
  video: VideoOverrideDraft;
  pricing: PricingOverrideDraft;
}

export type BuildOverrideResult =
  | { ok: true; overrides: CapabilityOverrides | null }
  | { ok: false; errors: string[] };

function hasOwnSection(
  overrides: CapabilityOverrides | null,
  section: keyof CapabilityOverrides,
): boolean {
  if (!overrides) {
    return false;
  }
  const value = overrides[section];
  return value !== undefined && value !== null;
}

function joinList(values: readonly string[] | undefined): string {
  return (values ?? []).join(', ');
}

export function overrideDraftFromRecord(record: ModelRecord): OverrideDraft {
  const descriptor = record.descriptor;
  const overrides = record.overrides;
  const chatSource = descriptor.chat ?? overrides?.chat;
  const imageSource = descriptor.image ?? overrides?.image;
  const videoSource = descriptor.video ?? overrides?.video;
  const pricingSource = descriptor.pricing ?? overrides?.pricing;

  const imageEdit = imageSource?.edit;
  const imageTasks = imageSource;

  const videoFrames = videoSource?.frameInputs ?? [];
  const videoTasks = videoSource?.tasks;

  return {
    chat: {
      enabled: hasOwnSection(overrides, 'chat'),
      dirty: false,
      vision: Boolean(chatSource?.vision),
      tools: Boolean(chatSource?.tools),
      streaming: Boolean(chatSource?.streaming),
    },
    image: {
      enabled: hasOwnSection(overrides, 'image'),
      dirty: false,
      generate: imageSource ? Boolean(imageSource.generate) : true,
      editEnabled: imageSource ? Boolean(imageEdit) : true,
      editMin: String(imageEdit?.references?.min ?? 1),
      editMax: String(imageEdit?.references?.max ?? 1),
      mask: Boolean(imageEdit?.mask),
      strength: Boolean(imageEdit?.strength),
      maxN: String(imageTasks?.maxN ?? 1),
      aspectRatios: joinList(imageTasks?.aspectRatios),
      resolutions: joinList(imageTasks?.resolutions),
      sizes: joinList(imageTasks?.sizes),
      quality: joinList(imageTasks?.quality),
      outputFormats: joinList(imageTasks?.outputFormats),
      seed: Boolean(imageTasks?.seed),
      negativePrompt: Boolean(imageTasks?.negativePrompt),
    },
    video: {
      enabled: hasOwnSection(overrides, 'video'),
      dirty: false,
      textToVideo: Boolean(videoSource?.textToVideo),
      imageToVideo: Boolean(videoSource?.imageToVideo),
      referenceToVideo: Boolean(videoSource?.referenceToVideo),
      frameInputs: {
        first_frame: videoFrames.includes('first_frame'),
        last_frame: videoFrames.includes('last_frame'),
      },
      maxReferenceImages: String(videoSource?.maxReferenceImages ?? 0),
      maxReferenceVideos: String(videoSource?.maxReferenceVideos ?? 0),
      referenceAudio: Boolean(videoSource?.referenceAudio),
      tasks: {
        generate: videoTasks ? videoTasks.includes('generate') : true,
        edit: videoTasks ? videoTasks.includes('edit') : false,
        extend: videoTasks ? videoTasks.includes('extend') : false,
      },
      durationsSec: (videoSource?.durationsSec ?? []).join(', '),
      aspectRatios: joinList(videoSource?.aspectRatios),
      resolutions: joinList(videoSource?.resolutions),
      generateAudio: Boolean(videoSource?.generateAudio),
      seed: Boolean(videoSource?.seed),
    },
    pricing: {
      enabled: hasOwnSection(overrides, 'pricing'),
      dirty: false,
      imagePerImageUsd:
        pricingSource?.image?.perImageUsd !== undefined
          ? String(pricingSource.image.perImageUsd)
          : '',
      imagePerMegapixelUsd:
        pricingSource?.image?.perMegapixelUsd !== undefined
          ? String(pricingSource.image.perMegapixelUsd)
          : '',
      imageByResolution: Object.entries(
        pricingSource?.image?.byResolutionUsd ?? {},
      ).map(([resolution, usd]) => ({ resolution, usd: String(usd) })),
      videoPerSecond: (pricingSource?.video?.perSecond ?? []).map((row) => ({
        resolutions: (row.resolutions ?? []).join(', '),
        audio: Boolean(row.audio),
        usdPerSecond: String(row.usdPerSecond),
      })),
      chatInputPerMTokUsd:
        pricingSource?.chat?.inputPerMTokUsd !== undefined
          ? String(pricingSource.chat.inputPerMTokUsd)
          : '',
      chatOutputPerMTokUsd:
        pricingSource?.chat?.outputPerMTokUsd !== undefined
          ? String(pricingSource.chat.outputPerMTokUsd)
          : '',
    },
  };
}

export function resetOverrideDraft(record: ModelRecord): OverrideDraft;
export function resetOverrideDraft(draft: OverrideDraft): OverrideDraft;
export function resetOverrideDraft(source: ModelRecord | OverrideDraft): OverrideDraft {
  if ('descriptor' in source) {
    return overrideDraftFromRecord(source);
  }
  return {
    chat: { ...source.chat, dirty: false },
    image: { ...source.image, dirty: false },
    video: {
      ...source.video,
      dirty: false,
      frameInputs: { ...source.video.frameInputs },
      tasks: { ...source.video.tasks },
    },
    pricing: {
      ...source.pricing,
      dirty: false,
      imageByResolution: source.pricing.imageByResolution.map((row) => ({ ...row })),
      videoPerSecond: source.pricing.videoPerSecond.map((row) => ({ ...row })),
    },
  };
}

function parsePositiveInteger(
  raw: string,
  label: string,
  errors: string[],
  min = 1,
): number | null {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    errors.push(`${label} must be a whole number of at least ${min}.`);
    return null;
  }
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value) || value < min) {
    errors.push(`${label} must be a whole number of at least ${min}.`);
    return null;
  }
  return value;
}

function parseNonNegativeNumber(
  raw: string,
  label: string,
  errors: string[],
): number | null {
  const trimmed = raw.trim();
  const value = Number(trimmed);
  if (trimmed === '' || !Number.isFinite(value) || value < 0) {
    errors.push(`${label} must be a non-negative number.`);
    return null;
  }
  return value;
}

function parseStringList(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(',')) {
    const value = part.trim();
    if (value.length === 0 || seen.has(value)) {
      continue;
    }
    seen.add(value);
    out.push(value);
  }
  return out;
}

function parseDurationList(raw: string, errors: string[]): number[] {
  const values = new Set<number>();
  for (const part of raw.split(',')) {
    const trimmed = part.trim();
    if (trimmed.length === 0) {
      continue;
    }
    const value = Number(trimmed);
    if (!Number.isFinite(value) || value <= 0) {
      errors.push('Video durations must be positive numbers separated by commas.');
      continue;
    }
    values.add(value);
  }
  return [...values].sort((a, b) => a - b);
}

function imageFromDraft(
  draft: ImageOverrideDraft,
  errors: string[],
): NonNullable<CapabilityOverrides['image']> | null {
  const min = parsePositiveInteger(draft.editMin, 'Image edit minimum references', errors, 0);
  const max = parsePositiveInteger(draft.editMax, 'Image edit maximum references', errors, 0);
  if (min !== null && max !== null && min > max) {
    errors.push(
      'Image edit minimum references must be less than or equal to maximum references.',
    );
  }
  const maxN = parsePositiveInteger(draft.maxN, 'Image max images (maxN)', errors, 1);
  if (draft.editEnabled && (min === null || max === null)) {
    // Errors already recorded; keep validating the remaining fields.
  }
  if (maxN === null) {
    // Errors already recorded.
  }

  if (!draft.editEnabled) {
    // No reference-edit capability; leave min/max errors out of this section's
    // output while still returning any recorded validation failures.
  }

  const image: NonNullable<CapabilityOverrides['image']> = {
    generate: Boolean(draft.generate),
    maxN: maxN ?? 1,
    aspectRatios: parseStringList(draft.aspectRatios),
    resolutions: parseStringList(draft.resolutions),
    sizes: parseStringList(draft.sizes),
    quality: parseStringList(draft.quality),
    outputFormats: parseStringList(draft.outputFormats),
    seed: Boolean(draft.seed),
    negativePrompt: Boolean(draft.negativePrompt),
  };
  if (draft.editEnabled && min !== null && max !== null && min <= max) {
    image.edit = {
      references: { min, max },
      mask: Boolean(draft.mask),
      strength: Boolean(draft.strength),
    };
  } else if (draft.editEnabled) {
    image.edit = {
      references: { min: Math.max(0, min ?? 0), max: Math.max(0, max ?? 0) },
      mask: Boolean(draft.mask),
      strength: Boolean(draft.strength),
    };
  }
  return image;
}

function videoFromDraft(
  draft: VideoOverrideDraft,
  errors: string[],
): NonNullable<CapabilityOverrides['video']> | null {
  const maxReferenceImages = parsePositiveInteger(
    draft.maxReferenceImages,
    'Video max reference images',
    errors,
    0,
  );
  const maxReferenceVideos = parsePositiveInteger(
    draft.maxReferenceVideos,
    'Video max reference videos',
    errors,
    0,
  );
  const durationsSec = parseDurationList(draft.durationsSec, errors);
  const frameInputs: Array<'first_frame' | 'last_frame'> = [];
  if (draft.frameInputs.first_frame) {
    frameInputs.push('first_frame');
  }
  if (draft.frameInputs.last_frame) {
    frameInputs.push('last_frame');
  }
  const tasks: Array<'generate' | 'edit' | 'extend'> = [];
  if (draft.tasks.generate) {
    tasks.push('generate');
  }
  if (draft.tasks.edit) {
    tasks.push('edit');
  }
  if (draft.tasks.extend) {
    tasks.push('extend');
  }

  return {
    textToVideo: Boolean(draft.textToVideo),
    imageToVideo: Boolean(draft.imageToVideo),
    referenceToVideo: Boolean(draft.referenceToVideo),
    frameInputs,
    maxReferenceImages: maxReferenceImages ?? 0,
    maxReferenceVideos: maxReferenceVideos ?? 0,
    referenceAudio: Boolean(draft.referenceAudio),
    tasks,
    durationsSec,
    aspectRatios: parseStringList(draft.aspectRatios),
    resolutions: parseStringList(draft.resolutions),
    generateAudio: Boolean(draft.generateAudio),
    seed: Boolean(draft.seed),
  };
}

function pricingFromDraft(
  draft: PricingOverrideDraft,
  errors: string[],
): CapabilityOverrides['pricing'] {
  const pricing: NonNullable<CapabilityOverrides['pricing']> = {};

  const image: NonNullable<NonNullable<CapabilityOverrides['pricing']>['image']> = {};
  const perImage = draft.imagePerImageUsd.trim();
  if (perImage !== '') {
    const value = parseNonNegativeNumber(perImage, 'Image price per image', errors);
    if (value !== null) {
      image.perImageUsd = value;
    }
  }
  const perMegapixel = draft.imagePerMegapixelUsd.trim();
  if (perMegapixel !== '') {
    const value = parseNonNegativeNumber(
      perMegapixel,
      'Image price per megapixel',
      errors,
    );
    if (value !== null) {
      image.perMegapixelUsd = value;
    }
  }
  const byResolution: Record<string, number> = {};
  let hasByResolution = false;
  for (const row of draft.imageByResolution) {
    const resolution = row.resolution.trim();
    const usdText = row.usd.trim();
    if (resolution === '' && usdText === '') {
      continue;
    }
    if (resolution === '') {
      errors.push('Each image resolution price needs a resolution.');
      continue;
    }
    if (Object.prototype.hasOwnProperty.call(byResolution, resolution)) {
      errors.push(`Image resolution price "${resolution}" is duplicated.`);
      continue;
    }
    const value = parseNonNegativeNumber(
      usdText,
      `Image price for ${resolution}`,
      errors,
    );
    if (value !== null) {
      byResolution[resolution] = value;
      hasByResolution = true;
    }
  }
  if (Object.keys(image).length > 0 || hasByResolution) {
    if (Object.keys(image).length > 0) {
      pricing.image = image;
    }
    if (hasByResolution) {
      pricing.image = { ...(pricing.image ?? {}), byResolutionUsd: byResolution };
    }
  }

  const perSecond: NonNullable<
    NonNullable<NonNullable<CapabilityOverrides['pricing']>['video']>['perSecond']
  > = [];
  for (const row of draft.videoPerSecond) {
    const resolutionsText = row.resolutions.trim();
    const usdText = row.usdPerSecond.trim();
    if (resolutionsText === '' && usdText === '' && !row.audio) {
      continue;
    }
    const usd = parseNonNegativeNumber(
      usdText,
      'Video price per second',
      errors,
    );
    if (usd === null) {
      continue;
    }
    const entry: { resolutions?: string[]; audio?: boolean; usdPerSecond: number } = {
      audio: Boolean(row.audio),
      usdPerSecond: usd,
    };
    const resolutions = parseStringList(resolutionsText);
    if (resolutions.length > 0) {
      entry.resolutions = resolutions;
    }
    perSecond.push(entry);
  }
  if (perSecond.length > 0) {
    pricing.video = { perSecond };
  }

  const chat: NonNullable<NonNullable<CapabilityOverrides['pricing']>['chat']> = {};
  const chatInput = draft.chatInputPerMTokUsd.trim();
  if (chatInput !== '') {
    const value = parseNonNegativeNumber(
      chatInput,
      'Chat input price per million tokens',
      errors,
    );
    if (value !== null) {
      chat.inputPerMTokUsd = value;
    }
  }
  const chatOutput = draft.chatOutputPerMTokUsd.trim();
  if (chatOutput !== '') {
    const value = parseNonNegativeNumber(
      chatOutput,
      'Chat output price per million tokens',
      errors,
    );
    if (value !== null) {
      chat.outputPerMTokUsd = value;
    }
  }
  if (Object.keys(chat).length > 0) {
    pricing.chat = chat;
  }

  return pricing;
}

export function buildOverridePayload(
  draft: OverrideDraft,
  _record: ModelRecord,
): BuildOverrideResult {
  const errors: string[] = [];
  const overrides: CapabilityOverrides = {};

  if (draft.chat.enabled && draft.chat.dirty) {
    overrides.chat = {
      vision: Boolean(draft.chat.vision),
      tools: Boolean(draft.chat.tools),
      streaming: Boolean(draft.chat.streaming),
    };
  }

  if (draft.image.enabled && draft.image.dirty) {
    const image = imageFromDraft(draft.image, errors);
    if (image) {
      overrides.image = image;
    }
  }

  if (draft.video.enabled && draft.video.dirty) {
    const video = videoFromDraft(draft.video, errors);
    if (video) {
      overrides.video = video;
    }
  }

  if (draft.pricing.enabled && draft.pricing.dirty) {
    overrides.pricing = pricingFromDraft(draft.pricing, errors);
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }
  if (Object.keys(overrides).length === 0) {
    return { ok: true, overrides: null };
  }
  return { ok: true, overrides };
}
