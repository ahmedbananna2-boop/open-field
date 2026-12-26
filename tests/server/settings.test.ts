import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { createApp } from '../../server/app.ts';
import { loadConfig } from '../../server/config.ts';
import { openDatabase, type Db } from '../../server/db.ts';
import { createEventHub } from '../../server/events.ts';
import { getSettings } from '../../server/stores/settings.ts';

let server: Server;
let db: Db;
let tempDir = '';
let baseUrl = '';

beforeEach(async () => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'open-field-settings-'));
  const dataDir = path.join(tempDir, 'data');
  const staticDir = path.join(tempDir, 'dist');
  mkdirSync(staticDir, { recursive: true });
  writeFileSync(path.join(staticDir, 'index.html'), '<!doctype html><title>Open Field</title>');
  const config = {
    ...loadConfig({ OPENFIELD_DATA_DIR: dataDir, PORT: '0' }, []),
    staticDir,
  };
  db = openDatabase(path.join(config.dataDir, 'open-field.db'));
  server = createServer(createApp({ config, db, events: createEventHub() }));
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

const DEFAULTS = {
  preferLocal: true,
  favoriteModels: [],
  workspaceTargets: {},
};

const VALID = {
  preferLocal: false,
  favoriteModels: ['con_1::模型-写真', 'con_2::Étude-🎬', 'con_3::photo'],
  workspaceTargets: {
    image: { mode: 'pinned', connectionId: 'con_1', modelId: '模型-写真' },
    video: { mode: 'auto' },
  },
};

test('settings default to local-first with no favorites or workspace targets', async () => {
  const result = await api('GET', '/api/settings');
  assert.strictEqual(result.status, 200);
  assert.deepEqual(result.json, { settings: DEFAULTS });
  assert.deepEqual(getSettings(db), DEFAULTS);
  // A fresh copy is returned each time so callers cannot mutate the defaults.
  const first = getSettings(db);
  first.favoriteModels.push('con_x::model_y');
  first.workspaceTargets.image = { mode: 'auto' };
  assert.deepEqual(getSettings(db), DEFAULTS);
});

test('PUT settings round-trips Unicode, dedupes favorites in order, and replaces atomically', async () => {
  const input = {
    ...VALID,
    favoriteModels: [
      'con_1::模型-写真',
      'con_2::Étude-🎬',
      'con_1::模型-写真',
      'con_3::photo',
      'con_2::Étude-🎬',
    ],
  };
  const put = await api('PUT', '/api/settings', input);
  assert.strictEqual(put.status, 200);
  assert.deepEqual(put.json.settings, VALID);
  assert.deepEqual(getSettings(db), VALID);

  const fetched = await api('GET', '/api/settings');
  assert.deepEqual(fetched.json.settings, VALID);

  const replaced = await api('PUT', '/api/settings', DEFAULTS);
  assert.strictEqual(replaced.status, 200);
  assert.deepEqual(replaced.json.settings, DEFAULTS);
  assert.deepEqual((await api('GET', '/api/settings')).json.settings, DEFAULTS);
});

test('PUT settings rejects extra keys, bad favorite types, and missing fields without changing stored settings', async () => {
  const initial = await api('PUT', '/api/settings', VALID);
  assert.strictEqual(initial.status, 200);

  const badBodies: unknown[] = [
    { ...VALID, extra: true },
    { ...VALID, favoriteModels: 'con_1::a' },
    { ...VALID, favoriteModels: [1] },
    { ...VALID, favoriteModels: [''] },
    { ...VALID, preferLocal: 'yes' },
    { favoriteModels: [], workspaceTargets: {} },
    { ...VALID, workspaceTargets: { image: { mode: 'pinned', connectionId: 'con_1' } } },
    { ...VALID, workspaceTargets: { image: { mode: 'pinned', connectionId: '', modelId: 'm' } } },
    { ...VALID, workspaceTargets: { image: { mode: 'magic' } } },
    { ...VALID, workspaceTargets: { audio: { mode: 'auto' } } },
    { ...VALID, workspaceTargets: [] },
  ];

  for (const body of badBodies) {
    const result = await api('PUT', '/api/settings', body);
    assert.strictEqual(result.status, 400, JSON.stringify(body));
    assert.strictEqual(result.json.error.code, 'invalid_request', JSON.stringify(body));
  }

  // Rejected writes leave the previously stored settings untouched.
  assert.deepEqual((await api('GET', '/api/settings')).json.settings, VALID);
});
