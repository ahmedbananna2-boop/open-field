import { ApiError } from '../../shared/errors.ts';
import type { ErrorCode } from '../../shared/errors.ts';
import type {
  Asset,
  CompileReport,
  Generation,
  GenerationError,
  GenerationIntent,
  GenerationKind,
  GenerationStatus,
  GenerationView,
  JobRecord,
  JobState,
  ProviderJobRef,
} from '../../shared/types.ts';
import type { Db, SqlParam } from '../db.ts';
import { getAssetRow } from './assets.ts';
import { newId } from '../lib/ids.ts';

export interface GenerationListQuery {
  status?: unknown;
  kind?: unknown;
  active?: unknown;
  limit?: unknown;
  offset?: unknown;
}

export interface GenerationListResult {
  generations: GenerationView[];
  total: number;
  nextOffset: number | null;
}

export interface GenerationRecord {
  generation: Generation;
  job: JobRecord;
}

interface GenerationDbRow {
  id: string;
  kind: string;
  status: string;
  target_mode: string;
  connection_id: string | null;
  model_id: string | null;
  intent_json: string;
  compiled_json: string | null;
  prompt: string;
  negative_prompt: string | null;
  params_json: string | null;
  cost_estimate_usd: number | null;
  cost_actual_usd: number | null;
  output_asset_ids_json: string;
  error_json: string | null;
  warnings_json: string;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
}

interface JobDbRow {
  id: string;
  generation_id: string;
  connection_id: string;
  state: string;
  attempts: number;
  next_poll_at: string | null;
  provider_job_json: string | null;
  cancel_requested: number;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

const STATUSES: readonly GenerationStatus[] = [
  'queued',
  'running',
  'completed',
  'failed',
  'cancelled',
];
const KINDS: readonly GenerationKind[] = ['image', 'video'];

class CorruptRowError extends Error {}

function invalid(message: string): ApiError {
  return new ApiError(400, 'invalid_request', message);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseJson(text: string | null, field: string): unknown {
  if (text === null) {
    throw new CorruptRowError(`Generation row has no ${field}.`);
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new CorruptRowError(`Generation row has invalid ${field}.`);
  }
}

function parseObject(text: string | null, field: string): Record<string, unknown> {
  const parsed = parseJson(text, field);
  if (!isPlainObject(parsed)) {
    throw new CorruptRowError(`Generation row ${field} is not an object.`);
  }
  return parsed;
}

function parseStringArray(text: string | null, field: string): string[] {
  const parsed = parseJson(text, field);
  if (!Array.isArray(parsed) || parsed.some((item) => typeof item !== 'string')) {
    throw new CorruptRowError(`Generation row ${field} is not a string array.`);
  }
  return parsed as string[];
}

function parseProviderJob(text: string | null): ProviderJobRef | null {
  if (text === null) {
    return null;
  }
  const parsed = parseObject(text, 'provider_job_json');
  if (
    typeof parsed.providerJobId !== 'string' ||
    parsed.providerJobId.length === 0 ||
    typeof parsed.pollingUrl !== 'string' ||
    (parsed.pollKind !== 'image' && parsed.pollKind !== 'video') ||
    typeof parsed.submittedAt !== 'number' ||
    !Number.isFinite(parsed.submittedAt)
  ) {
    throw new CorruptRowError('Generation row has an invalid provider job reference.');
  }
  return {
    providerJobId: parsed.providerJobId,
    pollingUrl: parsed.pollingUrl,
    pollKind: parsed.pollKind,
    submittedAt: parsed.submittedAt,
  };
}

function parseGenerationError(text: string | null): GenerationError | null {
  if (text === null) {
    return null;
  }
  const parsed = parseObject(text, 'error_json');
  if (
    typeof parsed.code !== 'string' ||
    typeof parsed.message !== 'string' ||
    typeof parsed.retryable !== 'boolean'
  ) {
    throw new CorruptRowError('Generation row has an invalid error.');
  }
  const error: GenerationError = {
    code: parsed.code as ErrorCode,
    message: parsed.message,
    retryable: parsed.retryable,
  };
  if (parsed.details !== undefined) {
    error.details = parsed.details;
  }
  return error;
}

function nullableNumber(value: number | null): number | null {
  return value === null ? null : Number(value);
}

function toRecord(generationRow: GenerationDbRow, jobRow: JobDbRow): GenerationRecord {
  const intent = parseObject(generationRow.intent_json, 'intent_json') as unknown as GenerationIntent;
  const compiled = parseObject(
    generationRow.compiled_json,
    'compiled_json',
  ) as unknown as CompileReport;
  const params =
    generationRow.params_json === null
      ? {}
      : parseObject(generationRow.params_json, 'params_json');
  const outputAssetIds = parseStringArray(
    generationRow.output_asset_ids_json,
    'output_asset_ids_json',
  );
  const warnings = parseStringArray(generationRow.warnings_json, 'warnings_json');
  const error = parseGenerationError(generationRow.error_json);
  const providerJob = parseProviderJob(jobRow.provider_job_json);

  const generation: Generation = {
    id: generationRow.id,
    kind: generationRow.kind as GenerationKind,
    status: generationRow.status as GenerationStatus,
    targetMode: generationRow.target_mode as Generation['targetMode'],
    connectionId: generationRow.connection_id ?? '',
    modelId: generationRow.model_id ?? '',
    intent,
    compiled,
    prompt: generationRow.prompt,
    negativePrompt: generationRow.negative_prompt,
    params,
    costEstimateUsd: nullableNumber(generationRow.cost_estimate_usd),
    costActualUsd: nullableNumber(generationRow.cost_actual_usd),
    outputAssetIds,
    error,
    warnings,
    createdAt: generationRow.created_at,
    startedAt: generationRow.started_at,
    finishedAt: generationRow.finished_at,
  };

  const job: JobRecord = {
    id: jobRow.id,
    generationId: jobRow.generation_id,
    connectionId: jobRow.connection_id,
    state: jobRow.state as JobState,
    attempts: Number(jobRow.attempts),
    nextPollAt: jobRow.next_poll_at,
    providerJob,
    cancelRequested: Number(jobRow.cancel_requested) !== 0,
    lastError: jobRow.last_error,
    createdAt: jobRow.created_at,
    updatedAt: jobRow.updated_at,
  };

  return { generation, job };
}

function loadJobRow(db: Db, generationId: string): JobDbRow | undefined {
  return db.get<JobDbRow>('SELECT * FROM jobs WHERE generation_id = ?', generationId);
}

/**
 * Load the parsed generation and its job. Returns null when either row is
 * missing or contains corrupt JSON, so callers never crash on a damaged row.
 */
export function getGenerationRecord(db: Db, id: string): GenerationRecord | null {
  const generationRow = db.get<GenerationDbRow>('SELECT * FROM generations WHERE id = ?', id);
  if (!generationRow) {
    return null;
  }
  const jobRow = loadJobRow(db, id);
  if (!jobRow) {
    return null;
  }
  try {
    return toRecord(generationRow, jobRow);
  } catch (error) {
    if (error instanceof CorruptRowError) {
      return null;
    }
    throw error;
  }
}

export function getQueuePosition(db: Db, generationId: string): number | null {
  const job = db.get<{
    id: string;
    connection_id: string;
    state: string;
    created_at: string;
  }>(
    'SELECT id, connection_id, state, created_at FROM jobs WHERE generation_id = ?',
    generationId,
  );
  if (!job || job.state !== 'queued') {
    return null;
  }
  const earlier = db.get<{ count: number }>(
    `SELECT COUNT(*) AS count
     FROM jobs
     WHERE connection_id = ? AND state = 'queued'
       AND (created_at < ? OR (created_at = ? AND id < ?))`,
    job.connection_id,
    job.created_at,
    job.created_at,
    job.id,
  );
  return 1 + Number(earlier?.count ?? 0);
}

function outputAssets(db: Db, ids: string[]): Asset[] {
  const assets: Asset[] = [];
  for (const id of ids) {
    const row = getAssetRow(db, id);
    if (!row) {
      continue;
    }
    const { path: _path, ...asset } = row;
    assets.push(asset);
  }
  return assets;
}

export function getGenerationView(db: Db, id: string): GenerationView | null {
  const record = getGenerationRecord(db, id);
  if (!record) {
    return null;
  }
  return {
    ...record.generation,
    job: record.job,
    assets: outputAssets(db, record.generation.outputAssetIds),
    queuePosition: getQueuePosition(db, id),
  };
}

function parseEnum<T extends string>(
  value: unknown,
  name: string,
  allowed: readonly T[],
): T | undefined {
  if (value === undefined || value === null || value === '') {
    return undefined;
  }
  if (typeof value !== 'string' || !allowed.includes(value as T)) {
    throw invalid(`${name} must be one of ${allowed.map((entry) => `"${entry}"`).join(', ')}.`);
  }
  return value as T;
}

function parseIntegerQuery(
  value: unknown,
  name: string,
  fallback: number,
  min: number,
  max: number,
): number {
  if (value === undefined || value === null || value === '') {
    return fallback;
  }
  let parsed: number;
  if (typeof value === 'number') {
    parsed = value;
  } else if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    parsed = Number(value.trim());
  } else {
    throw invalid(`${name} must be an integer.`);
  }
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
    throw invalid(`${name} must be between ${min} and ${max}.`);
  }
  return parsed;
}

function parseActive(value: unknown): boolean | undefined {
  if (value === undefined || value === null || value === '') {
    return undefined;
  }
  if (typeof value === 'boolean') {
    return value;
  }
  if (value === '1' || value === 'true') {
    return true;
  }
  if (value === '0' || value === 'false') {
    return false;
  }
  throw invalid('active must be 1.');
}

/**
 * Create a queued generation and its job in one transaction.
 * The job id is derived independently and generation_id is UNIQUE.
 */
export function createGeneration(
  db: Db,
  normalized: GenerationIntent,
  report: CompileReport,
  nowIso: string,
): string {
  const id = newId('gen');
  const jobId = newId('job');
  const warnings = Array.isArray(report.warnings) ? report.warnings : [];
  db.transaction(() => {
    db.run(
      `INSERT INTO generations
        (id, kind, status, target_mode, connection_id, model_id, intent_json, compiled_json,
         prompt, negative_prompt, params_json, cost_estimate_usd, cost_actual_usd,
         output_asset_ids_json, error_json, warnings_json, created_at, started_at, finished_at)
       VALUES (?, ?, 'queued', ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, '[]', NULL, ?, ?, NULL, NULL)`,
      id,
      normalized.kind,
      normalized.target.mode,
      report.target.connectionId,
      report.target.modelId,
      JSON.stringify(normalized),
      JSON.stringify(report),
      report.prompt,
      report.negativePrompt ?? null,
      JSON.stringify(report.nativeParams ?? {}),
      report.estimate.usd,
      JSON.stringify(warnings),
      nowIso,
    );
    db.run(
      `INSERT INTO jobs
        (id, generation_id, connection_id, state, attempts, next_poll_at,
         provider_job_json, cancel_requested, last_error, created_at, updated_at)
       VALUES (?, ?, ?, 'queued', 0, NULL, NULL, 0, NULL, ?, ?)`,
      jobId,
      id,
      report.target.connectionId,
      nowIso,
      nowIso,
    );
  });
  return id;
}

/**
 * List generations newest first. Corrupt rows are skipped, so pagination and
 * totals are computed from readable rows only.
 */
export function listGenerationViews(
  db: Db,
  query: GenerationListQuery = {},
): GenerationListResult {
  const source = isPlainObject(query) ? query : {};
  const status = parseEnum(source.status, 'status', STATUSES);
  const kind = parseEnum(source.kind, 'kind', KINDS);
  const active = parseActive(source.active);
  const limit = parseIntegerQuery(source.limit, 'limit', 50, 1, 100);
  const offset = parseIntegerQuery(source.offset, 'offset', 0, 0, Number.MAX_SAFE_INTEGER);
  if (active === true && status !== undefined) {
    throw invalid('active and status cannot be used together.');
  }

  const conditions: string[] = [];
  const params: SqlParam[] = [];
  if (active === true) {
    conditions.push("g.status IN ('queued', 'running')");
  } else if (status !== undefined) {
    conditions.push('g.status = ?');
    params.push(status);
  }
  if (kind !== undefined) {
    conditions.push('g.kind = ?');
    params.push(kind);
  }
  const where = conditions.length > 0 ? ` WHERE ${conditions.join(' AND ')}` : '';
  const rows = db.all<GenerationDbRow>(
    `SELECT g.* FROM generations g${where}
     ORDER BY g.created_at DESC, g.rowid DESC`,
    ...params,
  );

  const views: GenerationView[] = [];
  for (const row of rows) {
    const jobRow = loadJobRow(db, row.id);
    if (!jobRow) {
      continue;
    }
    let record: GenerationRecord;
    try {
      record = toRecord(row, jobRow);
    } catch (error) {
      if (error instanceof CorruptRowError) {
        continue;
      }
      throw error;
    }
    views.push({
      ...record.generation,
      job: record.job,
      assets: outputAssets(db, record.generation.outputAssetIds),
      queuePosition: getQueuePosition(db, row.id),
    });
  }

  const total = views.length;
  const generations = views.slice(offset, offset + limit);
  const nextOffset = offset + generations.length < total ? offset + generations.length : null;
  return { generations, total, nextOffset };
}

/**
 * Reset a failed or cancelled generation and its existing job for a retry.
 * Compiled report, intent, and estimate are never mutated.
 */
export function resetForRetry(db: Db, generationId: string, nowIso: string): GenerationView {
  const record = getGenerationRecord(db, generationId);
  if (!record) {
    throw new ApiError(404, 'not_found', 'Generation not found.');
  }
  if (
    (record.generation.status !== 'failed' && record.generation.status !== 'cancelled') ||
    (record.job.state !== 'failed' && record.job.state !== 'cancelled')
  ) {
    throw new ApiError(409, 'conflict', 'Only failed or cancelled generations can be retried.');
  }

  const compileWarnings = Array.isArray(record.generation.compiled.warnings)
    ? record.generation.compiled.warnings
    : [];

  db.transaction(() => {
    const changed = db.run(
      `UPDATE generations SET
         status = 'queued',
         cost_actual_usd = NULL,
         output_asset_ids_json = '[]',
         error_json = NULL,
         warnings_json = ?,
         started_at = NULL,
         finished_at = NULL
       WHERE id = ? AND status IN ('failed', 'cancelled')`,
      JSON.stringify(compileWarnings),
      generationId,
    );
    if (changed.changes !== 1) {
      throw new ApiError(409, 'conflict', 'This generation changed and cannot be retried.');
    }
    db.run(
      `UPDATE jobs SET
         state = 'queued',
         attempts = 0,
         next_poll_at = NULL,
         provider_job_json = NULL,
         cancel_requested = 0,
         last_error = NULL,
         updated_at = ?
       WHERE generation_id = ? AND state IN ('failed', 'cancelled')`,
      nowIso,
      generationId,
    );
  });

  return getGenerationView(db, generationId)!;
}
