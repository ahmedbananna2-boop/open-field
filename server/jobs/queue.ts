import { ApiError } from '../../shared/errors.ts';
import type { GenerationView } from '../../shared/types.ts';
import type { AdapterRegistry } from '../adapters/registry.ts';
import type { Db } from '../db.ts';
import type { EventHub } from '../events.ts';
import type { LogSink } from '../lib/redact.ts';
import { redactSecrets } from '../lib/redact.ts';
import { getConnectionSecret } from '../stores/connections.ts';
import {
  getGenerationRecord,
  getGenerationView,
  getQueuePosition as readQueuePosition,
  resetForRetry,
} from '../stores/generations.ts';
import {
  INTERRUPTED_MESSAGE,
  POLL_CANCELLED_WARNING,
  SUBMIT_CANCELLED_WARNING,
  runPollInvocation,
  runSubmitInvocation,
  type RunnerContext,
} from './runner.ts';

export interface JobOptions {
  pollBaseMs?: number;
  pollErrorBaseMs?: number;
  pollMaxMs?: number;
  maxPollFailures?: number;
  shutdownGraceMs?: number;
}

export interface JobManager {
  start(): void;
  kick(): void;
  cancel(generationId: string): GenerationView;
  retry(generationId: string): GenerationView;
  stop(): Promise<void>;
  getQueuePosition(generationId: string): number | null;
}

export interface JobManagerDeps {
  db: Db;
  events: EventHub;
  registry: AdapterRegistry;
  logger: LogSink;
  dataDir: string;
  maxMediaBytes: number;
  options?: JobOptions;
  now?: () => number;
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

interface ActiveInvocation {
  jobId: string;
  generationId: string;
  kind: 'submit' | 'poll';
  token: number;
  controller: AbortController;
  promise: Promise<void>;
}

interface ClaimedJob {
  jobId: string;
  generationId: string;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isValidProviderJobJson(text: string | null): boolean {
  if (text === null) {
    return false;
  }
  try {
    const parsed = JSON.parse(text) as unknown;
    return (
      isPlainObject(parsed) &&
      typeof parsed.providerJobId === 'string' &&
      parsed.providerJobId.length > 0 &&
      typeof parsed.pollingUrl === 'string' &&
      (parsed.pollKind === 'image' || parsed.pollKind === 'video') &&
      typeof parsed.submittedAt === 'number' &&
      Number.isFinite(parsed.submittedAt)
    );
  } catch {
    return false;
  }
}

/**
 * Create the SQLite-backed job manager. The manager owns in-memory timers,
 * abort controllers and invocation tokens only; all durable state is in SQLite.
 */
export function createJobManager(deps: JobManagerDeps): JobManager {
  const { db, events, registry, logger, dataDir, maxMediaBytes } = deps;
  const now = deps.now ?? Date.now;
  const options = deps.options ?? {};
  const pollBaseOption = options.pollBaseMs;
  const pollErrorBaseMs = options.pollErrorBaseMs ?? 2000;
  const pollMaxMs = options.pollMaxMs ?? 30000;
  const maxPollFailures = options.maxPollFailures ?? 5;
  const shutdownGraceMs = options.shutdownGraceMs ?? 5000;

  let stopping = false;
  let started = false;
  let kickScheduled = false;
  let stopPromise: Promise<void> | null = null;
  let tokenCounter = 0;

  const tokens = new Map<string, number>();
  const activeByJob = new Map<string, ActiveInvocation>();
  const pollTimers = new Map<string, NodeJS.Timeout>();

  const isoAt = (ms: number): string => new Date(ms).toISOString();

  function pollBaseFor(kind: 'image' | 'video'): number {
    if (pollBaseOption !== undefined) {
      return pollBaseOption;
    }
    return kind === 'video' ? 4000 : 2500;
  }

  function isTokenCurrent(jobId: string, token: number): boolean {
    return (
      tokens.get(jobId) === token &&
      activeByJob.get(jobId)?.token === token
    );
  }

  function clearPollTimer(jobId: string): void {
    const timer = pollTimers.get(jobId);
    if (timer) {
      clearTimeout(timer);
      pollTimers.delete(jobId);
    }
  }

  function invalidateToken(jobId: string): void {
    tokens.delete(jobId);
  }

  function abortActive(jobId: string): void {
    const entry = activeByJob.get(jobId);
    if (entry && !entry.controller.signal.aborted) {
      entry.controller.abort();
    }
  }

  function logUnexpected(message: string, error: unknown): void {
    const detail = error instanceof Error ? (error.stack ?? error.message) : String(error);
    try {
      logger.error(redactSecrets(`${message} ${detail}`));
    } catch {
      // Logging failures must never break scheduling.
    }
  }

  function schedulePoll(jobId: string): void {
    if (stopping) {
      return;
    }
    clearPollTimer(jobId);
    const job = db.get<Pick<JobDbRow, 'id' | 'generation_id' | 'state' | 'next_poll_at'>>(
      'SELECT id, generation_id, state, next_poll_at FROM jobs WHERE id = ?',
      jobId,
    );
    if (!job || job.state !== 'polling') {
      return;
    }
    const generation = db.get<{ status: string }>(
      'SELECT status FROM generations WHERE id = ?',
      job.generation_id,
    );
    if (!generation || generation.status !== 'running') {
      return;
    }
    let delayMs = 0;
    if (job.next_poll_at) {
      const due = Date.parse(job.next_poll_at);
      if (Number.isFinite(due)) {
        delayMs = Math.max(0, due - now());
      }
    }
    const timer = setTimeout(() => {
      if (pollTimers.get(jobId) === timer) {
        pollTimers.delete(jobId);
      }
      void onPollTimer(jobId);
    }, delayMs);
    timer.unref?.();
    pollTimers.set(jobId, timer);
  }

  async function onPollTimer(jobId: string): Promise<void> {
    if (stopping) {
      return;
    }
    if (activeByJob.has(jobId)) {
      return;
    }
    const job = db.get<JobDbRow>('SELECT * FROM jobs WHERE id = ?', jobId);
    if (!job || job.state !== 'polling') {
      return;
    }
    const record = getGenerationRecord(db, job.generation_id);
    if (
      !record ||
      record.job.id !== jobId ||
      record.job.state !== 'polling' ||
      record.generation.status !== 'running'
    ) {
      return;
    }
    launchInvocation('poll', jobId, job.generation_id, (controller, token) =>
      runPollInvocation(runnerCtx, {
        jobId,
        generationId: job.generation_id,
        token,
        signal: controller.signal,
      }),
    );
  }

  interface LaunchHandle {
    controller: AbortController;
    token: number;
    promise: Promise<void>;
  }

  function launchInvocation(
    kind: 'submit' | 'poll',
    jobId: string,
    generationId: string,
    run: (controller: AbortController, token: number) => Promise<void>,
  ): LaunchHandle {
    const token = ++tokenCounter;
    tokens.set(jobId, token);
    const controller = new AbortController();
    let resolveDone!: () => void;
    const done = new Promise<void>((resolve) => {
      resolveDone = resolve;
    });
    const entry: ActiveInvocation = {
      jobId,
      generationId,
      kind,
      token,
      controller,
      promise: done,
    };
    activeByJob.set(jobId, entry);

    void (async () => {
      try {
        await run(controller, token);
      } catch (error) {
        logUnexpected(`[open-field] Job ${jobId} invocation failed unexpectedly:`, error);
      } finally {
        if (activeByJob.get(jobId) === entry) {
          activeByJob.delete(jobId);
        }
        if (tokens.get(jobId) === token) {
          tokens.delete(jobId);
        }
        resolveDone();
        if (!stopping) {
          kick();
        }
      }
    })();

    return { controller, token, promise: done };
  }

  function finalizeInterruptedJob(jobId: string, generationId: string): void {
    if (stopping) {
      // Allowed: this helper is called from stop().
    }
    const at = isoAt(now());
    const error = {
      code: 'interrupted' as const,
      message: INTERRUPTED_MESSAGE,
      retryable: true,
    };
    let applied = false;
    db.transaction(() => {
      const job = db.get<{ state: string }>(
        'SELECT state FROM jobs WHERE id = ? AND generation_id = ?',
        jobId,
        generationId,
      );
      if (!job || job.state !== 'submitting') {
        return;
      }
      const changed = db.run(
        `UPDATE generations SET
           status = 'failed',
           error_json = ?,
           cost_actual_usd = NULL,
           finished_at = ?
         WHERE id = ? AND status = 'running'`,
        JSON.stringify(error),
        at,
        generationId,
      );
      if (changed.changes !== 1) {
        return;
      }
      db.run(
        `UPDATE jobs SET
           state = 'failed',
           next_poll_at = NULL,
           provider_job_json = NULL,
           last_error = ?,
           updated_at = ?
         WHERE id = ? AND state = 'submitting'`,
        INTERRUPTED_MESSAGE,
        at,
        jobId,
      );
      applied = true;
    });
    if (applied) {
      events.publish({ type: 'generation.updated', generationId });
    }
  }

  /**
   * Fail submissions that were in flight when the previous process stopped,
   * and any running generation without a valid resumable provider job.
   */
  function reconcileStartup(): void {
    const rows = db.all<{ id: string; status: string }>(
      "SELECT id, status FROM generations WHERE status IN ('queued', 'running')",
    );
    for (const row of rows) {
      const job = db.get<JobDbRow>(
        'SELECT * FROM jobs WHERE generation_id = ?',
        row.id,
      );
      if (!job) {
        if (row.status === 'running') {
          const at = isoAt(now());
          const error = {
            code: 'interrupted',
            message: INTERRUPTED_MESSAGE,
            retryable: true,
          };
          const changed = db.run(
            `UPDATE generations SET
               status = 'failed',
               error_json = ?,
               cost_actual_usd = NULL,
               finished_at = ?
             WHERE id = ? AND status = 'running'`,
            JSON.stringify(error),
            at,
            row.id,
          );
          if (changed.changes === 1) {
            events.publish({ type: 'generation.updated', generationId: row.id });
          }
        }
        continue;
      }

      if (job.state === 'submitting') {
        finalizeInterruptedJob(job.id, row.id);
        continue;
      }
      if (job.state === 'polling') {
        if (
          row.status === 'running' &&
          isValidProviderJobJson(job.provider_job_json)
        ) {
          continue;
        }
        if (row.status === 'running') {
          finalizeInterruptedJob(job.id, row.id);
        }
        continue;
      }
      if (job.state === 'queued') {
        if (row.status === 'running') {
          finalizeInterruptedJob(job.id, row.id);
        }
        continue;
      }
      // Terminal/failed/cancelled jobs never cause their generation to be
      // modified automatically; only still-running rows were considered.
    }
  }

  function start(): void {
    if (started || stopping) {
      return;
    }
    started = true;
    reconcileStartup();
    const pollingJobs = db.all<{ id: string }>(
      "SELECT id FROM jobs WHERE state = 'polling'",
    );
    for (const job of pollingJobs) {
      schedulePoll(job.id);
    }
    kick();
  }

  function drainQueue(): void {
    if (stopping) {
      return;
    }
    while (!stopping) {
      const candidates = db.all<JobDbRow>(
        "SELECT * FROM jobs WHERE state = 'queued' ORDER BY created_at ASC, id ASC",
      );
      let claimed: ClaimedJob | null = null;
      for (const candidate of candidates) {
        if (activeByJob.has(candidate.id)) {
          continue;
        }
        const connection = getConnectionSecret(db, candidate.connection_id);
        if (!connection) {
          const at = isoAt(now());
          let applied = false;
          db.transaction(() => {
            const job = db.get<{ state: string; generation_id: string }>(
              'SELECT state, generation_id FROM jobs WHERE id = ?',
              candidate.id,
            );
            if (!job || job.state !== 'queued') {
              return;
            }
            const error = {
              code: 'internal_error',
              message: 'The selected connection was not found.',
              retryable: false,
            };
            const changed = db.run(
              `UPDATE generations SET
                 status = 'failed',
                 error_json = ?,
                 cost_actual_usd = NULL,
                 finished_at = ?
               WHERE id = ? AND status = 'queued'`,
              JSON.stringify(error),
              at,
              job.generation_id,
            );
            if (changed.changes !== 1) {
              return;
            }
            db.run(
              `UPDATE jobs SET
                 state = 'failed',
                 next_poll_at = NULL,
                 provider_job_json = NULL,
                 last_error = ?,
                 updated_at = ?
               WHERE id = ? AND state = 'queued'`,
              error.message,
              at,
              candidate.id,
            );
            applied = true;
          });
          if (applied) {
            events.publish({ type: 'generation.updated', generationId: candidate.generation_id });
          }
          claimed = { jobId: '__requeue__', generationId: candidate.generation_id };
          break;
        }

        const concurrency = Math.max(1, Number(connection.concurrency) || 1);
        const claimedRow = db.transaction((): ClaimedJob | null => {
          const job = db.get<JobDbRow>('SELECT * FROM jobs WHERE id = ?', candidate.id);
          if (!job || job.state !== 'queued') {
            return null;
          }
          const active = db.get<{ count: number }>(
            `SELECT COUNT(*) AS count FROM jobs
             WHERE connection_id = ? AND state IN ('submitting', 'polling')`,
            candidate.connection_id,
          );
          if (Number(active?.count ?? 0) >= concurrency) {
            return null;
          }
          const generation = db.get<{ status: string }>(
            'SELECT status FROM generations WHERE id = ?',
            job.generation_id,
          );
          if (!generation || generation.status !== 'queued') {
            return null;
          }
          const at = isoAt(now());
          const jobUpdate = db.run(
            `UPDATE jobs SET
               state = 'submitting',
               attempts = 0,
               next_poll_at = NULL,
               provider_job_json = NULL,
               cancel_requested = 0,
               last_error = NULL,
               updated_at = ?
             WHERE id = ? AND state = 'queued'`,
            at,
            job.id,
          );
          if (jobUpdate.changes !== 1) {
            throw new Error('Queued job changed while being claimed.');
          }
          const generationUpdate = db.run(
            `UPDATE generations SET
               status = 'running',
               error_json = NULL,
               cost_actual_usd = NULL,
               output_asset_ids_json = '[]',
               started_at = ?,
               finished_at = NULL
             WHERE id = ? AND status = 'queued'`,
            at,
            job.generation_id,
          );
          if (generationUpdate.changes !== 1) {
            throw new Error('Queued generation changed while being claimed.');
          }
          return { jobId: job.id, generationId: job.generation_id };
        });
        if (claimedRow) {
          claimed = claimedRow;
          events.publish({ type: 'generation.updated', generationId: claimedRow.generationId });
          launchInvocation('submit', claimedRow.jobId, claimedRow.generationId, (controller, token) =>
            runSubmitInvocation(runnerCtx, {
              jobId: claimedRow.jobId,
              generationId: claimedRow.generationId,
              token,
              signal: controller.signal,
            }),
          );
          break;
        }
      }
      if (!claimed || claimed.jobId === '__requeue__') {
        if (claimed && claimed.jobId === '__requeue__') {
          continue;
        }
        break;
      }
    }
  }

  function kick(): void {
    if (stopping || kickScheduled) {
      return;
    }
    kickScheduled = true;
    queueMicrotask(() => {
      kickScheduled = false;
      if (!stopping) {
        drainQueue();
      }
    });
  }

  function cancel(generationId: string): GenerationView {
    const record = getGenerationRecord(db, generationId);
    if (!record) {
      throw new ApiError(404, 'not_found', 'Generation not found.');
    }
    const { generation, job } = record;
    const at = isoAt(now());

    if (job.state === 'queued' && generation.status === 'queued') {
      db.transaction(() => {
        const changed = db.run(
          `UPDATE generations SET status = 'cancelled', finished_at = ?
           WHERE id = ? AND status = 'queued'`,
          at,
          generationId,
        );
        if (changed.changes !== 1) {
          throw new ApiError(409, 'conflict', 'This generation changed and cannot be cancelled.');
        }
        db.run(
          `UPDATE jobs SET state = 'cancelled', next_poll_at = NULL, updated_at = ?
           WHERE generation_id = ? AND state = 'queued'`,
          at,
          generationId,
        );
      });
      clearPollTimer(job.id);
      invalidateToken(job.id);
      events.publish({ type: 'generation.updated', generationId });
      kick();
      return getGenerationView(db, generationId)!;
    }

    if (job.state === 'submitting' && generation.status === 'running') {
      const warnings = [...generation.warnings, SUBMIT_CANCELLED_WARNING];
      db.transaction(() => {
        const genChanged = db.run(
          `UPDATE generations SET
             status = 'cancelled',
             warnings_json = ?,
             finished_at = ?
           WHERE id = ? AND status = 'running'`,
          JSON.stringify(warnings),
          at,
          generationId,
        );
        if (genChanged.changes !== 1) {
          throw new ApiError(409, 'conflict', 'This generation changed and cannot be cancelled.');
        }
        const jobChanged = db.run(
          `UPDATE jobs SET
             state = 'cancelled',
             cancel_requested = 1,
             next_poll_at = NULL,
             updated_at = ?
           WHERE generation_id = ? AND state = 'submitting'`,
          at,
          generationId,
        );
        if (jobChanged.changes !== 1) {
          throw new ApiError(409, 'conflict', 'This generation changed and cannot be cancelled.');
        }
      });
      clearPollTimer(job.id);
      invalidateToken(job.id);
      abortActive(job.id);
      events.publish({ type: 'generation.updated', generationId });
      kick();
      return getGenerationView(db, generationId)!;
    }

    if (job.state === 'polling' && generation.status === 'running') {
      const warnings = [...generation.warnings, POLL_CANCELLED_WARNING];
      db.transaction(() => {
        const genChanged = db.run(
          `UPDATE generations SET
             status = 'cancelled',
             warnings_json = ?,
             finished_at = ?
           WHERE id = ? AND status = 'running'`,
          JSON.stringify(warnings),
          at,
          generationId,
        );
        if (genChanged.changes !== 1) {
          throw new ApiError(409, 'conflict', 'This generation changed and cannot be cancelled.');
        }
        const jobChanged = db.run(
          `UPDATE jobs SET
             state = 'cancelled',
             cancel_requested = 1,
             next_poll_at = NULL,
             updated_at = ?
           WHERE generation_id = ? AND state = 'polling'`,
          at,
          generationId,
        );
        if (jobChanged.changes !== 1) {
          throw new ApiError(409, 'conflict', 'This generation changed and cannot be cancelled.');
        }
      });
      clearPollTimer(job.id);
      invalidateToken(job.id);
      abortActive(job.id);
      events.publish({ type: 'generation.updated', generationId });
      kick();
      return getGenerationView(db, generationId)!;
    }

    throw new ApiError(409, 'conflict', 'This generation has already finished and cannot be cancelled.');
  }

  function retry(generationId: string): GenerationView {
    const record = getGenerationRecord(db, generationId);
    if (!record) {
      throw new ApiError(404, 'not_found', 'Generation not found.');
    }
    const view = resetForRetry(db, generationId, isoAt(now()));
    clearPollTimer(record.job.id);
    invalidateToken(record.job.id);
    events.publish({ type: 'generation.updated', generationId });
    kick();
    return view;
  }

  function stop(): Promise<void> {
    if (stopPromise) {
      return stopPromise;
    }
    stopping = true;
    kickScheduled = false;
    for (const timer of pollTimers.values()) {
      clearTimeout(timer);
    }
    pollTimers.clear();

    const active = [...activeByJob.values()];
    for (const entry of active) {
      if (entry.kind === 'poll') {
        invalidateToken(entry.jobId);
      }
      if (!entry.controller.signal.aborted) {
        entry.controller.abort();
      }
    }

    const snapshot = active.map((entry) => entry.promise);
    stopPromise = (async () => {
      if (snapshot.length > 0) {
        await new Promise<void>((resolve) => {
          let done = false;
          const finish = (): void => {
            if (done) {
              return;
            }
            done = true;
            clearTimeout(timer);
            resolve();
          };
          const timer = setTimeout(finish, Math.max(0, shutdownGraceMs));
          void Promise.allSettled(snapshot).then(finish);
        });
      }

      for (const entry of [...activeByJob.values()]) {
        if (entry.kind !== 'submit') {
          continue;
        }
        finalizeInterruptedJob(entry.jobId, entry.generationId);
        invalidateToken(entry.jobId);
      }
    })();
    return stopPromise;
  }

  const runnerCtx: RunnerContext = {
    db,
    events,
    registry,
    logger,
    dataDir,
    maxMediaBytes,
    now,
    pollErrorBaseMs,
    pollMaxMs,
    maxPollFailures,
    pollBaseFor,
    isTokenCurrent,
    isStopping: () => stopping,
    schedulePoll,
  };

  return {
    start,
    kick,
    cancel,
    retry,
    stop,
    getQueuePosition(generationId: string): number | null {
      return readQueuePosition(db, generationId);
    },
  };
}
