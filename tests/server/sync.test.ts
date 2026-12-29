import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { ApiError } from '../../shared/errors.ts';
import type { ModelDescriptor } from '../../shared/types.ts';
import type {
  ConnectionSecret,
  ConnectionTestResult,
  DiscoveryResult,
  ProviderAdapter,
} from '../../server/adapters/types.ts';
import { createAdapterRegistry } from '../../server/adapters/registry.ts';
import { createApp } from '../../server/app.ts';
import { loadConfig, type Config } from '../../server/config.ts';
import { openDatabase, type Db } from '../../server/db.ts';
import { createEventHub, type EventHub, type ServerEvent } from '../../server/events.ts';

interface FakeState {
  testResult: ConnectionTestResult;
  testThrows: unknown;
  discoverThrows: unknown;
  models: ModelDescriptor[];
  warnings: string[];
  lastTestConn: ConnectionSecret | null;
  lastTestSignal: AbortSignal | undefined;
  discoverCalls: number;
}

let server: Server;
let db: Db;
let events: EventHub;
let config: Config;
let tempDir = '';
let baseUrl = '';
let state: FakeState;
let receivedEvents: ServerEvent[];

function makeModels(connectionId: string): ModelDescriptor[] {
  return [
    {
      connectionId,
      modelId: 'org/model-a',
      displayName: 'Model A',
      source: 'discovered',
      updatedAt: '2026-01-01T00:00:00.000Z',
      image: {
        generate: true,
        maxN: 4,
        aspectRatios: ['1:1', '16:9'],
        resolutions: ['1K'],
        seed: true,
      },
    },
    {
      connectionId,
      modelId: 'model-b',
      displayName: 'Model B',
      source: 'inferred',
      updatedAt: '2026-01-01T00:00:00.000Z',
      chat: { tools: true, vision: false },
    },
  ];
}

const fakeAdapter: ProviderAdapter = {
  kind: 'openai',
  defaultConcurrency: 1,
  async testConnection(conn, signal): Promise<ConnectionTestResult> {
    state.lastTestConn = conn;
    state.lastTestSignal = signal;
    if (state.testThrows) {
      throw state.testThrows;
    }
    return state.testResult;
  },
  async discoverModels(conn): Promise<DiscoveryResult> {
    state.discoverCalls += 1;
    if (state.discoverThrows) {
      throw state.discoverThrows;
    }
    return {
      models: state.models.map((model) => ({ ...model, connectionId: conn.id })),
      warnings: [...state.warnings],
    };
  },
  previewRequest() {
    throw new Error('not used in sync tests');
  },
  async execute() {
    throw new Error('not used in sync tests');
  },
};

beforeEach(async () => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'open-field-sync-'));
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
  state = {
    testResult: { ok: true, modelCount: 2 },
    testThrows: null,
    discoverThrows: null,
    models: makeModels('placeholder'),
    warnings: ['Skipped 1 unsupported model.'],
    lastTestConn: null,
    lastTestSignal: undefined,
    discoverCalls: 0,
  };
  server = createServer(
    createApp({
      config,
      db,
      events,
      registry: createAdapterRegistry({ openai: fakeAdapter }),
    }),
  );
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

async function api(
  method: string,
  route: string,
  body?: unknown,
): Promise<{ status: number; json: any; text: string }> {
  const headers: Record<string, string> = {};
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  const res = await fetch(`${baseUrl}${route}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json: any;
  if (text.length > 0) {
    try {
      json = JSON.parse(text);
    } catch {
      json = undefined;
    }
  }
  return { status: res.status, json, text };
}

const SECRET = 'sk-test-secret-1234';

async function createOpenAiConnection(name = 'Fake'): Promise<any> {
  const created = await api('POST', '/api/connections', {
    adapter: 'openai',
    name,
    baseUrl: 'http://127.0.0.1:4321/v1',
    apiKey: SECRET,
    routingPriority: 7,
  });
  assert.strictEqual(created.status, 201);
  return created.json.connection;
}

function modelPath(connectionId: string, modelId: string, suffix = ''): string {
  return `/api/connections/${connectionId}/models/${encodeURIComponent(modelId)}${suffix}`;
}

test('connection test, sync, model listing, override, resync, and reset work through HTTP', async () => {
  const connection = await createOpenAiConnection();
  assert.strictEqual(connection.hasKey, true);
  assert.strictEqual('apiKey' in connection, false);

  const tested = await api('POST', `/api/connections/${connection.id}/test`);
  assert.strictEqual(tested.status, 200);
  assert.deepEqual(tested.json, { result: { ok: true, modelCount: 2 } });
  assert.strictEqual(state.lastTestConn?.id, connection.id);
  assert.strictEqual(state.lastTestConn?.apiKey, SECRET);
  assert.ok(state.lastTestSignal instanceof AbortSignal);
  assert.strictEqual(state.lastTestSignal.aborted, false);

  const synced = await api('POST', `/api/connections/${connection.id}/sync`);
  assert.strictEqual(synced.status, 200);
  assert.deepEqual(
    synced.json.models.map((model: any) => model.modelId),
    ['org/model-a', 'model-b'],
  );
  assert.deepEqual(synced.json.warnings, ['Skipped 1 unsupported model.']);
  assert.ok(Number.isFinite(Date.parse(synced.json.lastSyncAt)));
  assert.strictEqual(synced.json.models[0].connectionId, connection.id);
  assert.strictEqual(synced.json.models[0].descriptor.source, 'discovered');
  assert.strictEqual(synced.json.models[1].discoveredSource, 'inferred');

  const fetchedConnection = await api('GET', `/api/connections/${connection.id}`);
  assert.strictEqual(fetchedConnection.json.connection.lastSyncAt, synced.json.lastSyncAt);

  const listed = await api('GET', `/api/connections/${connection.id}/models`);
  assert.strictEqual(listed.status, 200);
  assert.deepEqual(listed.json.models, synced.json.models);
  assert.ok(receivedEvents.some((event) => event.type === 'connection.updated' && event.connectionId === connection.id));

  receivedEvents = [];
  const patched = await api('PATCH', modelPath(connection.id, 'org/model-a'), {
    overrides: { image: { aspectRatios: ['4:5'] } },
  });
  assert.strictEqual(patched.status, 200);
  assert.deepEqual(patched.json.model.overrides, { image: { aspectRatios: ['4:5'] } });
  assert.strictEqual(patched.json.model.descriptor.source, 'manual');
  assert.deepEqual(patched.json.model.descriptor.image, { aspectRatios: ['4:5'] });
  assert.ok(receivedEvents.some((event) => event.type === 'connection.updated' && event.connectionId === connection.id));

  receivedEvents = [];
  const resynced = await api('POST', `/api/connections/${connection.id}/sync`);
  assert.strictEqual(resynced.status, 200);
  assert.strictEqual(resynced.json.warnings[0], 'Skipped 1 unsupported model.');
  assert.deepEqual(resynced.json.models[0].overrides, { image: { aspectRatios: ['4:5'] } });
  assert.deepEqual(resynced.json.models[0].descriptor.image, { aspectRatios: ['4:5'] });
  assert.strictEqual(resynced.json.models[0].descriptor.source, 'manual');
  assert.strictEqual(resynced.json.models[0].discoveredSource, 'discovered');
  assert.ok(receivedEvents.some((event) => event.type === 'connection.updated' && event.connectionId === connection.id));

  receivedEvents = [];
  const reset = await api('POST', modelPath(connection.id, 'org/model-a', '/reset'));
  assert.strictEqual(reset.status, 200);
  assert.strictEqual(reset.json.model.overrides, null);
  assert.strictEqual(reset.json.model.descriptor.source, 'discovered');
  assert.deepEqual(reset.json.model.descriptor.image, {
    generate: true,
    maxN: 4,
    aspectRatios: ['1:1', '16:9'],
    resolutions: ['1K'],
    seed: true,
  });
  assert.ok(receivedEvents.some((event) => event.type === 'connection.updated' && event.connectionId === connection.id));

  // Clearing with an empty override object behaves like reset.
  await api('PATCH', modelPath(connection.id, 'org/model-a'), {
    overrides: { image: { generate: false } },
  });
  const cleared = await api('PATCH', modelPath(connection.id, 'org/model-a'), { overrides: {} });
  assert.strictEqual(cleared.status, 200);
  assert.strictEqual(cleared.json.model.overrides, null);
  assert.strictEqual(cleared.json.model.descriptor.source, 'discovered');
});

test('override PATCH validates strictly, reports paths, and leaves storage unchanged on failure', async () => {
  const connection = await createOpenAiConnection();
  await api('POST', `/api/connections/${connection.id}/sync`);

  const malformed = await api('PATCH', modelPath(connection.id, 'org/model-a'), {
    overrides: { image: { aspectRatios: 'wide' } },
  });
  assert.strictEqual(malformed.status, 400);
  assert.strictEqual(malformed.json.error.code, 'invalid_request');
  assert.strictEqual(malformed.json.error.details.path, 'image.aspectRatios');
  assert.ok(malformed.text.includes('image.aspectRatios'));

  const missingBodyField = await api('PATCH', modelPath(connection.id, 'org/model-a'), {});
  assert.strictEqual(missingBodyField.status, 400);
  assert.strictEqual(missingBodyField.json.error.code, 'invalid_request');

  const extraBodyField = await api('PATCH', modelPath(connection.id, 'org/model-a'), {
    overrides: null,
    extra: 1,
  });
  assert.strictEqual(extraBodyField.status, 400);
  assert.strictEqual(extraBodyField.json.error.code, 'invalid_request');

  const afterFailures = await api('GET', `/api/connections/${connection.id}/models`);
  assert.strictEqual(afterFailures.json.models[0].overrides, null);
  assert.strictEqual(afterFailures.json.models[0].descriptor.source, 'discovered');

  const unknownModel = await api('PATCH', modelPath(connection.id, 'no/such-model'), {
    overrides: { image: { generate: false } },
  });
  assert.strictEqual(unknownModel.status, 404);
  assert.strictEqual(unknownModel.json.error.code, 'not_found');

  const unknownModelReset = await api('POST', modelPath(connection.id, 'no/such-model', '/reset'));
  assert.strictEqual(unknownModelReset.status, 404);
  assert.strictEqual(unknownModelReset.json.error.code, 'not_found');

  const unknownConnection = await api('PATCH', modelPath('con_missing', 'org/model-a'), {
    overrides: { image: { generate: false } },
  });
  assert.strictEqual(unknownConnection.status, 404);
  assert.strictEqual(unknownConnection.json.error.code, 'not_found');

  const unknownList = await api('GET', '/api/connections/con_missing/models');
  assert.strictEqual(unknownList.status, 404);
  assert.strictEqual(unknownList.json.error.code, 'not_found');

  const unknownTest = await api('POST', '/api/connections/con_missing/test');
  assert.strictEqual(unknownTest.status, 404);
  assert.strictEqual(unknownTest.json.error.code, 'not_found');

  const unknownSync = await api('POST', '/api/connections/con_missing/sync');
  assert.strictEqual(unknownSync.status, 404);
  assert.strictEqual(unknownSync.json.error.code, 'not_found');
});

test('connection test failures return ok:false without throwing and redact secrets', async () => {
  const connection = await createOpenAiConnection();

  state.testThrows = new Error(`request failed for ${SECRET}`);
  const thrown = await api('POST', `/api/connections/${connection.id}/test`);
  assert.strictEqual(thrown.status, 200);
  assert.strictEqual(thrown.json.result.ok, false);
  assert.strictEqual(thrown.json.result.code, 'connection_failed');
  assert.strictEqual(typeof thrown.json.result.message, 'string');
  assert.strictEqual(thrown.text.includes(SECRET), false);
  assert.ok(thrown.json.result.message.includes('[REDACTED]'));

  state.testThrows = null;
  state.testResult = {
    ok: false,
    code: 'provider_auth',
    message: `Provider rejected ${SECRET}`,
  };
  const returnedFailure = await api('POST', `/api/connections/${connection.id}/test`);
  assert.strictEqual(returnedFailure.status, 200);
  assert.strictEqual(returnedFailure.json.result.ok, false);
  assert.strictEqual(returnedFailure.json.result.code, 'provider_auth');
  assert.strictEqual(returnedFailure.text.includes(SECRET), false);
  assert.ok(returnedFailure.json.result.message.includes('[REDACTED]'));

  state.testThrows = new ApiError(502, 'provider_timeout', `Timed out contacting ${SECRET}`);
  const apiFailure = await api('POST', `/api/connections/${connection.id}/test`);
  assert.strictEqual(apiFailure.status, 200);
  assert.strictEqual(apiFailure.json.result.ok, false);
  assert.strictEqual(apiFailure.json.result.code, 'provider_timeout');
  assert.strictEqual(apiFailure.text.includes(SECRET), false);
});

test('sync failure leaves existing models and lastSyncAt unchanged', async () => {
  const connection = await createOpenAiConnection();
  const first = await api('POST', `/api/connections/${connection.id}/sync`);
  assert.strictEqual(first.status, 200);
  const syncedAt = first.json.lastSyncAt;
  const syncedModels = first.json.models;
  await api('PATCH', modelPath(connection.id, 'org/model-a'), {
    overrides: { image: { aspectRatios: ['4:5'] } },
  });

  state.discoverThrows = new ApiError(502, 'provider_error', `Upstream rejected ${SECRET}`);
  const failed = await api('POST', `/api/connections/${connection.id}/sync`);
  assert.strictEqual(failed.status, 502);
  assert.strictEqual(failed.json.error.code, 'provider_error');
  assert.strictEqual(failed.text.includes(SECRET), false);

  const after = await api('GET', `/api/connections/${connection.id}/models`);
  assert.strictEqual(after.status, 200);
  assert.strictEqual(after.json.models.length, 2);
  assert.equal(after.json.models[0].modelId, syncedModels[0].modelId);
  assert.deepEqual(after.json.models[0].overrides, { image: { aspectRatios: ['4:5'] } });
  assert.equal(after.json.models[1].modelId, syncedModels[1].modelId);
  const conn = await api('GET', `/api/connections/${connection.id}`);
  assert.strictEqual(conn.json.connection.lastSyncAt, syncedAt);

  // A brand new connection that fails its first sync keeps no models and no lastSyncAt.
  const fresh = await createOpenAiConnection('Fresh');
  const freshFailed = await api('POST', `/api/connections/${fresh.id}/sync`);
  assert.strictEqual(freshFailed.status, 502);
  assert.strictEqual(freshFailed.json.error.code, 'provider_error');
  const freshModels = await api('GET', `/api/connections/${fresh.id}/models`);
  assert.deepEqual(freshModels.json.models, []);
  const freshConn = await api('GET', `/api/connections/${fresh.id}`);
  assert.strictEqual(freshConn.json.connection.lastSyncAt, null);
});

test('meta, changelog, and settings routes respond with the expected shapes', async () => {
  const meta = await api('GET', '/api/meta');
  assert.strictEqual(meta.status, 200);
  assert.strictEqual(meta.json.version, '0.2.0');
  assert.strictEqual(typeof meta.json.node, 'string');
  assert.ok(meta.json.node.length > 0);
  assert.strictEqual(meta.json.platform, process.platform);
  assert.strictEqual(typeof meta.json.ffmpeg, 'boolean');
  assert.strictEqual(meta.json.dataDir, config.dataDir);
  assert.strictEqual(meta.json.host, config.host);
  assert.strictEqual(meta.json.port, config.port);
  assert.strictEqual(meta.json.authRequired, config.authRequired);
  assert.strictEqual(meta.json.demoAvailable, true);

  const changelog = await api('GET', '/api/changelog');
  assert.strictEqual(changelog.status, 200);
  assert.ok(Array.isArray(changelog.json.releases));
  assert.ok(changelog.json.releases.length >= 1);
  const release = changelog.json.releases[0];
  assert.strictEqual(release.version, '0.2.0');
  assert.match(release.date, /^\d{4}-\d{2}-\d{2}$/);
  assert.strictEqual(typeof release.title, 'string');
  assert.ok(release.title.length > 0);
  assert.ok(Array.isArray(release.items));
  assert.ok(release.items.length > 0);
  for (const item of release.items) {
    assert.strictEqual(typeof item, 'string');
    assert.ok(item.length > 0);
  }

  const defaults = await api('GET', '/api/settings');
  assert.strictEqual(defaults.status, 200);
  assert.deepEqual(defaults.json, {
    settings: { preferLocal: true, favoriteModels: [], workspaceTargets: {} },
  });
  const updated = await api('PUT', '/api/settings', {
    preferLocal: false,
    favoriteModels: ['con_1::model_写真'],
    workspaceTargets: {
      image: { mode: 'pinned', connectionId: 'con_1', modelId: 'model_写真' },
    },
  });
  assert.strictEqual(updated.status, 200);
  assert.deepEqual(updated.json.settings.favoriteModels, ['con_1::model_写真']);
  assert.deepEqual((await api('GET', '/api/settings')).json.settings, updated.json.settings);
});
