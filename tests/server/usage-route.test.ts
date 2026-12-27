import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import type { CompileReport, GenerationIntent, GenerationStatus, JobState } from '../../shared/types.ts';
import type { Db } from '../../server/db.ts';
import { createGeneration } from '../../server/stores/generations.ts';
import { bootTestApp, type BootedApp } from '../helpers/boot.ts';

const NOW = '2026-01-01T00:00:00.000Z';

interface SeedSpec {
  adapter: 'openai' | 'demo' | 'lm-studio';
  basis: 'local' | 'estimate' | 'unknown';
  usd: number | null;
  actual: number | null;
  status: GenerationStatus;
  jobState: JobState;
}

function seedGeneration(db: Db, spec: SeedSpec): string {
  const normalized = {
    kind: 'image',
    prompt: 'a prompt',
    target: { mode: 'auto' },
  } as unknown as GenerationIntent;
  const report = {
    kind: 'image',
    target: {
      mode: 'auto',
      connectionId: 'c1',
      connectionName: 'Connection',
      adapter: spec.adapter,
      modelId: 'm1',
      displayName: 'Model',
    },
    prompt: 'a prompt',
    finalPrompt: 'a prompt',
    nativeParams: {},
    promptGuided: [],
    inputs: [],
    estimate: { basis: spec.basis, usd: spec.usd },
    warnings: [],
    request: { method: 'POST', url: '/api/generations', body: {} },
    compiledAt: NOW,
  } as unknown as CompileReport;
  const createdId = createGeneration(db, normalized, report, NOW);
  db.run(
    `UPDATE generations SET status = ?, cost_estimate_usd = ?, cost_actual_usd = ? WHERE id = ?`,
    spec.status,
    spec.usd,
    spec.actual,
    createdId,
  );
  db.run(`UPDATE jobs SET state = ? WHERE generation_id = ?`, spec.jobState, createdId);
  return createdId;
}

let app: BootedApp | null = null;
let queuedId = '';
let runningId = '';

beforeEach(async () => {
  app = await bootTestApp({
    seed(db) {
      // Demo with costActualUsd: 0 -> demoCount only.
      seedGeneration(db, {
        adapter: 'demo',
        basis: 'unknown',
        usd: null,
        actual: 0,
        status: 'completed',
        jobState: 'completed',
      });
      // Local with costActualUsd: 0 -> localCount only.
      seedGeneration(db, {
        adapter: 'lm-studio',
        basis: 'local',
        usd: null,
        actual: 0,
        status: 'failed',
        jobState: 'failed',
      });
      // Completed with actual cost -> actualUsd/actualCount.
      seedGeneration(db, {
        adapter: 'openai',
        basis: 'unknown',
        usd: null,
        actual: 1.5,
        status: 'completed',
        jobState: 'completed',
      });
      // Failed with actual cost (provider charged) -> actualUsd/actualCount.
      seedGeneration(db, {
        adapter: 'openai',
        basis: 'estimate',
        usd: 0.4,
        actual: 0.1,
        status: 'failed',
        jobState: 'failed',
      });
      // Completed with estimate basis and no actual -> estimatedUsd/estimatedCount.
      seedGeneration(db, {
        adapter: 'openai',
        basis: 'estimate',
        usd: 0.25,
        actual: null,
        status: 'completed',
        jobState: 'completed',
      });
      // Completed with unknown estimate -> unpricedCount.
      seedGeneration(db, {
        adapter: 'openai',
        basis: 'unknown',
        usd: null,
        actual: null,
        status: 'completed',
        jobState: 'completed',
      });
      // Failed without actual -> ignored.
      seedGeneration(db, {
        adapter: 'openai',
        basis: 'estimate',
        usd: 9,
        actual: null,
        status: 'failed',
        jobState: 'failed',
      });
      // Active rows (keep job state polling/running with future next_poll_at so the queue doesn't hit missing c1).
      queuedId = seedGeneration(db, {
        adapter: 'openai',
        basis: 'unknown',
        usd: null,
        actual: null,
        status: 'queued',
        jobState: 'cancelled',
      });
      runningId = seedGeneration(db, {
        adapter: 'openai',
        basis: 'unknown',
        usd: null,
        actual: null,
        status: 'running',
        jobState: 'polling',
      });
      db.run(
        `UPDATE jobs SET next_poll_at = ? WHERE generation_id = ?`,
        new Date(Date.now() + 600_000).toISOString(),
        runningId,
      );
    },
  });
});

afterEach(async () => {
  await app?.close();
  app = null;
});

test('GET /api/generations/usage returns the computed summary and is not captured by /:id', async () => {
  const result = await app!.request('GET', '/api/generations/usage');
  assert.equal(result.status, 200);
  assert.deepEqual(result.json, {
    summary: {
      actualUsd: 1.6,
      estimatedUsd: 0.25,
      actualCount: 2,
      estimatedCount: 1,
      unpricedCount: 1,
      localCount: 1,
      demoCount: 1,
    },
  });
});

test('active=1 returns queued/running only', async () => {
  const result = await app!.request('GET', '/api/generations?active=1');
  assert.equal(result.status, 200);
  const ids = result.json.generations.map((g: { id: string }) => g.id).sort();
  assert.deepEqual(ids, [queuedId, runningId].sort());
});

test('active and status together is a 400', async () => {
  const result = await app!.request('GET', '/api/generations?active=1&status=completed');
  assert.equal(result.status, 400);
});
