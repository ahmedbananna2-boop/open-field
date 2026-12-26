import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { test } from 'node:test';
import type { CompileReport, GenerationView, ModelDescriptor } from '../../shared/types.ts';
import { createApp } from '../../server/app.ts';
import { createConnection } from '../../server/stores/connections.ts';
import { replaceDiscoveredModels } from '../../server/stores/models.ts';
import {
  FAKE_PROVIDER_JOB,
  FAKE_WARNING,
  apiError,
  createFakeAdapter,
  pngOutput,
  tinyPngBytes,
  type FakeAdapterHarness,
} from '../helpers/fake-adapter.ts';
import { bootTestApp, type BootedApp, type BootOptions } from '../helpers/boot.ts';
import { deferred, delay, waitFor } from '../helpers/wait.ts';

const NOW = '2026-06-01T12:00:00.000Z';
const API_KEY = 'sk-fake-secret-123456';
const AMBIGUOUS_MESSAGE =
  'Provider outcome unknown — check your provider dashboard before retrying.';
const INTERRUPTED_MESSAGE =
  'Open Field stopped before the provider call finished. The provider may still have received the request — check your provider dashboard before retrying.';

function descriptor(connectionId: string): ModelDescriptor {
  return {
    connectionId,
    modelId: 'fake-model',
    displayName: 'Fake Model',
    source: 'discovered',
    updatedAt: NOW,
    image: {
      generate: true,
      edit: { references: { min: 1, max: 4 } },
      maxN: 4,
      aspectRatios: ['16:9', '1:1'],
      resolutions: ['1K'],
      seed: true,
      negativePrompt: false,
    },
    video: {
      textToVideo: true,
      imageToVideo: true,
      referenceToVideo: true,
      frameInputs: ['first_frame', 'last_frame'],
      maxReferenceImages: 2,
      tasks: ['generate'],
      durationsSec: [4, 8],
      aspectRatios: ['16:9'],
      resolutions: ['1K'],
      generateAudio: true,
      seed: true,
    },
    pricing: {
      image: { perImageUsd: 0.05 },
      video: { perSecond: [{ usdPerSecond: 0.1 }] },
    },
  };
}

interface FakeBoot {
  ctx: BootedApp;
  harness: FakeAdapterHarness;
  connectionId: string;
}

async function bootFake(
  options: {
    maxMediaBytes?: number;
    jobs?: BootOptions['jobs'];
    concurrency?: number;
    apiKey?: string;
  } = {},
): Promise<FakeBoot> {
  const harness = createFakeAdapter();
  let connectionId = '';
  const ctx = await bootTestApp({
    registry: { openai: harness.adapter },
    maxMediaBytes: options.maxMediaBytes,
    jobs: options.jobs,
    seed(db) {
      const connection = createConnection(db, {
        name: 'Fake Studio',
        adapter: 'openai',
        baseUrl: 'http://localhost:1234/v1',
        apiKey: options.apiKey ?? API_KEY,
        concurrency: options.concurrency ?? 1,
      });
      connectionId = connection.id;
      replaceDiscoveredModels(db, connection.id, [descriptor(connection.id)], NOW);
    },
  });
  return { ctx, harness, connectionId };
}

function imageIntent(
  connectionId: string,
  prompt: string,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    kind: 'image',
    prompt,
    output: {},
    target: { mode: 'pinned', connectionId, modelId: 'fake-model' },
    ...extra,
  };
}

async function submitImage(
  ctx: BootedApp,
  connectionId: string,
  prompt: string,
  extra: Record<string, unknown> = {},
): Promise<{ id: string; generation: GenerationView }> {
  const res = await ctx.request('POST', '/api/generations', {
    intent: imageIntent(connectionId, prompt, extra),
  });
  assert.equal(res.status, 201, res.text);
  return { id: res.json.generation.id, generation: res.json.generation };
}

async function fetchGeneration(ctx: BootedApp, id: string): Promise<GenerationView> {
  const res = await ctx.request('GET', `/api/generations/${id}`);
  assert.equal(res.status, 200, res.text);
  return res.json.generation;
}

async function waitGeneration(
  ctx: BootedApp,
  id: string,
  predicate: (generation: GenerationView) => boolean,
  label = 'generation state',
): Promise<GenerationView> {
  return waitFor(
    async () => {
      const generation = await fetchGeneration(ctx, id);
      return predicate(generation) ? generation : null;
    },
    { label, timeoutMs: 4000 },
  );
}

function countAssets(ctx: BootedApp): number {
  const row = ctx.db.get<{ count: number }>('SELECT COUNT(*) AS count FROM assets');
  return Number(row?.count ?? 0);
}

function mediaFiles(ctx: BootedApp): string[] {
  try {
    return readdirSync(path.join(ctx.config.dataDir, 'media'));
  } catch {
    return [];
  }
}

test('sync success ingests a PNG, records actual cost and warnings, and broadcasts events', async () => {
  const { ctx, harness, connectionId } = await bootFake();
  try {
    const submitted = await submitImage(ctx, connectionId, '  A quiet field  ');
    assert.equal(submitted.generation.status, 'queued');
    const id = submitted.id;

    const generation = await waitGeneration(ctx, id, (view) => view.status === 'completed');
    assert.equal(generation.kind, 'image');
    assert.equal(generation.targetMode, 'pinned');
    assert.equal(generation.connectionId, connectionId);
    assert.equal(generation.modelId, 'fake-model');
    assert.equal(generation.prompt, 'A quiet field');
    assert.equal(generation.intent.prompt, 'A quiet field');
    assert.equal(generation.compiled.finalPrompt, 'A quiet field');
    assert.equal(generation.compiled.target.mode, 'pinned');
    assert.deepEqual(generation.params, { n: 1 });
    assert.equal(generation.costEstimateUsd, 0);
    assert.equal(generation.costActualUsd, 0.12);
    assert.equal(generation.error, null);
    assert.deepEqual(generation.warnings, [FAKE_WARNING]);
    assert.equal(generation.outputAssetIds.length, 1);
    assert.ok(generation.startedAt);
    assert.ok(generation.finishedAt);
    assert.equal(generation.job.state, 'completed');
    assert.equal(generation.job.attempts, 0);
    assert.equal(generation.job.providerJob, null);
    assert.equal(generation.queuePosition, null);

    assert.equal(generation.assets.length, 1);
    const asset = generation.assets[0]!;
    assert.equal(asset.kind, 'image');
    assert.equal(asset.mime, 'image/png');
    assert.equal(asset.source, 'generated');
    assert.equal(asset.generationId, id);
    assert.equal('path' in asset, false);

    assert.equal(harness.executeCalls.length, 1);
    const call = harness.executeCalls[0]!;
    assert.equal(call.report.finalPrompt, 'A quiet field');
    assert.equal(call.signal.aborted, false);
    assert.deepEqual(call.inputs, []);

    const file = await fetch(`${ctx.baseUrl}/api/assets/${asset.id}/file`);
    assert.equal(file.status, 200);
    assert.equal(file.headers.get('content-type'), 'image/png');
    assert.deepEqual(new Uint8Array(await file.arrayBuffer()), tinyPngBytes());

    const listed = await ctx.request('GET', '/api/assets?source=generated');
    assert.equal(listed.status, 200, listed.text);
    assert.equal(listed.json.total, 1);
    assert.equal(listed.json.assets[0].id, asset.id);
    assert.equal(listed.json.assets[0].generation.id, id);
    assert.equal(listed.json.assets[0].generation.prompt, 'A quiet field');
    assert.equal(listed.json.assets[0].generation.compiledPrompt, 'A quiet field');

    assert.equal(countAssets(ctx), 1);
    assert.ok(
      ctx.serverEvents.some(
        (event) => event.type === 'generation.updated' && event.generationId === id,
      ),
    );
    assert.ok(
      ctx.serverEvents.some((event) => event.type === 'asset.created' && event.assetId === asset.id),
    );

    const raw = await ctx.request('GET', `/api/generations/${id}`);
    assert.equal(raw.text.includes(API_KEY), false);
    assert.equal(raw.text.includes('apiKey'), false);
  } finally {
    await ctx.close();
  }
});

test('concurrency 1 holds the second job queued with position 1 then runs it exactly once', async () => {
  const { ctx, harness, connectionId } = await bootFake({ concurrency: 1 });
  try {
    const deferreds: Array<ReturnType<typeof deferred<Awaited<ReturnType<typeof pngResult>>>>> = [];
    function pngResult() {
      return Promise.resolve({ outputs: [pngOutput()], costActualUsd: 0.12 });
    }
    harness.setExecuteHandler(async (call) => {
      const pending = deferred<{ outputs: ReturnType<typeof pngOutput>[]; costActualUsd: number }>();
      deferreds.push(pending);
      assert.ok(call.signal);
      return pending.promise;
    });

    const first = await submitImage(ctx, connectionId, 'first job');
    await waitFor(() => harness.executeCalls.length === 1, { label: 'first execute call' });
    const firstRunning = await fetchGeneration(ctx, first.id);
    assert.equal(firstRunning.status, 'running');
    assert.equal(firstRunning.job.state, 'submitting');
    assert.equal(firstRunning.queuePosition, null);

    const second = await submitImage(ctx, connectionId, 'second job');
    await delay(30);
    assert.equal(harness.executeCalls.length, 1);
    const secondQueued = await fetchGeneration(ctx, second.id);
    assert.equal(secondQueued.status, 'queued');
    assert.equal(secondQueued.job.state, 'queued');
    assert.equal(secondQueued.queuePosition, 1);

    deferreds[0]!.resolve({ outputs: [pngOutput()], costActualUsd: 0.12 });
    await waitFor(() => harness.executeCalls.length === 2, { label: 'second execute call' });
    const firstDone = await waitGeneration(ctx, first.id, (view) => view.status === 'completed');
    assert.equal(firstDone.outputAssetIds.length, 1);
    const secondRunning = await fetchGeneration(ctx, second.id);
    assert.equal(secondRunning.status, 'running');
    assert.equal(secondRunning.job.state, 'submitting');

    deferreds[1]!.resolve({ outputs: [pngOutput()], costActualUsd: 0.12 });
    const secondDone = await waitGeneration(ctx, second.id, (view) => view.status === 'completed');
    assert.equal(secondDone.outputAssetIds.length, 1);
    assert.equal(harness.executeCalls.length, 2);
    assert.equal(harness.executeCalls[0]!.report.prompt, 'first job');
    assert.equal(harness.executeCalls[1]!.report.prompt, 'second job');
    assert.equal(countAssets(ctx), 2);
  } finally {
    await ctx.close();
  }
});

test('concurrency 2 runs two jobs concurrently', async () => {
  const { ctx, harness, connectionId } = await bootFake({ concurrency: 2 });
  try {
    const pending = new Map<string, ReturnType<typeof deferred<{ outputs: ReturnType<typeof pngOutput>[]; costActualUsd: number }>>>();
    harness.setExecuteHandler((call) => {
      const holder = deferred<{ outputs: ReturnType<typeof pngOutput>[]; costActualUsd: number }>();
      pending.set(call.report.prompt, holder);
      return holder.promise;
    });
    const first = await submitImage(ctx, connectionId, 'alpha');
    const second = await submitImage(ctx, connectionId, 'beta');
    await waitFor(() => harness.executeCalls.length === 2, { label: 'both execute calls' });
    assert.deepEqual(
      harness.executeCalls.map((call) => call.report.prompt).sort(),
      ['alpha', 'beta'],
    );
    const bothRunning = await Promise.all([fetchGeneration(ctx, first.id), fetchGeneration(ctx, second.id)]);
    assert.deepEqual(
      bothRunning.map((view) => view.status),
      ['running', 'running'],
    );
    pending.get('beta')!.resolve({ outputs: [pngOutput()], costActualUsd: 0.2 });
    pending.get('alpha')!.resolve({ outputs: [pngOutput()], costActualUsd: 0.3 });
    const done = await Promise.all([
      waitGeneration(ctx, first.id, (view) => view.status === 'completed'),
      waitGeneration(ctx, second.id, (view) => view.status === 'completed'),
    ]);
    assert.equal(done[0]!.costActualUsd, 0.3);
    assert.equal(done[1]!.costActualUsd, 0.2);
    assert.equal(harness.executeCalls.length, 2);
    assert.equal(countAssets(ctx), 2);
  } finally {
    await ctx.close();
  }
});

test('submit failure preserves redacted provider error and never auto-retries', async () => {
  const { ctx, harness, connectionId } = await bootFake();
  try {
    harness.setExecuteHandler(() => {
      throw apiError('provider_error', `Rejected key ${API_KEY}`, { status: 500 });
    });
    const failedId = (await submitImage(ctx, connectionId, 'fails')).id;
    const failed = await waitGeneration(ctx, failedId, (view) => view.status === 'failed');
    assert.equal(failed.error?.code, 'provider_error');
    assert.equal(failed.error?.message, 'Rejected key [REDACTED]');
    assert.equal(failed.error?.retryable, false);
    assert.equal(failed.warnings.includes(FAKE_WARNING), false);
    assert.equal(failed.outputAssetIds.length, 0);
    assert.equal(failed.job.state, 'failed');
    assert.ok(failed.finishedAt);
    assert.equal(harness.executeCalls.length, 1);
    await delay(40);
    assert.equal(harness.executeCalls.length, 1);
    assert.equal((await fetchGeneration(ctx, failedId)).status, 'failed');

    harness.setExecuteHandler(() => {
      throw apiError('ambiguous_submission', AMBIGUOUS_MESSAGE, { status: 504 });
    });
    const ambiguousId = (await submitImage(ctx, connectionId, 'ambiguous')).id;
    const ambiguous = await waitGeneration(ctx, ambiguousId, (view) => view.status === 'failed');
    assert.equal(ambiguous.error?.code, 'ambiguous_submission');
    assert.equal(ambiguous.error?.message, AMBIGUOUS_MESSAGE);
    assert.equal(ambiguous.job.state, 'failed');
    assert.equal(harness.executeCalls.length, 2);
    await delay(40);
    assert.equal(harness.executeCalls.length, 2);
    assert.equal(countAssets(ctx), 0);
  } finally {
    await ctx.close();
  }
});

test('cancel queued marks cancelled without calling the adapter', async () => {
  const { ctx, harness, connectionId } = await bootFake({ concurrency: 1 });
  try {
    const firstPending = deferred<{ outputs: ReturnType<typeof pngOutput>[]; costActualUsd: number }>();
    harness.setExecuteHandler((call) => {
      if (call.report.prompt === 'blocker') return firstPending.promise;
      return { outputs: [pngOutput()], costActualUsd: 0.12 };
    });
    const first = await submitImage(ctx, connectionId, 'blocker');
    await waitFor(() => harness.executeCalls.length === 1, { label: 'blocker running' });
    const queued = await submitImage(ctx, connectionId, 'never runs');
    assert.equal((await fetchGeneration(ctx, queued.id)).status, 'queued');

    const cancelled = await ctx.request('POST', `/api/generations/${queued.id}/cancel`);
    assert.equal(cancelled.status, 200, cancelled.text);
    assert.equal(cancelled.json.generation.status, 'cancelled');
    assert.equal(cancelled.json.generation.job.state, 'cancelled');
    assert.equal(cancelled.json.generation.queuePosition, null);
    assert.deepEqual(cancelled.json.generation.warnings, []);
    assert.ok(cancelled.json.generation.finishedAt);

    firstPending.resolve({ outputs: [pngOutput()], costActualUsd: 0.12 });
    await waitGeneration(ctx, first.id, (view) => view.status === 'completed');
    await delay(30);
    assert.equal(harness.executeCalls.length, 1);
    assert.equal((await fetchGeneration(ctx, queued.id)).status, 'cancelled');
    assert.equal(countAssets(ctx), 1);
    assert.ok(
      ctx.serverEvents.some(
        (event) => event.type === 'generation.updated' && event.generationId === queued.id,
      ),
    );
  } finally {
    await ctx.close();
  }
});

test('cancel submitting aborts the signal and discards a late resolve or reject', async () => {
  const { ctx, harness, connectionId } = await bootFake();
  try {
    const resolvers: Array<ReturnType<typeof deferred<{ outputs: ReturnType<typeof pngOutput>[]; costActualUsd: number }>>> = [];
    harness.setExecuteHandler(() => {
      const holder = deferred<{ outputs: ReturnType<typeof pngOutput>[]; costActualUsd: number }>();
      resolvers.push(holder);
      return holder.promise;
    });

    const first = await submitImage(ctx, connectionId, 'in flight');
    await waitFor(() => harness.executeCalls.length === 1, { label: 'first in flight' });
    const signal = harness.executeCalls[0]!.signal;
    assert.equal(signal.aborted, false);
    const cancelled = await ctx.request('POST', `/api/generations/${first.id}/cancel`);
    assert.equal(cancelled.status, 200, cancelled.text);
    assert.equal(cancelled.json.generation.status, 'cancelled');
    assert.equal(cancelled.json.generation.job.state, 'cancelled');
    assert.equal(cancelled.json.generation.job.cancelRequested, true);
    assert.deepEqual(cancelled.json.generation.warnings, [
      'Cancelled while the request was in flight; the provider may still complete and bill it.',
    ]);
    assert.equal(signal.aborted, true);

    resolvers[0]!.resolve({ outputs: [pngOutput()], costActualUsd: 0.5 });
    await delay(30);
    const after = await fetchGeneration(ctx, first.id);
    assert.equal(after.status, 'cancelled');
    assert.deepEqual(after.outputAssetIds, []);
    assert.equal(after.assets.length, 0);
    assert.equal(after.costActualUsd, null);
    assert.equal(countAssets(ctx), 0);
    assert.equal(harness.executeCalls.length, 1);

    const second = await submitImage(ctx, connectionId, 'in flight reject');
    await waitFor(() => harness.executeCalls.length === 2, { label: 'second in flight' });
    const secondCancel = await ctx.request('POST', `/api/generations/${second.id}/cancel`);
    assert.equal(secondCancel.status, 200, secondCancel.text);
    resolvers[1]!.reject(new Error('late provider failure'));
    await delay(30);
    const secondAfter = await fetchGeneration(ctx, second.id);
    assert.equal(secondAfter.status, 'cancelled');
    assert.equal(secondAfter.error, null);
    assert.equal(secondAfter.assets.length, 0);
    assert.equal(harness.executeCalls.length, 2);
  } finally {
    await ctx.close();
  }
});

test('immediate retry after a cancelled submitting call waits for the old promise to settle', async () => {
  const { ctx, harness, connectionId } = await bootFake({ concurrency: 1 });
  try {
    const pending: Array<ReturnType<typeof deferred<{ outputs: ReturnType<typeof pngOutput>[]; costActualUsd: number }>>> = [];
    harness.setExecuteHandler(() => {
      const holder = deferred<{ outputs: ReturnType<typeof pngOutput>[]; costActualUsd: number }>();
      pending.push(holder);
      return holder.promise;
    });
    const submission = await submitImage(ctx, connectionId, 'retry me');
    await waitFor(() => harness.executeCalls.length === 1, { label: 'first invocation' });
    const cancel = await ctx.request('POST', `/api/generations/${submission.id}/cancel`);
    assert.equal(cancel.status, 200, cancel.text);

    const retry = await ctx.request('POST', `/api/generations/${submission.id}/retry`);
    assert.equal(retry.status, 200, retry.text);
    assert.equal(retry.json.generation.status, 'queued');
    assert.equal(retry.json.generation.job.state, 'queued');
    assert.equal(retry.json.generation.queuePosition, 1);

    // Old adapter promise still pending: the retried job must stay queued.
    await delay(30);
    assert.equal(harness.executeCalls.length, 1);
    const stillQueued = await fetchGeneration(ctx, submission.id);
    assert.equal(stillQueued.status, 'queued');
    assert.equal(stillQueued.job.state, 'queued');

    pending[0]!.resolve({ outputs: [pngOutput()], costActualUsd: 0.99 });
    await waitFor(() => harness.executeCalls.length === 2, { label: 'retried invocation' });
    pending[1]!.resolve({ outputs: [pngOutput()], costActualUsd: 0.25 });
    const completed = await waitGeneration(ctx, submission.id, (view) => view.status === 'completed');
    assert.equal(completed.error, null);
    assert.equal(completed.costActualUsd, 0.25);
    assert.equal(completed.outputAssetIds.length, 1);
    assert.equal(completed.assets.length, 1);
    assert.deepEqual(completed.warnings, []);
    assert.equal(countAssets(ctx), 1);
    assert.equal(harness.executeCalls.length, 2);
  } finally {
    await ctx.close();
  }
});

test('cancel polling stops future polls and discards a late poll result', async () => {
  const { ctx, harness, connectionId } = await bootFake();
  try {
    harness.setExecuteHandler(() => ({ outputs: [], providerJob: FAKE_PROVIDER_JOB }));
    const pollPending = deferred<Awaited<ReturnType<typeof import('../helpers/fake-adapter.ts').pngOutput>> extends never ? never : any>();
    harness.setPollHandler(() => pollPending.promise);
    const generationId = (await submitImage(ctx, connectionId, 'poll then cancel')).id;
    await waitFor(() => harness.pollCalls.length === 1, { label: 'first poll call' });
    const running = await fetchGeneration(ctx, generationId);
    assert.equal(running.status, 'running');
    assert.equal(running.job.state, 'polling');
    assert.deepEqual(running.job.providerJob, FAKE_PROVIDER_JOB);
    const pollSignal = harness.pollCalls[0]!.signal;
    assert.equal(pollSignal.aborted, false);

    const cancelled = await ctx.request('POST', `/api/generations/${generationId}/cancel`);
    assert.equal(cancelled.status, 200, cancelled.text);
    assert.equal(cancelled.json.generation.status, 'cancelled');
    assert.equal(cancelled.json.generation.job.state, 'cancelled');
    assert.deepEqual(cancelled.json.generation.warnings, [
      'Cancelled; the provider may still finish and bill this job.',
    ]);
    assert.equal(pollSignal.aborted, true);

    pollPending.resolve({ status: 'completed', outputs: [pngOutput()], costActualUsd: 0.4 });
    await delay(40);
    const after = await fetchGeneration(ctx, generationId);
    assert.equal(after.status, 'cancelled');
    assert.deepEqual(after.outputAssetIds, []);
    assert.equal(after.assets.length, 0);
    assert.equal(harness.pollCalls.length, 1);
    assert.equal(countAssets(ctx), 0);
  } finally {
    await ctx.close();
  }
});

test('stale poll after cancel plus immediate retry is ignored and the retry completes once', async () => {
  const { ctx, harness, connectionId } = await bootFake({ concurrency: 1 });
  try {
    const oldPoll = deferred<any>();
    let executeCount = 0;
    harness.setExecuteHandler(() => {
      executeCount += 1;
      if (executeCount === 1) {
        return { outputs: [], providerJob: FAKE_PROVIDER_JOB };
      }
      return { outputs: [pngOutput()], costActualUsd: 0.31 };
    });
    harness.setPollHandler(() => oldPoll.promise);

    const generationId = (await submitImage(ctx, connectionId, 'stale poll')).id;
    await waitFor(() => harness.pollCalls.length === 1, { label: 'old poll in flight' });
    const cancel = await ctx.request('POST', `/api/generations/${generationId}/cancel`);
    assert.equal(cancel.status, 200, cancel.text);

    const retry = await ctx.request('POST', `/api/generations/${generationId}/retry`);
    assert.equal(retry.status, 200, retry.text);
    assert.equal(retry.json.generation.status, 'queued');
    await delay(30);
    assert.equal(harness.executeCalls.length, 1);
    assert.equal((await fetchGeneration(ctx, generationId)).status, 'queued');

    oldPoll.resolve({ status: 'completed', outputs: [pngOutput()], costActualUsd: 0.77 });
    await waitFor(() => harness.executeCalls.length === 2, { label: 'retry execute call' });
    const completed = await waitGeneration(ctx, generationId, (view) => view.status === 'completed');
    assert.equal(completed.costActualUsd, 0.31);
    assert.equal(completed.outputAssetIds.length, 1);
    assert.equal(completed.assets.length, 1);
    assert.deepEqual(completed.warnings, []);
    assert.equal(countAssets(ctx), 1);
    assert.equal(harness.executeCalls.length, 2);
    assert.equal(harness.pollCalls.length, 1);
  } finally {
    await ctx.close();
  }
});

test('cancel and retry errors are 409 conflict or 404 not_found', async () => {
  const { ctx, connectionId } = await bootFake();
  try {
    const missingCancel = await ctx.request('POST', '/api/generations/gen_missing/cancel');
    assert.equal(missingCancel.status, 404);
    assert.equal(missingCancel.json.error.code, 'not_found');
    const missingRetry = await ctx.request('POST', '/api/generations/gen_missing/retry');
    assert.equal(missingRetry.status, 404);
    assert.equal(missingRetry.json.error.code, 'not_found');

    const done = await submitImage(ctx, connectionId, 'done');
    await waitGeneration(ctx, done.id, (view) => view.status === 'completed');
    const cancelDone = await ctx.request('POST', `/api/generations/${done.id}/cancel`);
    assert.equal(cancelDone.status, 409);
    assert.equal(cancelDone.json.error.code, 'conflict');
    const retryDone = await ctx.request('POST', `/api/generations/${done.id}/retry`);
    assert.equal(retryDone.status, 409);
    assert.equal(retryDone.json.error.code, 'conflict');
  } finally {
    await ctx.close();
  }
});

test('retry after a failed generation resubmits and completes', async () => {
  const { ctx, harness, connectionId } = await bootFake();
  try {
    harness.setExecuteHandler((_call) => {
      if (harness.executeCalls.length === 1) {
        throw apiError('provider_error', 'temporary submit error', { status: 502, retryable: true });
      }
      return { outputs: [pngOutput()], costActualUsd: 0.21, warnings: ['retry worked'] };
    });
    const failedId = (await submitImage(ctx, connectionId, 'retry after fail')).id;
    const failed = await waitGeneration(ctx, failedId, (view) => view.status === 'failed');
    assert.equal(failed.error?.code, 'provider_error');
    assert.equal(failed.job.state, 'failed');

    const retry = await ctx.request('POST', `/api/generations/${failedId}/retry`);
    assert.equal(retry.status, 200, retry.text);
    assert.equal(retry.json.generation.status, 'queued');
    assert.equal(retry.json.generation.error, null);
    assert.equal(retry.json.generation.costActualUsd, null);
    assert.deepEqual(retry.json.generation.outputAssetIds, []);

    const completed = await waitGeneration(ctx, failedId, (view) => view.status === 'completed');
    assert.equal(completed.error, null);
    assert.equal(completed.costActualUsd, 0.21);
    assert.deepEqual(completed.warnings, ['retry worked']);
    assert.equal(completed.outputAssetIds.length, 1);
    assert.equal(harness.executeCalls.length, 2);
    assert.equal(countAssets(ctx), 1);
  } finally {
    await ctx.close();
  }
});

test('invalid output bytes, partial ingestion, and oversize outputs fail with cleanup and no auto-retry', async () => {
  const { ctx, harness, connectionId } = await bootFake({ maxMediaBytes: 50 });
  try {
    harness.setExecuteHandler(() => ({
      outputs: [{ kind: 'image', bytes: Uint8Array.from([1, 2, 3]), mime: 'image/png' }],
    }));
    const invalidId = (await submitImage(ctx, connectionId, 'invalid bytes')).id;
    const invalid = await waitGeneration(ctx, invalidId, (view) => view.status === 'failed');
    assert.equal(invalid.error?.code, 'invalid_provider_response');
    assert.equal(invalid.error?.retryable, false);
    assert.equal(invalid.job.state, 'failed');
    assert.equal(countAssets(ctx), 0);
    assert.deepEqual(mediaFiles(ctx), []);
    const callsAfterInvalid = harness.executeCalls.length;
    assert.equal(callsAfterInvalid, 1);
    await delay(30);
    assert.equal(harness.executeCalls.length, callsAfterInvalid);

    harness.setExecuteHandler(() => ({
      outputs: [pngOutput(tinyPngBytes()), pngOutput(Uint8Array.from([9, 9, 9]))],
    }));
    const partialId = (await submitImage(ctx, connectionId, 'partial')).id;
    const partial = await waitGeneration(ctx, partialId, (view) => view.status === 'failed');
    assert.equal(partial.error?.code, 'invalid_provider_response');
    assert.equal(countAssets(ctx), 0);
    assert.deepEqual(mediaFiles(ctx), []);
    assert.deepEqual(partial.outputAssetIds, []);

    harness.setExecuteHandler(() => ({
      outputs: [pngOutput(new Uint8Array(51))],
      costActualUsd: 0.5,
    }));
    const oversizeId = (await submitImage(ctx, connectionId, 'oversize')).id;
    const oversize = await waitGeneration(ctx, oversizeId, (view) => view.status === 'failed');
    assert.equal(oversize.error?.code, 'provider_response_too_large');
    assert.equal(oversize.error?.retryable, false);
    assert.equal(oversize.costActualUsd, null);
    assert.equal(countAssets(ctx), 0);
    assert.deepEqual(mediaFiles(ctx), []);
    const callsAfterOversize = harness.executeCalls.length;
    assert.equal(callsAfterOversize, 3);
    await delay(30);
    assert.equal(harness.executeCalls.length, callsAfterOversize);
  } finally {
    await ctx.close();
  }
});

test('poll pending and running resume until completed, record cost, warnings, and assets', async () => {
  const { ctx, harness, connectionId } = await bootFake({ jobs: { pollBaseMs: 2 } });
  try {
    harness.setExecuteHandler(() => ({ outputs: [], providerJob: FAKE_PROVIDER_JOB }));
    harness.setPollHandler(() => {
      if (harness.pollCalls.length === 1) return { status: 'pending' };
      if (harness.pollCalls.length === 2) return { status: 'running' };
      return {
        status: 'completed',
        outputs: [pngOutput()],
        costActualUsd: 0.66,
        warnings: ['Poll finished cleanly.'],
      };
    });
    const id = (await submitImage(ctx, connectionId, 'poll me')).id;
    const completed = await waitGeneration(ctx, id, (view) => view.status === 'completed');
    assert.equal(harness.pollCalls.length, 3);
    assert.equal(completed.costActualUsd, 0.66);
    assert.deepEqual(completed.warnings, ['Poll finished cleanly.']);
    assert.equal(completed.error, null);
    assert.equal(completed.outputAssetIds.length, 1);
    assert.equal(completed.assets.length, 1);
    assert.equal(completed.job.state, 'completed');
    assert.equal(completed.job.attempts, 0);
    assert.equal(completed.job.lastError, null);
    assert.equal(completed.job.nextPollAt, null);
    assert.equal(countAssets(ctx), 1);
  } finally {
    await ctx.close();
  }
});

test('four retryable poll errors then success reset attempts and complete', async () => {
  const { ctx, harness, connectionId } = await bootFake({
    jobs: { pollBaseMs: 2, pollErrorBaseMs: 2, pollMaxMs: 10, maxPollFailures: 5 },
  });
  try {
    harness.setExecuteHandler(() => ({ outputs: [], providerJob: FAKE_PROVIDER_JOB }));
    harness.setPollHandler(() => {
      if (harness.pollCalls.length <= 4) {
        throw apiError('provider_error', 'transient poll failure 503', {
          status: 503,
          retryable: true,
        });
      }
      return { status: 'completed', outputs: [pngOutput()], costActualUsd: 0.44, warnings: ['ok'] };
    });
    const id = (await submitImage(ctx, connectionId, 'transient polls')).id;
    const completed = await waitGeneration(ctx, id, (view) => view.status === 'completed');
    assert.equal(harness.pollCalls.length, 5);
    assert.equal(completed.costActualUsd, 0.44);
    assert.deepEqual(completed.warnings, ['ok']);
    assert.equal(completed.job.attempts, 0);
    assert.equal(completed.job.lastError, null);
    assert.equal(completed.assets.length, 1);
  } finally {
    await ctx.close();
  }
});

test('five retryable poll errors fail with poll_failed naming the provider job id', async () => {
  const { ctx, harness, connectionId } = await bootFake({
    jobs: { pollBaseMs: 2, pollErrorBaseMs: 2, pollMaxMs: 10, maxPollFailures: 5 },
  });
  try {
    harness.setExecuteHandler(() => ({ outputs: [], providerJob: FAKE_PROVIDER_JOB }));
    harness.setPollHandler(() => {
      throw apiError('provider_timeout', 'poll timed out', { status: 504, retryable: true });
    });
    const id = (await submitImage(ctx, connectionId, 'five failures')).id;
    const failed = await waitGeneration(ctx, id, (view) => view.status === 'failed');
    assert.equal(failed.error?.code, 'poll_failed');
    assert.equal(
      failed.error?.message,
      'Lost contact with the provider while checking this job after 5 attempts. Provider job ID: pjob_1. Check the provider before retrying.',
    );
    assert.equal(failed.error?.retryable, false);
    assert.equal(failed.job.state, 'failed');
    assert.equal(harness.pollCalls.length, 5);
    assert.equal(failed.assets.length, 0);
    assert.equal(countAssets(ctx), 0);
    await delay(30);
    assert.equal(harness.pollCalls.length, 5);
  } finally {
    await ctx.close();
  }
});

test('non-retryable poll errors fail immediately', async () => {
  const { ctx, harness, connectionId } = await bootFake({
    jobs: { pollBaseMs: 2, pollErrorBaseMs: 2, pollMaxMs: 10, maxPollFailures: 5 },
  });
  try {
    harness.setExecuteHandler(() => ({ outputs: [], providerJob: FAKE_PROVIDER_JOB }));
    harness.setPollHandler(() => {
      throw apiError('invalid_provider_response', 'Provider returned garbage.');
    });
    const id = (await submitImage(ctx, connectionId, 'bad poll')).id;
    const failed = await waitGeneration(ctx, id, (view) => view.status === 'failed');
    assert.equal(failed.error?.code, 'invalid_provider_response');
    assert.equal(failed.error?.message, 'Provider returned garbage.');
    assert.equal(failed.error?.retryable, false);
    assert.equal(failed.job.state, 'failed');
    assert.equal(harness.pollCalls.length, 1);
    await delay(30);
    assert.equal(harness.pollCalls.length, 1);
  } finally {
    await ctx.close();
  }
});

test('terminal failed poll result stores provider error and optional actual cost', async () => {
  const { ctx, harness, connectionId } = await bootFake({
    jobs: { pollBaseMs: 2, pollErrorBaseMs: 2, pollMaxMs: 10, maxPollFailures: 5 },
  });
  try {
    harness.setExecuteHandler(() => ({ outputs: [], providerJob: FAKE_PROVIDER_JOB }));
    harness.setPollHandler(() => ({
      status: 'failed',
      error: { message: 'Provider blocked this job.', code: 'provider_error' },
      costActualUsd: 0.05,
    }));
    const id = (await submitImage(ctx, connectionId, 'provider failed')).id;
    const failed = await waitGeneration(ctx, id, (view) => view.status === 'failed');
    assert.equal(failed.error?.code, 'provider_error');
    assert.equal(failed.error?.message, 'Provider blocked this job.');
    assert.equal(failed.error?.retryable, false);
    assert.equal(failed.costActualUsd, 0.05);
    assert.equal(failed.job.state, 'failed');
    assert.equal(harness.pollCalls.length, 1);
    assert.equal(failed.assets.length, 0);
  } finally {
    await ctx.close();
  }
});

test('in-flight submit during app.close becomes failed interrupted within the grace window', async () => {
  const { ctx, harness, connectionId } = await bootFake({
    jobs: { shutdownGraceMs: 20, pollBaseMs: 2000, pollErrorBaseMs: 2000, pollMaxMs: 2000 },
  });
  try {
    const pending = deferred<{ outputs: ReturnType<typeof pngOutput>[]; costActualUsd: number }>();
    harness.setExecuteHandler(() => pending.promise);
    const id = (await submitImage(ctx, connectionId, 'stopped submit')).id;
    await waitFor(() => harness.executeCalls.length === 1, { label: 'submitting call' });
    const signal = harness.executeCalls[0]!.signal;
    const started = Date.now();
    await ctx.app.close();
    const elapsed = Date.now() - started;
    assert.ok(elapsed < 1000, `close took ${elapsed}ms`);

    const row = ctx.db.get<{ status: string; error_json: string | null; finished_at: string | null }>(
      'SELECT status, error_json, finished_at FROM generations WHERE id = ?',
      id,
    );
    assert.equal(row?.status, 'failed');
    assert.ok(row?.finished_at);
    const error = JSON.parse(row?.error_json ?? 'null') as {
      code: string;
      message: string;
      retryable: boolean;
    };
    assert.deepEqual(error, {
      code: 'interrupted',
      message: INTERRUPTED_MESSAGE,
      retryable: true,
    });
    const job = ctx.db.get<{ state: string; last_error: string | null }>(
      'SELECT state, last_error FROM jobs WHERE generation_id = ?',
      id,
    );
    assert.equal(job?.state, 'failed');
    assert.equal(signal.aborted, true);

    pending.resolve({ outputs: [pngOutput()], costActualUsd: 0.1 });
    await delay(10);
    assert.equal(countAssets(ctx), 0);
  } finally {
    await ctx.close();
  }
});

test('startup reconcile fails pre-seeded submitting jobs with interrupted', async () => {
  let seededId = '';
  const ctx = await bootTestApp({
    seed(db) {
      const now = new Date().toISOString();
      db.run(
        `INSERT INTO connections (id, name, adapter, base_url, headers_json, created_at)
         VALUES (?, 'Seeded', 'openai', 'http://localhost:1234/v1', '{}', ?)`,
        'con_seeded',
        now,
      );
      db.run(
        `INSERT INTO generations
          (id, kind, status, target_mode, connection_id, model_id, intent_json, compiled_json,
           prompt, params_json, warnings_json, output_asset_ids_json, created_at, started_at)
         VALUES (?, 'image', 'running', 'pinned', 'con_seeded', 'fake-model', ?, ?, 'seed prompt',
           '{"n":1}', '[]', '[]', ?, ?)`,
        'gen_seeded',
        JSON.stringify({
          kind: 'image',
          prompt: 'seed prompt',
          output: {},
          target: { mode: 'pinned', connectionId: 'con_seeded', modelId: 'fake-model' },
        }),
        JSON.stringify({
          kind: 'image',
          target: {
            mode: 'pinned',
            connectionId: 'con_seeded',
            connectionName: 'Seeded',
            adapter: 'openai',
            modelId: 'fake-model',
            displayName: 'Fake Model',
          },
          prompt: 'seed prompt',
          finalPrompt: 'seed prompt',
          nativeParams: { n: 1 },
          promptGuided: [],
          inputs: [],
          estimate: { usd: 0, basis: 'local' },
          warnings: [],
          request: { adapter: 'openai', method: 'POST', url: 'http://localhost:1234/v1/images/generations', body: {} },
          compiledAt: now,
        } satisfies CompileReport),
        now,
        now,
      );
      db.run(
        `INSERT INTO jobs (id, generation_id, connection_id, state, created_at, updated_at)
         VALUES ('job_seeded', 'gen_seeded', 'con_seeded', 'submitting', ?, ?)`,
        now,
        now,
      );
      seededId = 'gen_seeded';
    },
  });
  try {
    assert.equal(seededId, 'gen_seeded');
    const generation = await fetchGeneration(ctx, seededId);
    assert.equal(generation.status, 'failed');
    assert.equal(generation.error?.code, 'interrupted');
    assert.equal(generation.error?.message, INTERRUPTED_MESSAGE);
    assert.equal(generation.error?.retryable, true);
    assert.equal(generation.job.state, 'failed');
    assert.ok(generation.finishedAt);
    assert.equal(ctx.serverEvents.some((event) => event.type === 'generation.updated'), true);
  } finally {
    await ctx.close();
  }
});

test('polling job survives close and a second app resumes without resubmitting', async () => {
  const harness = createFakeAdapter();
  let connectionId = '';
  const ctx = await bootTestApp({
    registry: { openai: harness.adapter },
    jobs: { pollBaseMs: 50, pollErrorBaseMs: 50, pollMaxMs: 100, maxPollFailures: 5, shutdownGraceMs: 50 },
    seed(db) {
      const connection = createConnection(db, {
        name: 'Resume Studio',
        adapter: 'openai',
        baseUrl: 'http://localhost:1234/v1',
        apiKey: API_KEY,
      });
      connectionId = connection.id;
      replaceDiscoveredModels(db, connection.id, [descriptor(connection.id)], NOW);
    },
  });
  let server2: Server | null = null;
  let app2: ReturnType<typeof createApp> | null = null;
  try {
    harness.setExecuteHandler(() => ({ outputs: [], providerJob: FAKE_PROVIDER_JOB }));
    harness.setPollHandler(() => {
      if (harness.pollCalls.length === 1) return { status: 'pending' };
      return { status: 'completed', outputs: [pngOutput()], costActualUsd: 0.77 };
    });
    const submitted = await ctx.request('POST', '/api/generations', {
      intent: {
        kind: 'image',
        prompt: 'resume poll',
        output: {},
        target: { mode: 'pinned', connectionId, modelId: 'fake-model' },
      },
    });
    assert.equal(submitted.status, 201, submitted.text);
    const id = submitted.json.generation.id;
    await waitFor(() => harness.pollCalls.length === 1, { label: 'first poll pending' });
    assert.equal((await fetchGeneration(ctx, id)).job.state, 'polling');

    await ctx.app.close();
    assert.equal(harness.executeCalls.length, 1);
    const stored = ctx.db.get<{ state: string }>(
      'SELECT state FROM jobs WHERE generation_id = ?',
      id,
    );
    assert.equal(stored?.state, 'polling');

    harness.setExecuteHandler(() => {
      throw new Error('execute must not be called again on poll resume');
    });
    app2 = createApp({
      config: ctx.config,
      db: ctx.db,
      events: ctx.events,
      registry: ctx.registry,
      jobs: { pollBaseMs: 5, pollErrorBaseMs: 5, pollMaxMs: 10, maxPollFailures: 5, shutdownGraceMs: 50 },
      logger: { info() {}, warn() {}, error() {} },
    });
    server2 = createServer(app2);
    await new Promise<void>((resolve, reject) => {
      server2!.once('error', reject);
      server2!.listen(0, '127.0.0.1', () => resolve());
    });
    const { port } = server2.address() as AddressInfo;
    const baseUrl2 = `http://127.0.0.1:${port}`;
    const completed = await waitFor(
      async () => {
        const res = await fetch(`${baseUrl2}/api/generations/${id}`);
        const json = (await res.json()) as { generation: GenerationView };
        return json.generation.status === 'completed' ? json.generation : null;
      },
      { label: 'resumed poll completion', timeoutMs: 4000 },
    );
    assert.equal(completed.costActualUsd, 0.77);
    assert.equal(completed.assets.length, 1);
    assert.equal(harness.executeCalls.length, 1);
    assert.ok(harness.pollCalls.length >= 2);
  } finally {
    if (server2) {
      server2.closeAllConnections();
      await new Promise<void>((resolve) => server2!.close(() => resolve()));
    }
    if (app2) {
      await app2.close();
    }
    await ctx.close();
  }
});

test('generation list filters, pagination validation, and POST body validation', async () => {
  const { ctx, harness, connectionId } = await bootFake();
  try {
    const empty = await ctx.request('GET', '/api/generations');
    assert.equal(empty.status, 200, empty.text);
    assert.deepEqual(empty.json, { generations: [], total: 0, nextOffset: null });

    for (const bad of [
      '/api/generations?status=bogus',
      '/api/generations?kind=audio',
      '/api/generations?limit=0',
      '/api/generations?limit=101',
      '/api/generations?limit=abc',
      '/api/generations?offset=-1',
      '/api/generations?active=1&status=failed',
      '/api/generations?active=maybe',
    ]) {
      const res = await ctx.request('GET', bad);
      assert.equal(res.status, 400, `${bad} -> ${res.text}`);
      assert.equal(res.json.error.code, 'invalid_request');
    }
    const missing = await ctx.request('GET', '/api/generations/gen_missing');
    assert.equal(missing.status, 404);
    assert.equal(missing.json.error.code, 'not_found');

    const badBodies: unknown[] = [
      {},
      [],
      { intent: null },
      { intent: { ...imageIntent(connectionId, 'x'), extra: true }, extra: 1 },
      { intent: imageIntent(connectionId, 'x'), extra: 1 },
      { intent: 42 },
    ];
    for (const body of badBodies) {
      const res = await ctx.request('POST', '/api/generations', body);
      assert.equal(res.status, 400, JSON.stringify(body));
      assert.equal(res.json.error.code, 'invalid_request');
    }

    // Create completed jobs and check filtering/order/pagination.
    const first = await submitImage(ctx, connectionId, 'first listed');
    await waitGeneration(ctx, first.id, (view) => view.status === 'completed');
    await delay(5);
    harness.setExecuteHandler(() => {
      throw apiError('provider_error', 'listed failure', { status: 500 });
    });
    const second = await submitImage(ctx, connectionId, 'second listed');
    await waitGeneration(ctx, second.id, (view) => view.status === 'failed');

    const all = await ctx.request('GET', '/api/generations?limit=1');
    assert.equal(all.status, 200, all.text);
    assert.equal(all.json.total, 2);
    assert.equal(all.json.generations.length, 1);
    assert.equal(all.json.generations[0].id, second.id);
    assert.equal(all.json.nextOffset, 1);

    const next = await ctx.request('GET', '/api/generations?limit=1&offset=1');
    assert.equal(next.status, 200, next.text);
    assert.equal(next.json.generations[0].id, first.id);
    assert.equal(next.json.nextOffset, null);

    const failed = await ctx.request('GET', '/api/generations?status=failed');
    assert.equal(failed.json.total, 1);
    assert.equal(failed.json.generations[0].id, second.id);
    const active = await ctx.request('GET', '/api/generations?active=1');
    assert.equal(active.status, 200, active.text);
    assert.equal(active.json.total, 0);
    assert.deepEqual(active.json.generations, []);
    const images = await ctx.request('GET', '/api/generations?kind=image');
    assert.equal(images.json.total, 2);
  } finally {
    await ctx.close();
  }
});
