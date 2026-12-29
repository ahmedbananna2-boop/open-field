import { readFile } from 'node:fs/promises';
import { ApiError, errorStatus } from '../../shared/errors.ts';
import type { ErrorCode } from '../../shared/errors.ts';
import type { CompileReport, GenerationError, GenerationKind, ProviderJobRef } from '../../shared/types.ts';
import type { AdapterRegistry } from '../adapters/registry.ts';
import type { ConnectionSecret, LoadedInput, PollResult, ProviderResult, RawOutput } from '../adapters/types.ts';
import type { Db } from '../db.ts';
import type { EventHub } from '../events.ts';
import type { LogSink } from '../lib/redact.ts';
import { redactSecrets } from '../lib/redact.ts';
import { resolveMediaPath } from '../lib/files.ts';
import { getConnectionSecret } from '../stores/connections.ts';
import { createAsset, deleteAsset, getAssetRow } from '../stores/assets.ts';
import { getGenerationRecord } from '../stores/generations.ts';

export const INTERRUPTED_MESSAGE =
  'Open Field stopped before the provider call finished. The provider may still have received the request — check your provider dashboard before retrying.';
export const AMBIGUOUS_SUBMISSION_MESSAGE =
  'Provider outcome unknown — check your provider dashboard before retrying.';
export const POLL_CANCELLED_WARNING =
  'Cancelled; the provider may still finish and bill this job.';
export const SUBMIT_CANCELLED_WARNING =
  'Cancelled while the request was in flight; the provider may still complete and bill it.';

export interface RunnerContext {
  db: Db;
  events: EventHub;
  registry: AdapterRegistry;
  logger: LogSink;
  dataDir: string;
  maxMediaBytes: number;
  now: () => number;
  pollErrorBaseMs: number;
  pollMaxMs: number;
  maxPollFailures: number;
  pollBaseFor(kind: 'image' | 'video'): number;
  isTokenCurrent(jobId: string, token: number): boolean;
  isStopping(): boolean;
  schedulePoll(jobId: string): void;
}

export interface SubmitInvocation {
  jobId: string;
  generationId: string;
  token: number;
  signal: AbortSignal;
}

export interface PollInvocation {
  jobId: string;
  generationId: string;
  token: number;
  signal: AbortSignal;
}

interface FailureOptions {
  costActualUsd?: number | null;
  warnings?: string[];
  attempts?: number;
  clearProviderJob?: boolean;
}

function nowIso(ctx: Pick<RunnerContext, 'now'>): string {
  return new Date(ctx.now()).toISOString();
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function connectionSecrets(connection: ConnectionSecret | null): string[] {
  if (!connection) {
    return [];
  }
  const secrets: string[] = [];
  if (typeof connection.apiKey === 'string' && connection.apiKey.length > 0) {
    secrets.push(connection.apiKey);
  }
  if (isPlainObject(connection.headers)) {
    for (const value of Object.values(connection.headers)) {
      if (typeof value === 'string' && value.length > 0) {
        secrets.push(value);
      }
    }
  }
  return secrets;
}

function cleanWarnings(values: unknown, secrets: string[] = []): string[] {
  if (!Array.isArray(values)) {
    return [];
  }
  const output: string[] = [];
  for (const value of values) {
    if (typeof value === 'string' && value.length > 0) {
      output.push(redactSecrets(value, secrets));
    }
  }
  return output;
}

function logError(ctx: RunnerContext, secrets: string[], message: string, error: unknown): void {
  const detail = error instanceof Error ? (error.stack ?? error.message) : String(error);
  try {
    ctx.logger.error(redactSecrets(`${message} ${detail}`, secrets));
  } catch {
    // Logging must never break a job transition.
  }
}

function generationError(
  code: ErrorCode,
  message: string,
  retryable: boolean,
): GenerationError {
  return { code, message, retryable };
}

function failIngestion(ctx: RunnerContext, secrets: string[], error: unknown): GenerationError {
  if (error instanceof ApiError) {
    if (error.code === 'provider_response_too_large') {
      return generationError(
        'provider_response_too_large',
        redactSecrets(error.message, secrets),
        false,
      );
    }
    if (error.code === 'unsupported_media_type') {
      return generationError(
        'invalid_provider_response',
        'The provider returned media Open Field could not read.',
        false,
      );
    }
    return generationError(
      'invalid_provider_response',
      redactSecrets(error.message || 'The provider returned invalid media.', secrets),
      false,
    );
  }
  logError(ctx, secrets, 'Output ingestion failed:', error);
  return generationError('internal_error', 'Could not save the generated media.', false);
}

/**
 * Mark a submitting/polling job failed atomically, guarded by the expected
 * job state and a running generation. Returns true when the write was applied.
 */
function finalizeJobFailure(
  ctx: RunnerContext,
  inv: { jobId: string; generationId: string; token: number },
  expectedState: 'submitting' | 'polling',
  error: GenerationError,
  options: FailureOptions = {},
): boolean {
  if (!ctx.isTokenCurrent(inv.jobId, inv.token)) {
    return false;
  }
  const at = nowIso(ctx);
  let applied = false;
  ctx.db.transaction(() => {
    const job = ctx.db.get<{ state: string; attempts: number; provider_job_json: string | null }>(
      'SELECT state, attempts, provider_job_json FROM jobs WHERE id = ? AND generation_id = ?',
      inv.jobId,
      inv.generationId,
    );
    if (!job || job.state !== expectedState) {
      return;
    }
    const generation = ctx.db.get<{ status: string }>(
      'SELECT status FROM generations WHERE id = ?',
      inv.generationId,
    );
    if (!generation || generation.status !== 'running') {
      return;
    }

    const attempts =
      options.attempts === undefined ? Number(job.attempts) : options.attempts;
    const warningsSet =
      options.warnings === undefined ? '' : ', warnings_json = ?';
    const generationParams: Array<string | number | null> = [
      JSON.stringify(error),
      options.costActualUsd ?? null,
      at,
    ];
    if (options.warnings !== undefined) {
      generationParams.push(JSON.stringify(options.warnings));
    }
    generationParams.push(inv.generationId);
    const genResult = ctx.db.run(
      `UPDATE generations SET
         status = 'failed',
         error_json = ?,
         cost_actual_usd = ?,
         output_asset_ids_json = '[]',
         finished_at = ?${warningsSet}
       WHERE id = ? AND status = 'running'`,
      ...generationParams,
    );
    if (genResult.changes !== 1) {
      return;
    }

    const providerJobSql =
      options.clearProviderJob === true
        ? ', provider_job_json = NULL'
        : '';
    ctx.db.run(
      `UPDATE jobs SET
         state = 'failed',
         attempts = ?,
         next_poll_at = NULL,
         last_error = ?,
         updated_at = ?${providerJobSql}
       WHERE id = ? AND state = ?`,
      attempts,
      error.message,
      at,
      inv.jobId,
      expectedState,
    );
    applied = true;
  });
  if (applied) {
    ctx.events.publish({ type: 'generation.updated', generationId: inv.generationId });
  }
  return applied;
}

function isRetryablePollError(code: ErrorCode, retryable: boolean): boolean {
  if (code === 'connection_failed' || code === 'provider_timeout' || code === 'rate_limited') {
    return true;
  }
  if (code === 'provider_error') {
    return retryable !== false;
  }
  return false;
}

function providerResultFailure(
  ctx: RunnerContext,
  inv: { jobId: string; generationId: string; token: number },
  expectedState: 'submitting' | 'polling',
  error: GenerationError,
  options: FailureOptions = {},
): void {
  if (!ctx.isTokenCurrent(inv.jobId, inv.token)) {
    return;
  }
  const record = getGenerationRecord(ctx.db, inv.generationId);
  if (
    !record ||
    record.job.id !== inv.jobId ||
    record.job.state !== expectedState ||
    record.generation.status !== 'running'
  ) {
    return;
  }
  finalizeJobFailure(ctx, inv, expectedState, error, options);
}

/**
 * Ingest provider outputs, then finalize a submitting/polling job as
 * completed. Any partially created assets are removed if ingestion, the
 * final write, or a concurrent transition invalidates the attempt.
 */
async function ingestOutputsAndComplete(
  ctx: RunnerContext,
  inv: { jobId: string; generationId: string; token: number },
  expectedState: 'submitting' | 'polling',
  params: {
    outputs: RawOutput[];
    costActualUsd: number | null;
    baseWarnings: string[];
    extraWarnings: string[];
    prompt: string;
    kind: GenerationKind;
    secrets: string[];
  },
): Promise<void> {
  const createdIds: string[] = [];
  const cleanup = async (): Promise<void> => {
    for (let index = createdIds.length - 1; index >= 0; index -= 1) {
      const id = createdIds[index];
      if (!id) {
        continue;
      }
      try {
        await deleteAsset(ctx.db, ctx.dataDir, id);
      } catch {
        // Best-effort cleanup: never surface filesystem cleanup failures.
      }
    }
    createdIds.length = 0;
  };

  const stillCurrent = (): boolean => {
    if (!ctx.isTokenCurrent(inv.jobId, inv.token)) {
      return false;
    }
    const record = getGenerationRecord(ctx.db, inv.generationId);
    return Boolean(
      record &&
        record.job.id === inv.jobId &&
        record.job.state === expectedState &&
        record.generation.status === 'running',
    );
  };

  try {
    if (!Array.isArray(params.outputs) || params.outputs.length === 0) {
      providerResultFailure(
        ctx,
        inv,
        expectedState,
        generationError('invalid_provider_response', 'The provider returned no media.', false),
        { attempts: 0, costActualUsd: null },
      );
      return;
    }

    const name = params.prompt.slice(0, 60) || `Generated ${params.kind}`;
    for (const rawOutput of params.outputs) {
      if (!stillCurrent()) {
        await cleanup();
        return;
      }
      if (ctx.isStopping()) {
        await cleanup();
        return;
      }
      if (!isPlainObject(rawOutput) || !(rawOutput.bytes instanceof Uint8Array)) {
        throw new ApiError(
          502,
          'invalid_provider_response',
          'The provider returned invalid media.',
        );
      }
      if (rawOutput.bytes.byteLength > ctx.maxMediaBytes) {
        throw new ApiError(
          errorStatus('provider_response_too_large'),
          'provider_response_too_large',
          'The provider response exceeded the configured media size limit.',
        );
      }

      let assetId: string;
      try {
        const asset = await createAsset(ctx.db, ctx.dataDir, {
          bytes: rawOutput.bytes,
          source: 'generated',
          generationId: inv.generationId,
          name,
          allowSniffMime: rawOutput.mime,
        });
        assetId = asset.id;
      } catch (error) {
        await cleanup();
        if (!stillCurrent()) {
          return;
        }
        const mapped = failIngestion(ctx, params.secrets, error);
        providerResultFailure(ctx, inv, expectedState, mapped, {
          attempts: 0,
          costActualUsd: null,
        });
        return;
      }
      createdIds.push(assetId);
      if (!stillCurrent() || ctx.isStopping()) {
        await cleanup();
        return;
      }
    }

    if (!stillCurrent() || ctx.isStopping()) {
      await cleanup();
      return;
    }

    const warnings = [...params.baseWarnings, ...params.extraWarnings];
    const at = nowIso(ctx);
    let finalized = false;
    try {
      ctx.db.transaction(() => {
        const job = ctx.db.get<{ state: string }>(
          'SELECT state FROM jobs WHERE id = ? AND generation_id = ?',
          inv.jobId,
          inv.generationId,
        );
        if (!job || job.state !== expectedState) {
          return;
        }
        const generation = ctx.db.get<{ status: string }>(
          'SELECT status FROM generations WHERE id = ?',
          inv.generationId,
        );
        if (!generation || generation.status !== 'running') {
          return;
        }
        const updated = ctx.db.run(
          `UPDATE generations SET
             status = 'completed',
             cost_actual_usd = ?,
             output_asset_ids_json = ?,
             error_json = NULL,
             warnings_json = ?,
             finished_at = ?
           WHERE id = ? AND status = 'running'`,
          params.costActualUsd,
          JSON.stringify(createdIds),
          JSON.stringify(warnings),
          at,
          inv.generationId,
        );
        if (updated.changes !== 1) {
          return;
        }
        ctx.db.run(
          `UPDATE jobs SET
             state = 'completed',
             attempts = 0,
             next_poll_at = NULL,
             last_error = NULL,
             updated_at = ?
           WHERE id = ? AND state = ?`,
          at,
          inv.jobId,
          expectedState,
        );
        finalized = true;
      });
    } catch (error) {
      await cleanup();
      logError(ctx, params.secrets, 'Finalizing a generation failed:', error);
      if (stillCurrent()) {
        providerResultFailure(
          ctx,
          inv,
          expectedState,
          generationError('internal_error', 'Could not save the generation.', false),
          { attempts: 0, costActualUsd: null },
        );
      }
      return;
    }

    if (!finalized) {
      await cleanup();
      return;
    }
    for (const assetId of createdIds) {
      ctx.events.publish({ type: 'asset.created', assetId });
    }
    ctx.events.publish({ type: 'generation.updated', generationId: inv.generationId });
  } catch (error) {
    await cleanup();
    if (!stillCurrent() || ctx.isStopping()) {
      return;
    }
    const mapped = failIngestion(ctx, params.secrets, error);
    providerResultFailure(ctx, inv, expectedState, mapped, {
      attempts: 0,
      costActualUsd: null,
    });
  }
}

async function loadInputs(
  ctx: RunnerContext,
  generationId: string,
): Promise<{ record: NonNullable<ReturnType<typeof getGenerationRecord>>; inputs: LoadedInput[] }> {
  const record = getGenerationRecord(ctx.db, generationId);
  if (!record) {
    throw new ApiError(404, 'not_found', 'Generation not found.');
  }
  const inputs: LoadedInput[] = [];
  for (const spec of record.generation.compiled.inputs ?? []) {
    const row = getAssetRow(ctx.db, spec.assetId);
    if (!row) {
      throw new ApiError(400, 'invalid_request', 'An input asset was not found.');
    }
    let filePath: string;
    try {
      filePath = resolveMediaPath(ctx.dataDir, row.path);
    } catch {
      throw new ApiError(400, 'invalid_request', 'An input asset file is missing.');
    }
    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(await readFile(filePath));
    } catch {
      throw new ApiError(400, 'invalid_request', 'An input asset file is missing.');
    }
    inputs.push({
      assetId: row.id,
      role: spec.role,
      kind: row.kind,
      mime: row.mime,
      ext: row.ext,
      bytes,
      meta: row.meta,
    });
  }
  return { record, inputs };
}

function submitFailureError(
  ctx: RunnerContext,
  error: unknown,
  secrets: string[],
): GenerationError {
  if (ctx.isStopping()) {
    return generationError('interrupted', INTERRUPTED_MESSAGE, true);
  }
  if (error instanceof ApiError) {
    if (error.code === 'ambiguous_submission') {
      return generationError(
        'ambiguous_submission',
        AMBIGUOUS_SUBMISSION_MESSAGE,
        error.retryable,
      );
    }
    return generationError(
      error.code,
      redactSecrets(error.message || 'The provider request failed.', secrets),
      error.retryable,
    );
  }
  logError(ctx, secrets, 'Provider submission failed unexpectedly:', error);
  return generationError(
    'internal_error',
    'The provider request failed unexpectedly.',
    false,
  );
}

/**
 * Execute one claimed submission. Every await is followed by a fresh row and
 * token check before any terminal write, output ingestion, or poll schedule.
 */
export async function runSubmitInvocation(
  ctx: RunnerContext,
  inv: SubmitInvocation,
): Promise<void> {
  let connection: ConnectionSecret | null = null;
  let secrets: string[] = [];

  const failSubmit = (error: GenerationError): void => {
    providerResultFailure(ctx, inv, 'submitting', error, {
      costActualUsd: null,
      clearProviderJob: true,
    });
  };

  try {
    if (!ctx.isTokenCurrent(inv.jobId, inv.token)) {
      return;
    }
    const startRecord = getGenerationRecord(ctx.db, inv.generationId);
    if (
      !startRecord ||
      startRecord.job.id !== inv.jobId ||
      startRecord.job.state !== 'submitting' ||
      startRecord.generation.status !== 'running'
    ) {
      return;
    }
    connection = getConnectionSecret(ctx.db, startRecord.job.connectionId);
    if (!connection) {
      failSubmit(generationError('internal_error', 'The selected connection was not found.', false));
      return;
    }
    secrets = connectionSecrets(connection);
    const adapter = ctx.registry.get(connection.adapter);

    const loaded = await loadInputs(ctx, inv.generationId);
    const record = loaded.record;
    if (
      !ctx.isTokenCurrent(inv.jobId, inv.token) ||
      record.job.id !== inv.jobId ||
      record.job.state !== 'submitting' ||
      record.generation.status !== 'running'
    ) {
      return;
    }
    if (ctx.isStopping()) {
      failSubmit(generationError('interrupted', INTERRUPTED_MESSAGE, true));
      return;
    }

    const report: CompileReport = record.generation.compiled;
    let result: ProviderResult;
    try {
      result = await adapter.execute(connection, report, loaded.inputs, {
        signal: inv.signal,
      });
    } catch (error) {
      if (!ctx.isTokenCurrent(inv.jobId, inv.token)) {
        return;
      }
      const current = getGenerationRecord(ctx.db, inv.generationId);
      if (
        !current ||
        current.job.id !== inv.jobId ||
        current.job.state !== 'submitting' ||
        current.generation.status !== 'running'
      ) {
        return;
      }
      failSubmit(submitFailureError(ctx, error, secrets));
      return;
    }

    if (!ctx.isTokenCurrent(inv.jobId, inv.token)) {
      return;
    }
    const after = getGenerationRecord(ctx.db, inv.generationId);
    if (
      !after ||
      after.job.id !== inv.jobId ||
      after.job.state !== 'submitting' ||
      after.generation.status !== 'running'
    ) {
      return;
    }
    if (ctx.isStopping()) {
      failSubmit(generationError('interrupted', INTERRUPTED_MESSAGE, true));
      return;
    }
    if (!isPlainObject(result)) {
      failSubmit(
        generationError('invalid_provider_response', 'The provider returned an invalid response.', false),
      );
      return;
    }

    if (result.providerJob !== undefined && result.providerJob !== null) {
      const ref = result.providerJob as ProviderJobRef;
      if (
        !isPlainObject(ref) ||
        typeof ref.providerJobId !== 'string' ||
        ref.providerJobId.length === 0 ||
        typeof ref.pollingUrl !== 'string' ||
        (ref.pollKind !== 'image' && ref.pollKind !== 'video') ||
        typeof ref.submittedAt !== 'number'
      ) {
        failSubmit(
          generationError('invalid_provider_response', 'The provider returned an invalid job reference.', false),
        );
        return;
      }
      if (!ctx.isTokenCurrent(inv.jobId, inv.token) || ctx.isStopping()) {
        if (ctx.isStopping()) {
          failSubmit(generationError('interrupted', INTERRUPTED_MESSAGE, true));
        }
        return;
      }
      const at = nowIso(ctx);
      const nextPollAt = new Date(
        ctx.now() + ctx.pollBaseFor(ref.pollKind),
      ).toISOString();
      const initialWarnings = [
        ...after.generation.warnings,
        ...cleanWarnings(result.warnings, secrets),
      ];
      let stored = false;
      ctx.db.transaction(() => {
        const job = ctx.db.get<{ state: string }>(
          'SELECT state FROM jobs WHERE id = ? AND generation_id = ?',
          inv.jobId,
          inv.generationId,
        );
        if (!job || job.state !== 'submitting') {
          return;
        }
        const generation = ctx.db.get<{ status: string }>(
          'SELECT status FROM generations WHERE id = ?',
          inv.generationId,
        );
        if (!generation || generation.status !== 'running') {
          return;
        }
        const updated = ctx.db.run(
          `UPDATE jobs SET
             state = 'polling',
             provider_job_json = ?,
             next_poll_at = ?,
             attempts = 0,
             last_error = NULL,
             updated_at = ?
           WHERE id = ? AND state = 'submitting'`,
          JSON.stringify(ref),
          nextPollAt,
          at,
          inv.jobId,
        );
        if (updated.changes !== 1) {
          return;
        }
        ctx.db.run(
          'UPDATE generations SET warnings_json = ? WHERE id = ? AND status = ?',
          JSON.stringify(initialWarnings),
          inv.generationId,
          'running',
        );
        stored = true;
      });
      if (stored) {
        ctx.events.publish({ type: 'generation.updated', generationId: inv.generationId });
        ctx.schedulePoll(inv.jobId);
      }
      return;
    }

    await ingestOutputsAndComplete(ctx, inv, 'submitting', {
      outputs: Array.isArray(result.outputs) ? result.outputs : [],
      costActualUsd: result.costActualUsd ?? null,
      baseWarnings: after.generation.warnings,
      extraWarnings: cleanWarnings(result.warnings, secrets),
      prompt: after.generation.prompt,
      kind: after.generation.kind,
      secrets,
    });
  } catch (error) {
    if (!ctx.isTokenCurrent(inv.jobId, inv.token)) {
      return;
    }
    if (ctx.isStopping()) {
      failSubmit(generationError('interrupted', INTERRUPTED_MESSAGE, true));
      return;
    }
    failSubmit(submitFailureError(ctx, error, secrets));
  }
}

function pollFailure(
  ctx: RunnerContext,
  inv: PollInvocation,
  error: GenerationError,
  options: FailureOptions = {},
): void {
  providerResultFailure(ctx, inv, 'polling', error, {
    clearProviderJob: false,
    ...options,
  });
}

function redactedPollMessage(
  message: unknown,
  fallback: string,
  secrets: string[],
): string {
  const raw = typeof message === 'string' && message.trim().length > 0 ? message : fallback;
  return redactSecrets(raw, secrets);
}

async function handlePollThrown(
  ctx: RunnerContext,
  inv: PollInvocation,
  error: unknown,
  providerJob: ProviderJobRef,
  secrets: string[],
): Promise<void> {
  if (!ctx.isTokenCurrent(inv.jobId, inv.token) || ctx.isStopping()) {
    return;
  }
  const record = getGenerationRecord(ctx.db, inv.generationId);
  if (
    !record ||
    record.job.id !== inv.jobId ||
    record.job.state !== 'polling' ||
    record.generation.status !== 'running'
  ) {
    return;
  }

  let code: ErrorCode = 'internal_error';
  let message = 'The provider request failed unexpectedly.';
  let retryable = false;
  if (error instanceof ApiError) {
    code = error.code;
    message = redactedPollMessage(error.message, 'The provider request failed.', secrets);
    retryable = isRetryablePollError(error.code, error.retryable);
  } else {
    logError(ctx, secrets, 'Provider poll failed unexpectedly:', error);
  }

  if (!retryable) {
    pollFailure(ctx, inv, generationError(code, message, false), {
      costActualUsd: null,
    });
    return;
  }

  const attempts = record.job.attempts + 1;
  if (attempts >= ctx.maxPollFailures) {
    const exhaustedMessage = `Lost contact with the provider while checking this job after ${ctx.maxPollFailures} attempts. Provider job ID: ${providerJob.providerJobId}. Check the provider before retrying.`;
    pollFailure(
      ctx,
      inv,
      generationError('poll_failed', exhaustedMessage, false),
      { costActualUsd: null, attempts },
    );
    return;
  }

  if (!ctx.isTokenCurrent(inv.jobId, inv.token) || ctx.isStopping()) {
    return;
  }
  const delayMs = Math.min(
    ctx.pollMaxMs,
    ctx.pollErrorBaseMs * 2 ** (attempts - 1),
  );
  const at = nowIso(ctx);
  const nextPollAt = new Date(ctx.now() + delayMs).toISOString();
  let updated = false;
  ctx.db.transaction(() => {
    const job = ctx.db.get<{ state: string }>(
      'SELECT state FROM jobs WHERE id = ? AND generation_id = ?',
      inv.jobId,
      inv.generationId,
    );
    if (!job || job.state !== 'polling') {
      return;
    }
    const generation = ctx.db.get<{ status: string }>(
      'SELECT status FROM generations WHERE id = ?',
      inv.generationId,
    );
    if (!generation || generation.status !== 'running') {
      return;
    }
    const result = ctx.db.run(
      `UPDATE jobs SET
         attempts = ?,
         next_poll_at = ?,
         last_error = ?,
         updated_at = ?
       WHERE id = ? AND state = 'polling'`,
      attempts,
      nextPollAt,
      message,
      at,
      inv.jobId,
    );
    updated = result.changes === 1;
  });
  if (updated) {
    ctx.schedulePoll(inv.jobId);
  }
}

async function handlePollResult(
  ctx: RunnerContext,
  inv: PollInvocation,
  providerJob: ProviderJobRef,
  result: PollResult,
  rawRecord: NonNullable<ReturnType<typeof getGenerationRecord>>,
  secrets: string[],
): Promise<void> {
  if (!ctx.isTokenCurrent(inv.jobId, inv.token) || ctx.isStopping()) {
    return;
  }
  if (!isPlainObject(result) || typeof result.status !== 'string') {
    pollFailure(
      ctx,
      inv,
      generationError('invalid_provider_response', 'The provider returned an invalid poll response.', false),
      { costActualUsd: null, attempts: 0 },
    );
    return;
  }

  if (result.status === 'pending' || result.status === 'running') {
    if (!ctx.isTokenCurrent(inv.jobId, inv.token) || ctx.isStopping()) {
      return;
    }
    const at = nowIso(ctx);
    const nextPollAt = new Date(
      ctx.now() + ctx.pollBaseFor(providerJob.pollKind),
    ).toISOString();
    ctx.db.transaction(() => {
      const job = ctx.db.get<{ state: string }>(
        'SELECT state FROM jobs WHERE id = ? AND generation_id = ?',
        inv.jobId,
        inv.generationId,
      );
      if (!job || job.state !== 'polling') {
        return;
      }
      const generation = ctx.db.get<{ status: string }>(
        'SELECT status FROM generations WHERE id = ?',
        inv.generationId,
      );
      if (!generation || generation.status !== 'running') {
        return;
      }
      ctx.db.run(
        `UPDATE jobs SET
           attempts = 0,
           next_poll_at = ?,
           last_error = NULL,
           updated_at = ?
         WHERE id = ? AND state = 'polling'`,
        nextPollAt,
        at,
        inv.jobId,
      );
    });
    ctx.schedulePoll(inv.jobId);
    return;
  }

  if (result.status === 'completed') {
    await ingestOutputsAndComplete(ctx, inv, 'polling', {
      outputs: Array.isArray(result.outputs) ? result.outputs : [],
      costActualUsd: result.costActualUsd ?? null,
      baseWarnings: rawRecord.generation.warnings,
      extraWarnings: cleanWarnings(result.warnings, secrets),
      prompt: rawRecord.generation.prompt,
      kind: rawRecord.generation.kind,
      secrets,
    });
    return;
  }

  if (result.status === 'failed') {
    const code =
      result.error && typeof result.error.code === 'string'
        ? (result.error.code as ErrorCode)
        : 'provider_error';
    const message = redactedPollMessage(
      result.error?.message,
      'The provider could not complete this job.',
      secrets,
    );
    const warnings = [
      ...rawRecord.generation.warnings,
      ...cleanWarnings(result.warnings, secrets),
    ];
    pollFailure(ctx, inv, generationError(code, message, false), {
      costActualUsd: result.costActualUsd ?? null,
      warnings,
      attempts: 0,
    });
    return;
  }

  pollFailure(
    ctx,
    inv,
    generationError('invalid_provider_response', 'The provider returned an unknown poll status.', false),
    { costActualUsd: null, attempts: 0 },
  );
}

/**
 * Poll one provider job. Thrown errors auto-retry only the transient classes;
 * terminal transitions are guarded by job state and the poll invocation token.
 */
export async function runPollInvocation(
  ctx: RunnerContext,
  inv: PollInvocation,
): Promise<void> {
  if (!ctx.isTokenCurrent(inv.jobId, inv.token) || ctx.isStopping()) {
    return;
  }
  const record = getGenerationRecord(ctx.db, inv.generationId);
  if (
    !record ||
    record.job.id !== inv.jobId ||
    record.job.state !== 'polling' ||
    record.generation.status !== 'running'
  ) {
    return;
  }
  const providerJob = record.job.providerJob;
  if (!providerJob) {
    pollFailure(
      ctx,
      inv,
      generationError('invalid_provider_response', 'The provider job reference is missing.', false),
      { costActualUsd: null },
    );
    return;
  }
  const connection = getConnectionSecret(ctx.db, record.job.connectionId);
  if (!connection) {
    pollFailure(
      ctx,
      inv,
      generationError('internal_error', 'The selected connection was not found.', false),
      { costActualUsd: null },
    );
    return;
  }
  const secrets = connectionSecrets(connection);
  let adapter;
  try {
    adapter = ctx.registry.get(connection.adapter);
  } catch (error) {
    if (error instanceof ApiError) {
      pollFailure(
        ctx,
        inv,
        generationError(error.code, redactSecrets(error.message, secrets), false),
        { costActualUsd: null },
      );
    } else {
      logError(ctx, secrets, 'Resolving the provider adapter failed:', error);
      pollFailure(
        ctx,
        inv,
        generationError('internal_error', 'The provider request failed unexpectedly.', false),
        { costActualUsd: null },
      );
    }
    return;
  }
  if (typeof adapter.pollJob !== 'function') {
    pollFailure(
      ctx,
      inv,
      generationError('missing_capability', 'The selected connection cannot check provider jobs.', false),
      { costActualUsd: null },
    );
    return;
  }

  let result: PollResult;
  try {
    result = await adapter.pollJob(connection, providerJob, { signal: inv.signal });
  } catch (error) {
    await handlePollThrown(ctx, inv, error, providerJob, secrets);
    return;
  }

  if (!ctx.isTokenCurrent(inv.jobId, inv.token) || ctx.isStopping()) {
    return;
  }
  const current = getGenerationRecord(ctx.db, inv.generationId);
  if (
    !current ||
    current.job.id !== inv.jobId ||
    current.job.state !== 'polling' ||
    current.generation.status !== 'running'
  ) {
    return;
  }
  await handlePollResult(ctx, inv, providerJob, result, current, secrets);
}
