import type { ErrorCode } from '../../shared/errors.ts';
import type {
  AdapterKind,
  AssetKind,
  CompileReport,
  Connection,
  InputRole,
  ModelDescriptor,
  RequestPreview,
} from '../../shared/types.ts';

export type ConnectionSecret = Connection & { apiKey: string | null };

export type LoadedInput = {
  assetId: string;
  role: InputRole;
  kind: AssetKind;
  mime: string;
  ext: string;
  bytes: Uint8Array;
  meta?: Record<string, unknown>;
};

export type InputMeta = {
  assetId: string;
  role: InputRole;
  kind: AssetKind;
  mime?: string;
  ext?: string;
};

export type RawOutput = {
  kind: AssetKind;
  bytes: Uint8Array;
  mime: string;
  meta?: Record<string, unknown>;
};

export type ProviderJobRef = {
  providerJobId: string;
  pollingUrl: string;
  pollKind: 'image' | 'video';
  submittedAt: number;
};

export type ProviderResult = {
  outputs: RawOutput[];
  costActualUsd?: number | null;
  providerJob?: ProviderJobRef;
  warnings?: string[];
};

export type PollResult = {
  status: 'pending' | 'running' | 'completed' | 'failed';
  outputs?: RawOutput[];
  costActualUsd?: number | null;
  error?: { message: string; code?: ErrorCode };
  warnings?: string[];
};

export type ChatContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } };

export type ChatMessage = {
  role: string;
  content: string | ChatContentPart[];
};

export type ChatRequest = {
  model: string;
  messages: ChatMessage[];
  stream?: boolean;
  temperature?: number;
  max_tokens?: number;
  maxTokens?: number;
};

export type ChatResult = {
  text: string;
  costActualUsd?: number | null;
};

export type ConnectionTestResult = {
  ok: boolean;
  modelCount?: number;
  code?: ErrorCode;
  message?: string;
};

export type DiscoveryResult = {
  models: ModelDescriptor[];
  warnings: string[];
};

export interface ProviderAdapter {
  kind: AdapterKind;
  defaultConcurrency: number;
  testConnection(conn: ConnectionSecret, signal?: AbortSignal): Promise<ConnectionTestResult>;
  discoverModels(conn: ConnectionSecret, signal?: AbortSignal): Promise<DiscoveryResult>;
  previewRequest(
    conn: Connection,
    report: Omit<CompileReport, 'request'>,
    inputs: InputMeta[],
  ): RequestPreview;
  execute(
    conn: ConnectionSecret,
    report: CompileReport,
    inputs: LoadedInput[],
    ctx: { signal: AbortSignal },
  ): Promise<ProviderResult>;
  pollJob?(
    conn: ConnectionSecret,
    ref: ProviderJobRef,
    ctx: { signal: AbortSignal },
  ): Promise<PollResult>;
  chat?(conn: ConnectionSecret, req: ChatRequest, signal?: AbortSignal): Promise<ChatResult>;
}
