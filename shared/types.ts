import type { ErrorCode } from './errors.ts';

export type AdapterKind = 'openai' | 'openrouter' | 'demo';

export type GenerationKind = 'image' | 'video';

export type AssetKind = 'image' | 'video' | 'audio';

export type AssetSource = 'generated' | 'upload';

export type InputRole = 'reference' | 'first_frame' | 'last_frame';

export type PromptGuided =
  | 'look'
  | 'camera'
  | 'lighting'
  | 'lens'
  | 'palette'
  | 'filmStock'
  | 'negativePrompt'
  | 'character';

export type CapabilitySource = 'discovered' | 'inferred' | 'manual';

export type Pricing = {
  image?: {
    perImageUsd?: number;
    byResolutionUsd?: Record<string, number>;
    perMegapixelUsd?: number;
  };
  video?: {
    perSecond: Array<{ resolutions?: string[]; audio?: boolean; usdPerSecond: number }>;
  };
  chat?: {
    inputPerMTokUsd?: number;
    outputPerMTokUsd?: number;
  };
};

export interface ModelDescriptor {
  connectionId: string;
  modelId: string;
  displayName: string;
  source: CapabilitySource;
  chat?: { vision?: boolean; tools?: boolean; streaming?: boolean };
  image?: {
    generate?: boolean;
    edit?: { references: { min: number; max: number }; mask?: boolean; strength?: boolean };
    maxN?: number;
    aspectRatios?: string[];
    resolutions?: string[];
    sizes?: string[];
    seed?: boolean;
    negativePrompt?: boolean;
    quality?: string[];
    outputFormats?: string[];
  };
  video?: {
    textToVideo?: boolean;
    imageToVideo?: boolean;
    referenceToVideo?: boolean;
    frameInputs?: ('first_frame' | 'last_frame')[];
    maxReferenceImages?: number;
    maxReferenceVideos?: number;
    referenceAudio?: boolean;
    tasks?: ('generate' | 'edit' | 'extend')[];
    durationsSec?: number[];
    aspectRatios?: string[];
    resolutions?: string[];
    generateAudio?: boolean;
    seed?: boolean;
  };
  audio?: {
    speech?: { voices?: string[]; formats?: string[] };
    music?: boolean;
    sfx?: boolean;
    voiceClone?: boolean;
  };
  pricing?: Pricing;
  updatedAt: string;
}

export type CapabilityOverrides = Partial<
  Pick<ModelDescriptor, 'chat' | 'image' | 'video' | 'audio' | 'pricing'>
>;

export interface ModelRecord {
  connectionId: string;
  modelId: string;
  descriptor: ModelDescriptor;
  overrides: CapabilityOverrides | null;
  discoveredSource: 'discovered' | 'inferred';
}

export interface Connection {
  id: string;
  name: string;
  adapter: AdapterKind;
  baseUrl: string;
  hasKey: boolean;
  keyLast4: string | null;
  headers: Record<string, string>;
  enabled: boolean;
  routingPriority: number;
  concurrency: number;
  createdAt: string;
  lastSyncAt: string | null;
}

export type Target = { mode: 'auto' } | { mode: 'pinned'; connectionId: string; modelId: string };

export interface GenerationIntent {
  kind: GenerationKind;
  prompt: string;
  characterId?: string;
  negativePrompt?: string;
  inputs?: Array<{ assetId: string; role: InputRole }>;
  controls?: {
    lookId?: string;
    cameraMoveIds?: string[];
    lens?: string;
    lighting?: string;
    palette?: string;
    filmStock?: string;
  };
  output: {
    n?: number;
    aspectRatio?: string;
    resolution?: string;
    durationSec?: number;
    generateAudio?: boolean;
    seed?: number;
    quality?: string;
    outputFormat?: string;
  };
  target: Target;
}

export interface CostEstimate {
  usd: number | null;
  basis: 'local' | 'estimate' | 'unknown';
  note?: string;
}

export interface RequestPreview {
  adapter: AdapterKind;
  method: 'POST';
  url: string;
  body: Record<string, unknown> | string;
}

export interface CompiledCharacter {
  id: string;
  name: string;
  mode: 'references' | 'prompt';
  referenceCount: number;
}

export interface CompileReport {
  kind: GenerationKind;
  target: {
    mode: string;
    connectionId: string;
    connectionName: string;
    adapter: AdapterKind;
    modelId: string;
    displayName: string;
  };
  prompt: string;
  finalPrompt: string;
  negativePrompt?: string;
  nativeParams: Record<string, unknown>;
  promptGuided: PromptGuided[];
  inputs: Array<{ assetId: string; role: InputRole; kind: AssetKind }>;
  estimate: CostEstimate;
  warnings: string[];
  request: RequestPreview;
  character?: CompiledCharacter;
  compiledAt: string;
}

export interface AppSettings {
  preferLocal: boolean;
  favoriteModels: string[];
  workspaceTargets: Partial<Record<GenerationKind, Target>>;
}

export function favoriteKey(connectionId: string, modelId: string): string {
  return `${connectionId}::${modelId}`;
}

export interface Asset {
  id: string;
  kind: AssetKind;
  mime: string;
  ext: string;
  bytes: number;
  width: number | null;
  height: number | null;
  durationMs: number | null;
  sha256: string;
  source: AssetSource;
  generationId: string | null;
  name: string;
  favorite: boolean;
  folderId: string | null;
  tags: string[];
  meta: Record<string, unknown>;
  createdAt: string;
}

export interface AssetGenerationSummary {
  id: string;
  kind: GenerationKind;
  prompt: string;
  compiledPrompt: string | null;
  connectionId: string | null;
  connectionName: string | null;
  modelId: string | null;
  params: Record<string, unknown>;
  costEstimateUsd: number | null;
  costActualUsd: number | null;
  adapter: AdapterKind | null;
  estimateBasis: CostEstimate['basis'] | null;
}

/** Public asset shape returned by the API; never includes filesystem paths. */
export interface AssetView extends Asset {
  url: string;
  generation: AssetGenerationSummary | null;
}

export interface CharacterReference {
  assetId: string;
  name: string;
  url: string;
}

export interface Character {
  id: string;
  name: string;
  description: string;
  referenceAssetIds: string[];
  references: CharacterReference[];
  defaultLookId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface Folder {
  id: string;
  name: string;
  parentId: string | null;
  createdAt: string;
}

export type GenerationStatus = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';

export type JobState = 'queued' | 'submitting' | 'polling' | 'completed' | 'failed' | 'cancelled';

export interface ProviderJobRef {
  providerJobId: string;
  pollingUrl: string;
  pollKind: 'image' | 'video';
  submittedAt: number;
}

export interface GenerationError {
  code: ErrorCode;
  message: string;
  retryable: boolean;
  details?: unknown;
}

export interface Generation {
  id: string;
  kind: GenerationKind;
  status: GenerationStatus;
  targetMode: 'auto' | 'pinned';
  connectionId: string;
  modelId: string;
  intent: GenerationIntent;
  compiled: CompileReport;
  prompt: string;
  negativePrompt: string | null;
  params: Record<string, unknown>;
  costEstimateUsd: number | null;
  costActualUsd: number | null;
  outputAssetIds: string[];
  error: GenerationError | null;
  warnings: string[];
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface JobRecord {
  id: string;
  generationId: string;
  connectionId: string;
  state: JobState;
  attempts: number;
  nextPollAt: string | null;
  providerJob: ProviderJobRef | null;
  cancelRequested: boolean;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface GenerationView extends Generation {
  job: JobRecord;
  assets: Asset[];
  queuePosition: number | null;
}
