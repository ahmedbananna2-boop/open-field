import assert from 'node:assert/strict';
import { test } from 'node:test';
import { summarizeUsage } from '../../shared/usage.ts';

interface FakeGeneration {
  status: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';
  compiled: {
    target: { adapter: string };
    estimate: { basis: 'local' | 'estimate' | 'unknown' | 'demo' | null; usd: number | null };
  };
  costActualUsd: number | null;
  costEstimateUsd: number | null;
}

function generation(overrides: Partial<FakeGeneration> = {}): FakeGeneration {
  return {
    status: 'completed',
    compiled: { target: { adapter: 'openai' }, estimate: { basis: 'unknown', usd: null } },
    costActualUsd: null,
    costEstimateUsd: null,
    ...overrides,
  };
}

test('empty input summarizes to zeroed usage', () => {
  assert.deepEqual(summarizeUsage([]), {
    actualUsd: 0,
    estimatedUsd: 0,
    actualCount: 0,
    estimatedCount: 0,
    unpricedCount: 0,
    localCount: 0,
    demoCount: 0,
  });
});

test('demo and local generations count only in their buckets regardless of costs', () => {
  const summary = summarizeUsage([
    generation({ status: 'completed', compiled: { target: { adapter: 'demo' }, estimate: { basis: 'unknown', usd: null } }, costActualUsd: 0 }),
    generation({ status: 'failed', compiled: { target: { adapter: 'lm-studio' }, estimate: { basis: 'local', usd: null } }, costActualUsd: 0 }),
  ]);
  assert.equal(summary.demoCount, 1);
  assert.equal(summary.localCount, 1);
  assert.equal(summary.actualCount, 0);
  assert.equal(summary.actualUsd, 0);
});

test('numeric costActualUsd counts in actual for any status', () => {
  const summary = summarizeUsage([
    generation({ status: 'completed', costActualUsd: 1.5 }),
    generation({ status: 'failed', costActualUsd: 0.25 }),
    generation({ status: 'cancelled', costActualUsd: null }),
    generation({ status: 'queued', costActualUsd: null }),
  ]);
  assert.equal(summary.actualCount, 2);
  assert.equal(summary.actualUsd, 1.75);
});

test('completed with basis estimate and numeric estimate counts in estimated', () => {
  const summary = summarizeUsage([
    generation({ status: 'completed', costEstimateUsd: 0.25, compiled: { target: { adapter: 'openai' }, estimate: { basis: 'estimate', usd: 0.25 } } }),
  ]);
  assert.equal(summary.estimatedCount, 1);
  assert.equal(summary.estimatedUsd, 0.25);
});

test('completed with unknown estimate counts as unpriced', () => {
  const summary = summarizeUsage([
    generation({ status: 'completed' }),
  ]);
  assert.equal(summary.unpricedCount, 1);
});

test('active or failed/cancelled without actual are ignored entirely', () => {
  const summary = summarizeUsage([
    generation({ status: 'queued', costActualUsd: null, costEstimateUsd: null }),
    generation({ status: 'running', costActualUsd: null, costEstimateUsd: null }),
    generation({ status: 'failed', costActualUsd: null, costEstimateUsd: 9 }),
    generation({ status: 'cancelled', costActualUsd: null, costEstimateUsd: 9 }),
  ]);
  assert.equal(summary.unpricedCount, 0);
  assert.equal(summary.estimatedCount, 0);
  assert.equal(summary.estimatedUsd, 0);
});

test('totals are rounded to 6 decimals', () => {
  const summary = summarizeUsage([
    generation({ status: 'completed', costActualUsd: 0.1234567891 }),
  ]);
  assert.equal(summary.actualUsd, 0.123457);
});
