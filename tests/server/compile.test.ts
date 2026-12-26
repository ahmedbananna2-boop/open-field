import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import type { ModelDescriptor } from '../../shared/types.ts';
import { createOpenAiAdapter } from '../../server/adapters/openai.ts';
import { createAdapterRegistry, type AdapterRegistry } from '../../server/adapters/registry.ts';
import type { InputMeta, ProviderAdapter } from '../../server/adapters/types.ts';
import { createApp } from '../../server/app.ts';
import { loadConfig, type Config } from '../../server/config.ts';
import { openDatabase, type Db } from '../../server/db.ts';
import { createEventHub, type EventHub, type ServerEvent } from '../../server/events.ts';
import { createAsset } from '../../server/stores/assets.ts';
import { createConnection } from '../../server/stores/connections.ts';
import { replaceDiscoveredModels } from '../../server/stores/models.ts';

const NOW = '2026-06-01T12:00:00.000Z';
const API_KEY = 'sk-compile-secret-123456';
const HEADER_SECRET = 'header-secret-abcdef';

interface PreviewCall {
  conn: Parameters<ProviderAdapter['previewRequest']>[0];
  report: Parameters<ProviderAdapter['previewRequest']>[1];
  inputs: InputMeta[];
}

let server: Server;
let db: Db;
let events: EventHub;
let config: Config;
let tempDir = '';
let baseUrl = '';
let registry: AdapterRegistry;
let previewCalls: PreviewCall[];
let receivedEvents: ServerEvent[];
let connection: ReturnType<typeof createConnection>;
let referenceAssetId: string;

function tinyPng(width: number, height: number): Buffer {
  const header = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(header, 0);
  header.writeUInt32BE(13, 8);
  header.write('IHDR', 12, 'ascii');
  header.writeUInt32BE(width, 16);
  header.writeUInt32BE(height, 20);
  header[24] = 8;
  header[25] = 2;
  const iend = Buffer.from([0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);
  return Buffer.concat([header, iend]);
}

function tinyMp3(): Buffer {
  return Buffer.from([0x49, 0x44, 0x33, 0x04, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0xff, 0xfb, 0x90, 0x64]);
}

function makeDescriptor(
  connectionId: string,
  modelId: string,
  displayName: string,
  image: ModelDescriptor['image'],
): ModelDescriptor {
  return {
    connectionId,
    modelId,
    displayName,
    source: 'discovered',
    updatedAt: NOW,
    image,
  };
}

async function api(
  method: string,
  route: string,
  body?: unknown,
): Promise<{ status: number; json: any; text: string; res: Response }> {
  const headers: Record<string, string> = {};
  let payload: string | undefined;
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const res = await fetch(`${baseUrl}${route}`, { method, headers, body: payload });
  const text = await res.text();
  let json: any;
  if (text.length > 0) {
    try {
      json = JSON.parse(text);
    } catch {
      json = undefined;
    }
  }
  return { status: res.status, json, text, res };
}

function countRows(table: 'generations' | 'jobs'): number {
  const row = db.get<{ count: number }>(`SELECT COUNT(*) AS count FROM ${table}`);
  return Number(row?.count ?? 0);
}

beforeEach(async () => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'open-field-compile-'));
  const dataDir = path.join(tempDir, 'data');
  const staticDir = path.join(tempDir, 'dist');
  mkdirSync(staticDir, { recursive: true });
  writeFileSync(path.join(staticDir, 'index.html'), '<!doctype html><title>Open Field</title>');
  config = {
    ...loadConfig({ OPENFIELD_DATA_DIR: dataDir, PORT: '0' }, []),
    staticDir,
  };
  db = openDatabase(path.join(config.dataDir, 'open-field.db'));
  events = createEventHub();
  receivedEvents = [];
  events.subscribe((event) => receivedEvents.push(event));
  previewCalls = [];
  const realOpenAi = createOpenAiAdapter();
  const spyOpenAi: ProviderAdapter = {
    ...realOpenAi,
    previewRequest(conn, report, inputs) {
      previewCalls.push({ conn, report, inputs });
      return realOpenAi.previewRequest(conn, report, inputs);
    },
  };
  registry = createAdapterRegistry({ openai: spyOpenAi });

  connection = createConnection(db, {
    name: 'Local Studio',
    adapter: 'openai',
    baseUrl: 'http://localhost:1234/v1',
    apiKey: API_KEY,
    headers: { 'X-Studio-Token': HEADER_SECRET },
  });
  replaceDiscoveredModels(
    db,
    connection.id,
    [
      makeDescriptor(connection.id, 'model-small', 'Model Small', {
        generate: true,
        edit: { references: { min: 1, max: 4 } },
        maxN: 2,
        aspectRatios: ['16:9', '1:1'],
        resolutions: ['1K'],
        seed: true,
        negativePrompt: false,
      }),
      makeDescriptor(connection.id, 'model-big', 'Model Big', {
        generate: true,
        edit: { references: { min: 1, max: 4 } },
        maxN: 4,
        aspectRatios: ['16:9', '1:1'],
        resolutions: ['1K', '2K'],
        seed: true,
        negativePrompt: false,
      }),
    ],
    NOW,
  );
  const seeded = await createAsset(db, config.dataDir, {
    bytes: tinyPng(64, 48),
    source: 'upload',
    name: 'Reference',
  });
  referenceAssetId = seeded.id;
  previewCalls = [];

  server = createServer(createApp({ config, db, events, registry }));
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const { port } = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${port}`;
});

afterEach(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => {
    server.close(() => resolve());
  });
  db.close();
  rmSync(tempDir, { recursive: true, force: true });
});

function pinned(modelId: string): { mode: 'pinned'; connectionId: string; modelId: string } {
  return { mode: 'pinned', connectionId: connection.id, modelId };
}

test('pinned OpenAI preview compiles a URI-safe report without secrets or side effects', async () => {
  const prompt = '  Étude 写真 🎬\nsecond line  ';
  const intent = {
    kind: 'image',
    prompt,
    negativePrompt: '  blurry, extra fingers  ',
    controls: { lookId: 'film-noir', lighting: 'soft window light.' },
    output: { n: 2, aspectRatio: '16:9', resolution: '1K', seed: 0 },
    target: pinned('model-big'),
  };
  const res = await api('POST', '/api/compile/preview', { intent });
  assert.equal(res.status, 200, res.text);

  const expectedFinal =
    'Étude 写真 🎬\nsecond line Style: Low-key film noir lighting with deep shadows, haze, and mystery. Lighting: soft window light. Avoid: blurry, extra fingers.';

  assert.deepEqual(res.json.intent, {
    kind: 'image',
    prompt: 'Étude 写真 🎬\nsecond line',
    negativePrompt: 'blurry, extra fingers',
    controls: { lookId: 'film-noir', lighting: 'soft window light.' },
    output: { n: 2, aspectRatio: '16:9', resolution: '1K', seed: 0 },
    target: pinned('model-big'),
  });

  const report = res.json.report;
  assert.equal(report.kind, 'image');
  assert.deepEqual(report.target, {
    mode: 'pinned',
    connectionId: connection.id,
    connectionName: 'Local Studio',
    adapter: 'openai',
    modelId: 'model-big',
    displayName: 'Model Big',
  });
  assert.equal(report.prompt, 'Étude 写真 🎬\nsecond line');
  assert.equal(report.finalPrompt, expectedFinal);
  assert.equal(report.negativePrompt, 'blurry, extra fingers');
  assert.deepEqual(report.nativeParams, {
    n: 2,
    aspectRatio: '16:9',
    resolution: '1K',
    seed: 0,
  });
  assert.deepEqual(report.promptGuided, ['look', 'lighting', 'negativePrompt']);
  assert.deepEqual(report.inputs, []);
  assert.deepEqual(report.estimate, { usd: 0, basis: 'local' });
  assert.deepEqual(report.warnings, [
    'Style "Film Noir" is applied through prompt guidance for Model Big.',
    'Lighting is applied through prompt guidance for Model Big.',
    'Negative prompt is appended as an Avoid clause because Model Big has no native negative-prompt field.',
  ]);
  assert.equal(typeof report.compiledAt, 'string');
  assert.ok(Number.isFinite(Date.parse(report.compiledAt)));
  assert.deepEqual(report.request, {
    adapter: 'openai',
    method: 'POST',
    url: 'http://localhost:1234/v1/images/generations',
    body: {
      model: 'model-big',
      prompt: expectedFinal,
      n: 2,
      size: '1536x864',
      response_format: 'b64_json',
      seed: 0,
    },
  });

  // Never leak the connection key, custom headers, or auth headers.
  for (const secret of [API_KEY, HEADER_SECRET, 'Authorization', 'Bearer', 'apiKey']) {
    assert.equal(res.text.includes(secret), false, `response must not include ${secret}`);
  }

  // The adapter only receives the public connection and partial report.
  assert.equal(previewCalls.length, 1);
  const call = previewCalls[0]!;
  assert.equal('apiKey' in call.conn, false);
  assert.equal(call.conn.hasKey, true);
  assert.equal(call.conn.keyLast4, '3456');
  assert.equal(call.conn.headers['X-Studio-Token'], HEADER_SECRET);
  assert.equal('request' in call.report, false);
  assert.equal(JSON.stringify(call.report).includes(API_KEY), false);
  assert.equal(JSON.stringify(call.report).includes(HEADER_SECRET), false);
  assert.deepEqual(call.inputs, []);

  // Compile preview never persists generations/jobs, writes files, or publishes events.
  assert.equal(countRows('generations'), 0);
  assert.equal(countRows('jobs'), 0);
  const assetCount = db.get<{ count: number }>('SELECT COUNT(*) AS count FROM assets');
  assert.equal(Number(assetCount?.count), 1);
  assert.deepEqual(receivedEvents, []);
});

test('pinned OpenAI preview with a reference input previews multipart edits and passes input metadata', async () => {
  const res = await api('POST', '/api/compile/preview', {
    intent: {
      kind: 'image',
      prompt: 'Make it dusk',
      inputs: [{ assetId: referenceAssetId, role: 'reference' }],
      output: { n: 1, aspectRatio: '1:1', resolution: '1K' },
      target: pinned('model-small'),
    },
  });
  assert.equal(res.status, 200, res.text);
  const report = res.json.report;
  assert.deepEqual(report.inputs, [
    { assetId: referenceAssetId, role: 'reference', kind: 'image' },
  ]);
  assert.equal(report.request.url, 'http://localhost:1234/v1/images/edits');
  assert.deepEqual(report.request.body, {
    model: 'model-small',
    prompt: 'Make it dusk',
    n: 1,
    size: '1024x1024',
    'image[]': '[multipart: image[] = 1 file(s)]',
  });
  assert.equal(previewCalls.length, 1);
  assert.deepEqual(previewCalls[0]!.inputs, [
    {
      assetId: referenceAssetId,
      role: 'reference',
      kind: 'image',
      mime: 'image/png',
      ext: 'png',
    },
  ]);
  assert.equal(previewCalls[0]!.conn.keyLast4, '3456');
  assert.equal(res.text.includes(API_KEY), false);
  assert.equal(res.text.includes(HEADER_SECRET), false);
  assert.equal(countRows('generations'), 0);
  assert.equal(countRows('jobs'), 0);
  assert.deepEqual(receivedEvents, []);
});

test('auto-routing picks the sole model that satisfies n:4 and previews a local zero-cost request', async () => {
  const res = await api('POST', '/api/compile/preview', {
    intent: {
      kind: 'image',
      prompt: '  Four foxes  ',
      output: { n: 4, aspectRatio: '1:1', resolution: '1K' },
      target: { mode: 'auto' },
    },
  });
  assert.equal(res.status, 200, res.text);
  const { report, intent } = res.json;
  assert.equal(intent.prompt, 'Four foxes');
  assert.deepEqual(intent.target, { mode: 'auto' });
  assert.deepEqual(report.target, {
    mode: 'auto',
    connectionId: connection.id,
    connectionName: 'Local Studio',
    adapter: 'openai',
    modelId: 'model-big',
    displayName: 'Model Big',
  });
  assert.equal(report.finalPrompt, 'Four foxes');
  assert.deepEqual(report.nativeParams, { n: 4, aspectRatio: '1:1', resolution: '1K' });
  assert.deepEqual(report.promptGuided, []);
  assert.deepEqual(report.warnings, []);
  assert.deepEqual(report.estimate, { usd: 0, basis: 'local' });
  assert.deepEqual(report.request, {
    adapter: 'openai',
    method: 'POST',
    url: 'http://localhost:1234/v1/images/generations',
    body: {
      model: 'model-big',
      prompt: 'Four foxes',
      n: 4,
      size: '1024x1024',
      response_format: 'b64_json',
    },
  });
  assert.equal(previewCalls.length, 1);
  assert.equal(previewCalls[0]!.report.target.modelId, 'model-big');
  assert.equal(countRows('generations'), 0);
  assert.equal(countRows('jobs'), 0);
});

test('pinned unsupported n, bad prompts, missing files, and unsupported input kinds fail with typed errors', async () => {
  const badN = await api('POST', '/api/compile/preview', {
    intent: {
      kind: 'image',
      prompt: 'Too many',
      output: { n: 5 },
      target: pinned('model-small'),
    },
  });
  assert.equal(badN.status, 422, badN.text);
  assert.equal(badN.json.error.code, 'unsupported_value');
  assert.deepEqual(badN.json.error.details, { supported: 2 });

  const whitespace = await api('POST', '/api/compile/preview', {
    intent: {
      kind: 'image',
      prompt: '   ',
      output: {},
      target: pinned('model-big'),
    },
  });
  assert.equal(whitespace.status, 400, whitespace.text);
  assert.equal(whitespace.json.error.code, 'invalid_request');

  const missingAsset = await api('POST', '/api/compile/preview', {
    intent: {
      kind: 'image',
      prompt: 'Edit me',
      inputs: [{ assetId: 'ast_missing', role: 'reference' }],
      output: {},
      target: pinned('model-big'),
    },
  });
  assert.equal(missingAsset.status, 400, missingAsset.text);
  assert.equal(missingAsset.json.error.code, 'invalid_request');

  const vanishing = await createAsset(db, config.dataDir, {
    bytes: tinyPng(4, 4),
    source: 'upload',
    name: 'Vanishing',
  });
  const row = db.get<{ path: string }>('SELECT path FROM assets WHERE id = ?', vanishing.id);
  rmSync(path.join(config.dataDir, 'media', row!.path));
  const missingFile = await api('POST', '/api/compile/preview', {
    intent: {
      kind: 'image',
      prompt: 'Edit broken',
      inputs: [{ assetId: vanishing.id, role: 'reference' }],
      output: {},
      target: pinned('model-big'),
    },
  });
  assert.equal(missingFile.status, 400, missingFile.text);
  assert.equal(missingFile.json.error.code, 'invalid_request');
  assert.equal(missingFile.text.includes(config.dataDir), false);

  const audio = await createAsset(db, config.dataDir, {
    bytes: tinyMp3(),
    source: 'upload',
    name: 'Voice clip',
  });
  const unsupportedKind = await api('POST', '/api/compile/preview', {
    intent: {
      kind: 'image',
      prompt: 'Edit with audio',
      inputs: [{ assetId: audio.id, role: 'reference' }],
      output: {},
      target: pinned('model-big'),
    },
  });
  assert.equal(unsupportedKind.status, 422, unsupportedKind.text);
  assert.equal(unsupportedKind.json.error.code, 'unsupported_value');

  // No previews were built for failing requests.
  assert.equal(previewCalls.length, 0);
  assert.equal(countRows('generations'), 0);
  assert.equal(countRows('jobs'), 0);

  for (const result of [badN, whitespace, missingAsset, missingFile, unsupportedKind]) {
    assert.equal(result.text.includes(API_KEY), false);
    assert.equal(result.text.includes(HEADER_SECRET), false);
  }
});

test('preview route validates its request body strictly', async () => {
  const cases: unknown[] = [
    {},
    [],
    { intent: null },
    { intent: [] },
    { intent: 'not-an-object' },
    { intent: 42 },
    {
      intent: { kind: 'image', prompt: 'Field', output: {}, target: { mode: 'auto' } },
      extra: true,
    },
  ];
  for (const body of cases) {
    const res = await api('POST', '/api/compile/preview', body);
    assert.equal(res.status, 400, JSON.stringify(body));
    assert.equal(res.json.error.code, 'invalid_request', JSON.stringify(body));
    assert.equal(res.text.includes(API_KEY), false);
  }
  assert.equal(previewCalls.length, 0);
  assert.equal(countRows('generations'), 0);
  assert.equal(countRows('jobs'), 0);
});
