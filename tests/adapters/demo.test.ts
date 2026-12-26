import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { ApiError } from '../../shared/errors.ts';
import type { CompileReport, InputRole } from '../../shared/types.ts';
import {
  createDemoAdapter,
  createDemoModels,
  demoEnhancePrompt,
} from '../../server/adapters/demo.ts';
import { createAdapterRegistry } from '../../server/adapters/registry.ts';
import type {
  ChatMessage,
  ConnectionSecret,
  LoadedInput,
  ProviderAdapter,
} from '../../server/adapters/types.ts';

const ASSETS_DIR = path.resolve(import.meta.dirname, '../../server/demo-assets');
const WARNING =
  'Demo mode returns bundled sample media; requested settings are simulated.';
const PNG_MAGIC = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function makeConn(overrides: Partial<ConnectionSecret> = {}): ConnectionSecret {
  return {
    id: 'conn_demo',
    name: 'Demo',
    adapter: 'demo',
    baseUrl: 'demo://local',
    hasKey: false,
    keyLast4: null,
    headers: {},
    enabled: true,
    routingPriority: 100,
    concurrency: 1,
    createdAt: '2026-12-26T00:00:00.000Z',
    lastSyncAt: null,
    apiKey: null,
    ...overrides,
  };
}

function makeReport(
  kind: 'image' | 'video',
  nativeParams: Record<string, unknown> = {},
  overrides: Partial<CompileReport> = {},
): CompileReport {
  const modelId = kind === 'video' ? 'demo-video' : 'demo-image';
  return {
    kind,
    target: {
      mode: 'pinned',
      connectionId: 'conn_demo',
      connectionName: 'Demo',
      adapter: 'demo',
      modelId,
      displayName: modelId,
    },
    prompt: 'a quiet field at dawn',
    finalPrompt: 'a quiet field at dawn',
    nativeParams,
    promptGuided: [],
    inputs: [],
    estimate: { usd: 0, basis: 'local' },
    warnings: [],
    request: {
      adapter: 'demo',
      method: 'POST',
      url: 'demo://local/preview',
      body: {},
    },
    compiledAt: '2026-12-26T00:00:00.000Z',
    ...overrides,
  };
}

function makeInput(role: InputRole): LoadedInput {
  return {
    assetId: 'ast_input',
    role,
    kind: 'image',
    mime: 'image/png',
    ext: 'png',
    bytes: PNG_MAGIC,
  };
}

const signal = () => new AbortController().signal;

function isApiError(code: string) {
  return (error: unknown): boolean => {
    assert.ok(error instanceof ApiError, `expected ApiError, got ${String(error)}`);
    assert.equal(error.code, code);
    return true;
  };
}

test('demo models match the pinned descriptors and discovery is offline', async () => {
  const models = createDemoModels('2026-12-26T12:00:00.000Z');
  assert.equal(models.length, 3);
  const byId = new Map(models.map((model) => [model.modelId, model]));
  const image = byId.get('demo-image')!;
  const video = byId.get('demo-video')!;
  const chat = byId.get('demo-chat')!;

  assert.ok(image && video && chat);
  assert.equal(image.displayName, 'Demo Image');
  assert.equal(image.source, 'discovered');
  assert.equal(image.updatedAt, '2026-12-26T12:00:00.000Z');
  assert.deepEqual(image.image, {
    generate: true,
    edit: { references: { min: 1, max: 1 } },
    maxN: 4,
    aspectRatios: ['16:9', '3:4', '1:1'],
    resolutions: ['1K'],
    seed: true,
    negativePrompt: false,
    outputFormats: ['png'],
  });

  assert.equal(video.displayName, 'Demo Video');
  assert.deepEqual(video.video, {
    textToVideo: true,
    imageToVideo: true,
    referenceToVideo: true,
    frameInputs: ['first_frame', 'last_frame'],
    maxReferenceImages: 2,
    tasks: ['generate'],
    durationsSec: [4, 6, 8],
    aspectRatios: ['16:9', '3:4', '1:1'],
    resolutions: ['1K'],
    generateAudio: true,
    seed: true,
  });

  assert.equal(chat.displayName, 'Demo Chat');
  assert.deepEqual(chat.chat, { vision: false, tools: false });

  let fetchCalls = 0;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (() => {
    fetchCalls += 1;
    throw new Error('fetch must not be called');
  }) as typeof fetch;
  try {
    const adapter = createDemoAdapter();
    assert.equal(adapter.kind, 'demo');
    assert.deepEqual(await adapter.testConnection(makeConn()), { ok: true, modelCount: 3 });
    const discovery = await adapter.discoverModels(makeConn({ id: 'conn_other' }));
    assert.equal(discovery.warnings.length, 0);
    assert.deepEqual(
      discovery.models.map((model) => model.modelId),
      ['demo-image', 'demo-video', 'demo-chat'],
    );
    for (const model of discovery.models) {
      assert.equal(model.connectionId, 'conn_other');
      assert.equal(model.source, 'discovered');
    }
    assert.equal(createAdapterRegistry().get('demo').kind, 'demo');
    assert.equal(fetchCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('demo image generation returns n matching PNGs with demo metadata, cost 0, and warning', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (() => {
    throw new Error('fetch must not be called');
  }) as typeof fetch;
  try {
    const adapter = createDemoAdapter({ delayMs: { image: 60, video: 1 } });
    const started = Date.now();
    const result = await adapter.execute(
      makeConn(),
      makeReport('image', { n: 2, aspectRatio: '16:9' }),
      [],
      { signal: signal() },
    );
    const elapsed = Date.now() - started;
    assert.ok(elapsed >= 50, `expected delay of at least ~60ms, got ${elapsed}ms`);
    assert.equal(result.outputs.length, 2);
    assert.equal(result.costActualUsd, 0);
    assert.ok(result.warnings?.includes(WARNING));
    const manifestImage = readFileSync(path.join(ASSETS_DIR, 'horizon-dawn.png'));
    for (const output of result.outputs) {
      assert.equal(output.kind, 'image');
      assert.equal(output.mime, 'image/png');
      assert.deepEqual([...output.bytes.subarray(0, 8)], [...PNG_MAGIC]);
      assert.equal(output.meta?.demo, true);
      assert.equal(output.meta?.sample, 'horizon-dawn.png');
      assert.deepEqual(output.bytes, new Uint8Array(manifestImage));
    }

    const edit = await adapter.execute(
      makeConn(),
      makeReport('image', { n: 1, aspectRatio: '3:4' }),
      [makeInput('reference')],
      { signal: signal() },
    );
    assert.equal(edit.outputs.length, 1);
    assert.equal(edit.outputs[0]!.meta?.sample, 'field-portrait.png');
    assert.ok(edit.warnings?.includes(WARNING));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('demo video generation returns a bundled clip selected deterministically', async () => {
  const adapter = createDemoAdapter({ delayMs: { image: 1, video: 30 } });
  const conn = makeConn();
  const started = Date.now();
  const first = await adapter.execute(
    conn,
    makeReport('video', { durationSec: 8, aspectRatio: '1:1', seed: 7 }),
    [],
    { signal: signal() },
  );
  assert.ok(Date.now() - started >= 20);
  assert.equal(first.outputs.length, 1);
  assert.equal(first.costActualUsd, 0);
  assert.ok(first.warnings?.includes(WARNING));
  const output = first.outputs[0]!;
  assert.equal(output.kind, 'video');
  assert.equal(output.meta?.demo, true);
  assert.ok(output.meta?.sample === 'flower.mp4' || output.meta?.sample === 'flower.webm');
  assert.equal(output.mime, output.meta?.sample === 'flower.mp4' ? 'video/mp4' : 'video/webm');
  assert.deepEqual(
    output.bytes,
    new Uint8Array(readFileSync(path.join(ASSETS_DIR, String(output.meta?.sample)))),
  );

  const second = await adapter.execute(
    conn,
    makeReport('video', { durationSec: 8, aspectRatio: '1:1', seed: 7 }),
    [makeInput('first_frame')],
    { signal: signal() },
  );
  assert.equal(second.outputs[0]!.meta?.sample, output.meta?.sample);
});

test('aborting the signal rejects image and video delays quickly with AbortError', async () => {
  const adapter = createDemoAdapter({ delayMs: { image: 5_000, video: 5_000 } });
  const conn = makeConn();

  for (const report of [makeReport('image'), makeReport('video')]) {
    const controller = new AbortController();
    const started = Date.now();
    const pending = adapter.execute(conn, report, [], { signal: controller.signal });
    setTimeout(() => controller.abort(), 20);
    await assert.rejects(pending, (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.equal(error.name, 'AbortError');
      return true;
    });
    assert.ok(Date.now() - started < 1_000, 'abort should reject promptly');
  }

  const preAborted = new AbortController();
  preAborted.abort();
  await assert.rejects(
    () => adapter.execute(conn, makeReport('image'), [], { signal: preAborted.signal }),
    (error: unknown) => error instanceof Error && error.name === 'AbortError',
  );
});

test('demo execute rejects unsupported kinds and chat execution with missing_capability', async () => {
  const adapter = createDemoAdapter({ delayMs: { image: 1, video: 1 } });
  const conn = makeConn();
  const audioReport = makeReport('image', {}, {
    kind: 'audio' as unknown as 'image',
  });
  await assert.rejects(
    () => adapter.execute(conn, audioReport, [], { signal: signal() }),
    isApiError('missing_capability'),
  );

  const chatReport = makeReport('image', {}, {
    target: {
      mode: 'pinned',
      connectionId: 'conn_demo',
      connectionName: 'Demo',
      adapter: 'demo',
      modelId: 'demo-chat',
      displayName: 'Demo Chat',
    },
  });
  await assert.rejects(
    () => adapter.execute(conn, chatReport, [], { signal: signal() }),
    isApiError('missing_capability'),
  );
});

test('demo chat returns deterministic enhanced prompts for image and video without fetch', async () => {
  const originalFetch = globalThis.fetch;
  let fetchCalls = 0;
  globalThis.fetch = (() => {
    fetchCalls += 1;
    throw new Error('fetch must not be called');
  }) as typeof fetch;
  try {
    const conn = makeConn();
    const adapter = createDemoAdapter();
    const userPrompt = 'a red fox walking through fresh snow';
    const imageMessages: ChatMessage[] = [
      { role: 'system', content: 'You improve prompts for image generation.' },
      { role: 'user', content: userPrompt },
    ];
    const imageFirst = await adapter.chat!(
      conn,
      { model: 'demo-chat', messages: imageMessages },
      signal(),
    );
    const imageSecond = await adapter.chat!(
      conn,
      { model: 'demo-chat', messages: imageMessages },
      signal(),
    );
    assert.equal(imageFirst.text, imageSecond.text);
    assert.ok(imageFirst.text.includes(userPrompt));
    assert.equal(imageFirst.costActualUsd, 0);
    assert.match(imageFirst.text, /lens|light/i);

    const videoMessages: ChatMessage[] = [
      { role: 'system', content: 'You improve prompts for video generation.' },
      { role: 'user', content: [{ type: 'text', text: userPrompt }] },
    ];
    const video = await adapter.chat!(
      conn,
      { model: 'demo-chat', messages: videoMessages },
      signal(),
    );
    assert.ok(video.text.includes(userPrompt));
    assert.equal(video.costActualUsd, 0);
    assert.match(video.text, /camera|motion|dolly|tracking|push/i);

    assert.equal(demoEnhancePrompt(userPrompt, 'image'), demoEnhancePrompt(userPrompt, 'image'));
    assert.ok(demoEnhancePrompt(userPrompt, 'image').includes(userPrompt));
    assert.ok(demoEnhancePrompt(userPrompt, 'video').includes(userPrompt));
    assert.notEqual(demoEnhancePrompt(userPrompt, 'image'), demoEnhancePrompt(userPrompt, 'video'));
    assert.ok(demoEnhancePrompt('', 'image').trim().length > 0);
    assert.ok(demoEnhancePrompt('   ', 'video').trim().length > 0);
    assert.equal(fetchCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('demo previews are redacted and never expose keys or asset bytes', () => {
  const adapter: ProviderAdapter = createDemoAdapter();
  const conn = makeConn({
    apiKey: null,
    headers: { Authorization: 'Bearer sk-super-secret-key', 'X-Custom': 'private-header' },
  });
  const image = adapter.previewRequest(
    conn,
    makeReport('image', { n: 2, aspectRatio: '16:9' }),
    [{ assetId: 'ast_1', role: 'reference', kind: 'image', mime: 'image/png', ext: 'png' }],
  );
  assert.equal(image.adapter, 'demo');
  assert.equal(image.method, 'POST');
  assert.match(image.url, /^demo:\/\/local\//);
  const imageText = JSON.stringify(image);
  assert.equal(imageText.includes('sk-super-secret-key'), false);
  assert.equal(imageText.includes('Authorization'), false);
  assert.equal(imageText.includes('private-header'), false);
  assert.equal(imageText.includes('base64,'), false);
  assert.ok(imageText.includes('ast_1'));
  assert.equal(image.body && typeof image.body === 'object' && image.body.model, 'demo-image');

  const video = adapter.previewRequest(conn, makeReport('video', { durationSec: 6 }), []);
  assert.equal(video.adapter, 'demo');
  assert.match(video.url, /^demo:\/\/local\//);
  assert.equal(video.body && typeof video.body === 'object' && video.body.model, 'demo-video');
  assert.equal(JSON.stringify(video).includes('sk-super-secret-key'), false);
});
