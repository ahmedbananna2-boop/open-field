import { ApiError } from '../../shared/errors.ts';
import type {
  CompileReport,
  Connection,
  ProviderJobRef,
  RequestPreview,
} from '../../shared/types.ts';
import type {
  ConnectionSecret,
  ConnectionTestResult,
  DiscoveryResult,
  InputMeta,
  LoadedInput,
  PollResult,
  ProviderAdapter,
  ProviderResult,
  RawOutput,
} from '../../server/adapters/types.ts';

export const FAKE_PROVIDER_JOB: ProviderJobRef = {
  providerJobId: 'pjob_1',
  pollingUrl: 'https://fake.invalid/jobs/pjob_1',
  pollKind: 'image',
  submittedAt: 1_700_000_000_000,
};

export const FAKE_WARNING = 'Fake adapter warning.';

export function tinyPngBytes(width = 2, height = 2): Uint8Array {
  const header = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(header, 0);
  header.writeUInt32BE(13, 8);
  header.write('IHDR', 12, 'ascii');
  header.writeUInt32BE(width, 16);
  header.writeUInt32BE(height, 20);
  header[24] = 8;
  header[25] = 2;
  const iend = Buffer.from([0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);
  return new Uint8Array(Buffer.concat([header, iend]));
}

export function pngOutput(bytes: Uint8Array = tinyPngBytes()): RawOutput {
  return { kind: 'image', bytes, mime: 'image/png' };
}

export function videoOutput(bytes: Uint8Array = tinyMp4Bytes()): RawOutput {
  return { kind: 'video', bytes, mime: 'video/mp4' };
}

export function tinyMp4Bytes(): Uint8Array {
  return Uint8Array.from([
    0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32, 0x00, 0x00, 0x00,
    0x00, 0x6d, 0x70, 0x34, 0x32, 0x69, 0x73, 0x6f, 0x6d,
  ]);
}

export interface FakeExecuteCall {
  conn: ConnectionSecret;
  report: CompileReport;
  inputs: LoadedInput[];
  signal: AbortSignal;
}

export interface FakePollCall {
  conn: ConnectionSecret;
  ref: ProviderJobRef;
  signal: AbortSignal;
}

export type FakeExecuteHandler = (
  call: FakeExecuteCall,
) => ProviderResult | Promise<ProviderResult>;

export type FakePollHandler = (call: FakePollCall) => PollResult | Promise<PollResult>;

export interface FakeAdapterHarness {
  adapter: ProviderAdapter;
  executeCalls: FakeExecuteCall[];
  pollCalls: FakePollCall[];
  setExecuteHandler(handler: FakeExecuteHandler): void;
  setPollHandler(handler: FakePollHandler): void;
  useDefaultExecute(): void;
  useDefaultPoll(): void;
}

function defaultExecute(_call: FakeExecuteCall): ProviderResult {
  return {
    outputs: [pngOutput()],
    costActualUsd: 0.12,
    warnings: [FAKE_WARNING],
  };
}

function defaultPoll(_call: FakePollCall): PollResult {
  return {
    status: 'completed',
    outputs: [pngOutput()],
    costActualUsd: 0.34,
  };
}

/**
 * Controllable provider adapter for job lifecycle tests. Records the public
 * connection (never the key), report, inputs, and abort signal for every
 * execute/poll call.
 */
export function createFakeAdapter(): FakeAdapterHarness {
  let executeHandler: FakeExecuteHandler = defaultExecute;
  let pollHandler: FakePollHandler = defaultPoll;
  const executeCalls: FakeExecuteCall[] = [];
  const pollCalls: FakePollCall[] = [];

  const adapter: ProviderAdapter = {
    kind: 'openai',
    defaultConcurrency: 1,

    async testConnection(): Promise<ConnectionTestResult> {
      return { ok: true, modelCount: 1 };
    },

    async discoverModels(): Promise<DiscoveryResult> {
      return { models: [], warnings: [] };
    },

    previewRequest(
      conn: Connection,
      report: Omit<CompileReport, 'request'>,
      inputs: InputMeta[],
    ): RequestPreview {
      return {
        adapter: 'openai',
        method: 'POST',
        url: `${conn.baseUrl.replace(/\/+$/, '')}/images/generations`,
        body: {
          model: report.target.modelId,
          prompt: report.finalPrompt,
          inputs: inputs.map((input) => input.assetId),
        },
      };
    },

    async execute(conn, report, inputs, ctx): Promise<ProviderResult> {
      const call: FakeExecuteCall = {
        conn,
        report,
        inputs,
        signal: ctx.signal,
      };
      executeCalls.push(call);
      return executeHandler(call);
    },

    async pollJob(conn, ref, ctx): Promise<PollResult> {
      const call: FakePollCall = { conn, ref, signal: ctx.signal };
      pollCalls.push(call);
      return pollHandler(call);
    },
  };

  return {
    adapter,
    executeCalls,
    pollCalls,
    setExecuteHandler(handler) {
      executeHandler = handler;
    },
    setPollHandler(handler) {
      pollHandler = handler;
    },
    useDefaultExecute() {
      executeHandler = defaultExecute;
    },
    useDefaultPoll() {
      pollHandler = defaultPoll;
    },
  };
}

/** Convenience typed ApiError factory for fake adapters. */
export function apiError(
  code: ConstructorParameters<typeof ApiError>[1],
  message: string,
  options: { status?: number; retryable?: boolean; details?: unknown } = {},
): ApiError {
  return new ApiError(
    options.status ?? 502,
    code,
    message,
    options.details,
    options.retryable ?? false,
  );
}
