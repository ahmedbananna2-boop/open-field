import type { ModelDescriptor, Pricing } from '../../shared/types.ts';

type JsonRecord = Record<string, unknown>;
type ImageSection = NonNullable<ModelDescriptor['image']>;
type VideoSection = NonNullable<ModelDescriptor['video']>;
type ChatSection = NonNullable<ModelDescriptor['chat']>;
type ImagePricing = NonNullable<NonNullable<Pricing['image']>>;
type VideoPricingEntry = NonNullable<NonNullable<Pricing['video']>['perSecond']>[number];

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value : undefined;
}

function num(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

function extractList(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  if (isRecord(value)) {
    if (Array.isArray(value.data)) return value.data;
    if (Array.isArray(value.models)) return value.models;
  }
  return [];
}

interface ModalityEntry {
  name: string;
  entry?: JsonRecord;
}

function modalityEntries(value: unknown): ModalityEntry[] {
  const list: ModalityEntry[] = [];
  if (Array.isArray(value)) {
    for (const item of value) {
      if (typeof item === 'string') {
        list.push({ name: item });
      } else if (isRecord(item)) {
        const label = item.type ?? item.modality ?? item.kind ?? item.name ?? item.id;
        if (typeof label === 'string') list.push({ name: label, entry: item });
      }
    }
  } else if (typeof value === 'string') {
    list.push({ name: value });
  } else if (isRecord(value)) {
    for (const [key, val] of Object.entries(value)) {
      if (val === true) {
        list.push({ name: key });
      } else if (isRecord(val)) {
        const label = val.type ?? val.modality ?? val.kind ?? val.name ?? key;
        list.push({ name: typeof label === 'string' ? label : key, entry: val });
      }
    }
  }
  return list;
}

function hasModalities(value: unknown): boolean {
  return Array.isArray(value) || typeof value === 'string' || isRecord(value);
}

function hasModality(value: unknown, name: string): boolean {
  return modalityEntries(value).some((item) => item.name === name);
}

function findModality(value: unknown, name: string): ModalityEntry | undefined {
  return modalityEntries(value).find((item) => item.name === name);
}

function enumValues(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((v): v is string => typeof v === 'string');
  if (typeof value === 'string') return [value];
  if (isRecord(value)) {
    for (const key of ['enum', 'values', 'options', 'choices', 'allowed_values']) {
      const candidate = value[key];
      if (Array.isArray(candidate)) {
        return candidate.filter((v): v is string => typeof v === 'string');
      }
    }
  }
  return [];
}

function supportedParamHas(supportedParams: unknown, name: string): boolean {
  if (Array.isArray(supportedParams)) return supportedParams.includes(name);
  if (isRecord(supportedParams)) {
    const value = supportedParams[name];
    return value !== undefined && value !== null && value !== false;
  }
  return false;
}

const IMAGE_PARAM_KEYS = [
  'input_references',
  'aspect_ratio',
  'negative_prompt',
  'negativePrompt',
  'output_format',
];

const VIDEO_FIELDS = [
  'supported_frame_images',
  'supported_tasks',
  'supported_durations',
  'supported_aspect_ratios',
  'supported_resolutions',
  'generate_audio',
  'pricing_skus',
  'required_input_modalities',
];

function looksLikeImageParams(sp: unknown): boolean {
  if (Array.isArray(sp)) {
    return sp.some((p) =>
      ['image', 'images', 'image_generation', 'image_generation_only', 'image_edit'].includes(
        String(p),
      ),
    );
  }
  if (isRecord(sp)) {
    if (IMAGE_PARAM_KEYS.some((key) => key in sp)) return true;
    for (const key of ['image', 'images', 'image_generation', 'image_generation_only', 'image_edit']) {
      if (sp[key] === true) return true;
    }
  }
  return false;
}

function looksLikeVideoFields(record: JsonRecord, sp: unknown): boolean {
  if (VIDEO_FIELDS.some((field) => field in record)) return true;
  if (isRecord(sp) && VIDEO_FIELDS.some((field) => field in sp)) return true;
  return false;
}

function toPerMTok(value: number): number {
  return Number((value * 1_000_000).toPrecision(12));
}

function chatPricingOf(record: JsonRecord): Pricing['chat'] | undefined {
  if (!isRecord(record.pricing)) return undefined;
  const prompt = num(record.pricing.prompt);
  const completion = num(record.pricing.completion);
  const result: NonNullable<Pricing['chat']> = {};
  if (prompt !== undefined) result.inputPerMTokUsd = toPerMTok(prompt);
  if (completion !== undefined) result.outputPerMTokUsd = toPerMTok(completion);
  return Object.keys(result).length > 0 ? result : undefined;
}

function buildChatFields(
  record: JsonRecord,
  architecture: JsonRecord | undefined,
  supportedParams: unknown,
): ChatSection {
  const inputRaw = architecture?.input_modalities ?? record.input_modalities;
  return {
    vision: hasModality(inputRaw, 'image'),
    tools: supportedParamHas(supportedParams, 'tools'),
  };
}

function maxNOf(supportedParams: unknown): number {
  if (!isRecord(supportedParams)) return 1;
  const n = supportedParams.n;
  if (isRecord(n)) return num(n.max) ?? 1;
  if (typeof n === 'number' && Number.isFinite(n)) return n;
  return 1;
}

function buildImageFields(record: JsonRecord, supportedParamsRaw: unknown): ImageSection {
  const sp = isRecord(supportedParamsRaw) ? supportedParamsRaw : {};
  const refs = isRecord(sp.input_references)
    ? sp.input_references
    : isRecord(record.input_references)
      ? record.input_references
      : undefined;
  const refMin = num(refs?.min) ?? 0;
  const refMax = num(refs?.max) ?? 0;

  const image: ImageSection = {
    generate: refMin === 0,
    maxN: maxNOf(sp),
    seed: Boolean(sp.seed),
    negativePrompt: Boolean(sp.negative_prompt ?? sp.negativePrompt),
  };

  if (refMax > 0) {
    image.edit = {
      references: { min: refMin, max: refMax },
      mask: Boolean(sp.mask),
      strength: Boolean(sp.strength),
    };
  }

  const aspectRatios = enumValues(sp.aspect_ratio);
  const resolutions = enumValues(sp.resolution);
  const quality = enumValues(sp.quality);
  const outputFormats = enumValues(sp.output_format);
  const sizes = enumValues(sp.size);
  if (aspectRatios.length > 0) image.aspectRatios = aspectRatios;
  if (resolutions.length > 0) image.resolutions = resolutions;
  if (sizes.length > 0) image.sizes = sizes;
  if (quality.length > 0) image.quality = quality;
  if (outputFormats.length > 0) image.outputFormats = outputFormats;

  return image;
}

function endpointRecords(value: unknown): JsonRecord[] {
  if (Array.isArray(value)) return value.filter(isRecord);
  if (isRecord(value)) {
    if (Array.isArray(value.data)) return value.data.filter(isRecord);
    if (isRecord(value.data)) return endpointRecords(value.data);
    if (Array.isArray(value.endpoints)) return value.endpoints.filter(isRecord);
    if ('pricing' in value) return [value];
  }
  return [];
}

function pricingEntriesOf(value: unknown): JsonRecord[] {
  if (Array.isArray(value)) return value.filter(isRecord);
  if (isRecord(value)) {
    if (
      'cost_usd' in value ||
      'costUsd' in value ||
      'price' in value ||
      'billable' in value ||
      'unit' in value ||
      'variant' in value
    ) {
      return [value];
    }
    return Object.values(value).filter(isRecord);
  }
  return [];
}

function minDefined(current: number | undefined, candidate: number): number {
  return current === undefined ? candidate : Math.min(current, candidate);
}

function imagePricingFromRecords(records: JsonRecord[]): ImagePricing | undefined {
  let perImageUsd: number | undefined;
  let perMegapixelUsd: number | undefined;
  const byResolutionUsd: Record<string, number> = {};

  for (const record of records) {
    for (const entry of pricingEntriesOf(record.pricing)) {
      const cost = num(entry.cost_usd ?? entry.costUsd ?? entry.price);
      if (cost === undefined) continue;
      const variant = str(entry.variant);
      const unit = str(entry.unit);
      const billable = str(entry.billable);

      if (variant) {
        const key = variant.toUpperCase();
        byResolutionUsd[key] = minDefined(byResolutionUsd[key], cost);
        continue;
      }
      if (unit === 'megapixel') {
        perMegapixelUsd = minDefined(perMegapixelUsd, cost);
        continue;
      }
      if (billable === 'output_image' && unit === 'image') {
        perImageUsd = minDefined(perImageUsd, cost);
      }
    }
  }

  const out: ImagePricing = {};
  if (perImageUsd !== undefined) out.perImageUsd = perImageUsd;
  if (Object.keys(byResolutionUsd).length > 0) out.byResolutionUsd = byResolutionUsd;
  if (perMegapixelUsd !== undefined) out.perMegapixelUsd = perMegapixelUsd;
  return Object.keys(out).length > 0 ? out : undefined;
}

function imagePricingForModel(
  modelId: string,
  record: JsonRecord,
  imageEndpoints: Record<string, unknown> | undefined,
): ImagePricing | undefined {
  if (!imageEndpoints) return undefined;
  let value = imageEndpoints[modelId];
  if (value === undefined) {
    const endpointsField = record.endpoints;
    if (typeof endpointsField === 'string') value = imageEndpoints[endpointsField];
  }
  if (value === undefined) {
    const endpointsField = record.endpoints;
    if (Array.isArray(endpointsField)) return imagePricingFromRecords(endpointsField.filter(isRecord));
    if (isRecord(endpointsField)) return imagePricingFromRecords(endpointRecords(endpointsField));
    return undefined;
  }
  return imagePricingFromRecords(endpointRecords(value));
}

function videoField(
  record: JsonRecord,
  supportedParams: unknown,
  architecture: JsonRecord | undefined,
  name: string,
): unknown {
  if (name in record) return record[name];
  if (isRecord(supportedParams) && name in supportedParams) return supportedParams[name];
  if (architecture && name in architecture) return architecture[name];
  return undefined;
}

function normalizeTier(raw: string): string {
  const value = raw.trim();
  const match = /^(\d+)\s*([pk])$/i.exec(value);
  if (!match) return value;
  return match[2]?.toLowerCase() === 'k' ? `${match[1]}K` : `${match[1]}p`;
}

function parseVideoSku(key: string, value: unknown): VideoPricingEntry | null {
  if (!key.startsWith('duration_seconds_')) return null;
  const usdPerSecond = isRecord(value)
    ? num(value.usd_per_second ?? value.usdPerSecond ?? value.price ?? value.cost_usd)
    : num(value);
  if (usdPerSecond === undefined) return null;

  let rest = key.slice('duration_seconds_'.length);
  let audio: boolean | undefined;
  if (/without_audio/i.test(rest)) {
    audio = false;
    rest = rest.replace(/without_audio/gi, '');
  } else if (/with_audio/i.test(rest)) {
    audio = true;
    rest = rest.replace(/with_audio/gi, '');
  }
  rest = rest.replace(/^_+|_+$/g, '');

  const parts = rest.split('_').filter(Boolean);
  const tierPart = [...parts].reverse().find((part) => /^\d+[pk]$/i.test(part));
  const entry: VideoPricingEntry = { usdPerSecond };
  if (tierPart) entry.resolutions = [normalizeTier(tierPart)];
  if (audio !== undefined) entry.audio = audio;
  return entry;
}

function pricingSkuEntries(value: unknown): Array<[string, unknown]> {
  if (isRecord(value)) return Object.entries(value);
  if (Array.isArray(value)) {
    const out: Array<[string, unknown]> = [];
    for (const item of value) {
      if (!isRecord(item)) continue;
      if (typeof item.key === 'string') {
        out.push([item.key, item.value ?? item.price]);
      } else if (typeof item.sku === 'string') {
        out.push([item.sku, item.price ?? item.value]);
      } else {
        for (const [key, val] of Object.entries(item)) out.push([key, val]);
      }
    }
    return out;
  }
  return [];
}

function videoPricingOf(rawSkus: unknown): Pricing['video'] | undefined {
  const perSecond: VideoPricingEntry[] = [];
  for (const [key, value] of pricingSkuEntries(rawSkus)) {
    const entry = parseVideoSku(key, value);
    if (entry) perSecond.push(entry);
  }
  return perSecond.length > 0 ? { perSecond } : undefined;
}

function maxReferencesOf(modality: ModalityEntry | undefined): number {
  const entry = modality?.entry;
  if (!entry) return 0;
  const supported = isRecord(entry.supported_inputs) ? entry.supported_inputs : undefined;
  const refs = isRecord(supported?.references)
    ? supported.references
    : isRecord(entry.references)
      ? entry.references
      : undefined;
  return refs ? (num(refs.max) ?? 0) : 0;
}

const FRAME_ROLES = new Set(['first_frame', 'last_frame']);

function buildVideoFields(
  record: JsonRecord,
  supportedParams: unknown,
  architecture: JsonRecord | undefined,
): VideoSection {
  const field = (name: string) => videoField(record, supportedParams, architecture, name);

  const rawFrames = field('supported_frame_images');
  const frameInputs = Array.isArray(rawFrames)
    ? rawFrames.filter((role): role is 'first_frame' | 'last_frame' =>
        typeof role === 'string' && FRAME_ROLES.has(role),
      )
    : [];

  const rawTasks = field('supported_tasks');
  const tasks = Array.isArray(rawTasks)
    ? rawTasks.filter((task): task is 'generate' | 'edit' | 'extend' => typeof task === 'string')
    : ['generate' as const];

  const rawDurations = field('supported_durations');
  const durationsSec = Array.isArray(rawDurations)
    ? rawDurations.filter((d): d is number => typeof d === 'number' && Number.isFinite(d))
    : undefined;

  const rawAspects = field('supported_aspect_ratios');
  const aspectRatios = Array.isArray(rawAspects)
    ? rawAspects.filter((v): v is string => typeof v === 'string')
    : undefined;

  const rawResolutions = field('supported_resolutions');
  const resolutions = Array.isArray(rawResolutions)
    ? rawResolutions.filter((v): v is string => typeof v === 'string')
    : undefined;

  const inputRaw = record.input_modalities ?? architecture?.input_modalities;
  const maxReferenceImages = maxReferencesOf(findModality(inputRaw, 'image'));
  const maxReferenceVideos = maxReferencesOf(findModality(inputRaw, 'video'));

  const rawRequired = field('required_input_modalities');
  const required = Array.isArray(rawRequired)
    ? rawRequired.filter((m): m is string => typeof m === 'string')
    : typeof rawRequired === 'string'
      ? [rawRequired]
      : ['text'];
  const textToVideo = required.length > 0 && required.every((m) => m === 'text');

  const video: VideoSection = {
    textToVideo,
    imageToVideo: frameInputs.length > 0,
    referenceToVideo: maxReferenceImages > 0,
    frameInputs,
    maxReferenceImages,
    maxReferenceVideos,
    referenceAudio: hasModality(inputRaw, 'audio'),
    tasks,
    generateAudio: Boolean(field('generate_audio')),
    seed: Boolean(field('seed')),
  };
  if (durationsSec !== undefined) video.durationsSec = durationsSec;
  if (aspectRatios !== undefined) video.aspectRatios = aspectRatios;
  if (resolutions !== undefined) video.resolutions = resolutions;

  return video;
}

const VIDEO_PRICING_FIELD_NAMES = ['pricing_skus'];

function videoPricingOfRecord(
  record: JsonRecord,
  supportedParams: unknown,
  architecture: JsonRecord | undefined,
): Pricing['video'] | undefined {
  for (const name of VIDEO_PRICING_FIELD_NAMES) {
    const value = videoField(record, supportedParams, architecture, name);
    if (value !== undefined) return videoPricingOf(value);
  }
  return undefined;
}

function mergePricing(a: Pricing | undefined, b: Pricing | undefined): Pricing | undefined {
  if (!a) return b;
  if (!b) return a;
  const out: Pricing = { ...a };
  if (b.chat) out.chat = { ...(a.chat ?? {}), ...b.chat };
  if (b.video) out.video = { ...(a.video ?? {}), ...b.video };
  if (b.image) {
    out.image = { ...(a.image ?? {}), ...b.image };
    if (a.image?.byResolutionUsd || b.image?.byResolutionUsd) {
      out.image.byResolutionUsd = {
        ...(a.image?.byResolutionUsd ?? {}),
        ...(b.image?.byResolutionUsd ?? {}),
      };
    }
  }
  return out;
}

export function mapOpenRouterModels(
  input: {
    models?: unknown;
    images?: unknown;
    imageEndpoints?: Record<string, unknown>;
    videos?: unknown;
  },
  connectionId: string,
  nowIso: string,
): ModelDescriptor[] {
  const order: string[] = [];
  const byId = new Map<string, ModelDescriptor>();

  const add = (descriptor: ModelDescriptor): void => {
    const existing = byId.get(descriptor.modelId);
    if (!existing) {
      byId.set(descriptor.modelId, descriptor);
      order.push(descriptor.modelId);
      return;
    }
    const merged: ModelDescriptor = { ...existing };
    if (
      descriptor.displayName &&
      descriptor.displayName !== descriptor.modelId &&
      existing.displayName === existing.modelId
    ) {
      merged.displayName = descriptor.displayName;
    }
    if (descriptor.chat) merged.chat = { ...(existing.chat ?? {}), ...descriptor.chat };
    if (descriptor.image) merged.image = { ...(existing.image ?? {}), ...descriptor.image };
    if (descriptor.video) merged.video = { ...(existing.video ?? {}), ...descriptor.video };
    if (descriptor.audio) merged.audio = { ...(existing.audio ?? {}), ...descriptor.audio };
    if (descriptor.pricing) merged.pricing = mergePricing(existing.pricing, descriptor.pricing);
    merged.updatedAt = nowIso;
    byId.set(descriptor.modelId, merged);
  };

  const base = (modelId: string, name: string | undefined): ModelDescriptor => ({
    connectionId,
    modelId,
    displayName: name || modelId,
    source: 'discovered',
    updatedAt: nowIso,
  });

  for (const raw of extractList(input?.models)) {
    if (!isRecord(raw)) continue;
    const modelId = str(raw.id);
    if (!modelId) continue;
    const architecture = isRecord(raw.architecture) ? raw.architecture : undefined;
    const supportedParams = raw.supported_parameters ?? architecture?.supported_parameters ?? [];
    const outputRaw = architecture?.output_modalities ?? raw.output_modalities;
    const outputs = modalityEntries(outputRaw).map((item) => item.name);
    const outputPresent = hasModalities(outputRaw);
    const imageLike = looksLikeImageParams(supportedParams);
    const videoLike = looksLikeVideoFields(raw, supportedParams);

    const chatSignal = outputPresent
      ? outputs.includes('text')
      : !imageLike && !videoLike;
    const imageSignal = outputPresent ? outputs.includes('image') : imageLike;
    const videoSignal = outputPresent ? outputs.includes('video') : videoLike;
    if (!chatSignal && !imageSignal && !videoSignal) continue;

    const descriptor = base(modelId, str(raw.name));
    if (chatSignal) {
      descriptor.chat = buildChatFields(raw, architecture, supportedParams);
      const chatPricing = chatPricingOf(raw);
      if (chatPricing) descriptor.pricing = { chat: chatPricing };
    }
    if (imageSignal) {
      descriptor.image = buildImageFields(raw, supportedParams);
      const imagePricing = imagePricingForModel(modelId, raw, input?.imageEndpoints);
      if (imagePricing) {
        descriptor.pricing = { ...(descriptor.pricing ?? {}), image: imagePricing };
      }
    }
    if (videoSignal) {
      descriptor.video = buildVideoFields(raw, supportedParams, architecture);
      const videoPricing = videoPricingOfRecord(raw, supportedParams, architecture);
      if (videoPricing) {
        descriptor.pricing = { ...(descriptor.pricing ?? {}), video: videoPricing };
      }
    }
    add(descriptor);
  }

  for (const raw of extractList(input?.images)) {
    if (!isRecord(raw)) continue;
    const modelId = str(raw.id);
    if (!modelId) continue;
    const architecture = isRecord(raw.architecture) ? raw.architecture : undefined;
    const supportedParams = raw.supported_parameters ?? architecture?.supported_parameters ?? [];
    const descriptor = base(modelId, str(raw.name));
    descriptor.image = buildImageFields(raw, supportedParams);
    const imagePricing = imagePricingForModel(modelId, raw, input?.imageEndpoints);
    if (imagePricing) descriptor.pricing = { image: imagePricing };
    add(descriptor);
  }

  for (const raw of extractList(input?.videos)) {
    if (!isRecord(raw)) continue;
    const modelId = str(raw.id);
    if (!modelId) continue;
    const architecture = isRecord(raw.architecture) ? raw.architecture : undefined;
    const supportedParams = raw.supported_parameters ?? architecture?.supported_parameters ?? [];
    const descriptor = base(modelId, str(raw.name));
    descriptor.video = buildVideoFields(raw, supportedParams, architecture);
    const videoPricing = videoPricingOfRecord(raw, supportedParams, architecture);
    if (videoPricing) descriptor.pricing = { video: videoPricing };
    add(descriptor);
  }

  return order.map((id) => byId.get(id)!);
}
