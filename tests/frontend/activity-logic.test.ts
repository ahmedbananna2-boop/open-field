import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  canCancel,
  canRetry,
  errorHint,
  resultCountLabel,
  statusLabel,
} from '../../src/features/activity/activity-logic.ts';
import type { GenerationView } from '../../shared/types.ts';

function view(overrides: Partial<GenerationView> = {}): GenerationView {
  return {
    id: 'gen_1',
    kind: 'image',
    status: 'completed',
    targetMode: 'auto',
    connectionId: 'c1',
    modelId: 'm1',
    intent: {} as never,
    compiled: {} as never,
    prompt: 'a prompt',
    negativePrompt: null,
    params: {},
    costEstimateUsd: null,
    costActualUsd: null,
    outputAssetIds: [],
    error: null,
    warnings: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    startedAt: null,
    finishedAt: null,
    job: {
      id: 'job_1',
      generationId: 'gen_1',
      connectionId: 'c1',
      state: 'completed',
      attempts: 1,
      nextPollAt: null,
      providerJob: null,
      cancelRequested: false,
      lastError: null,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    },
    assets: [],
    queuePosition: null,
    ...overrides,
  } as GenerationView;
}

test('statusLabel for each status', () => {
  assert.equal(statusLabel(view({ status: 'queued' })), 'Queued · #1');
  assert.equal(statusLabel(view({ status: 'running' })), 'Running');
  assert.equal(
    statusLabel(view({ status: 'running', job: { ...view().job, state: 'polling' } })),
    'Rendering at provider',
  );
  assert.equal(statusLabel(view({ status: 'completed' })), 'Completed');
  assert.equal(statusLabel(view({ status: 'failed' })), 'Failed');
  assert.equal(statusLabel(view({ status: 'cancelled' })), 'Cancelled');
});

test('statusLabel uses queuePosition when available', () => {
  const item = view({ status: 'queued', queuePosition: 3 });
  assert.equal(statusLabel(item), 'Queued · #3');
});

test('canCancel and canRetry', () => {
  assert.equal(canCancel(view({ status: 'queued' })), true);
  assert.equal(canCancel(view({ status: 'running' })), true);
  assert.equal(canCancel(view({ status: 'completed' })), false);
  assert.equal(canRetry(view({ status: 'failed' })), true);
  assert.equal(canRetry(view({ status: 'cancelled' })), true);
  assert.equal(canRetry(view({ status: 'completed' })), false);
});

test('errorHint maps every error code', () => {
  assert.ok(errorHint({ code: 'provider_auth' } as never).length > 0);
  assert.ok(errorHint({ code: 'rate_limited' } as never).length > 0);
  assert.ok(errorHint({ code: 'payment_required' } as never).length > 0);
  assert.ok(errorHint({ code: 'ambiguous_submission' } as never).length > 0);
  assert.ok(errorHint({ code: 'interrupted' } as never).length > 0);
  assert.ok(errorHint({ code: 'poll_failed' } as never).length > 0);
  assert.ok(errorHint({ code: 'missing_capability' } as never).length > 0);
  assert.ok(errorHint({ code: 'unsupported_value' } as never).length > 0);
  assert.ok(errorHint({ code: 'connection_failed' } as never).length > 0);
  assert.ok(errorHint({ code: 'provider_timeout' } as never).length > 0);
  assert.ok(errorHint({ code: 'invalid_provider_response' } as never).length > 0);
  assert.equal(errorHint(null), '');
});

test('resultCountLabel', () => {
  assert.equal(resultCountLabel(0), '0 results');
  assert.equal(resultCountLabel(1), '1 result');
  assert.equal(resultCountLabel(5), '5 results');
});
