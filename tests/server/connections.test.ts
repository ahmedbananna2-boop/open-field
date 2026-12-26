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
import { createEventHub, type EventHub, type ServerEvent } from '../../server/events.ts';

let server: Server;
let db: Db;
let events: EventHub;
let tempDir = '';
let baseUrl = '';

beforeEach(async () => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'open-field-connections-'));
  const dataDir = path.join(tempDir, 'data');
  const staticDir = path.join(tempDir, 'dist');
  mkdirSync(staticDir, { recursive: true });
  writeFileSync(path.join(staticDir, 'index.html'), '<!doctype html><title>Open Field</title>');
  const config = {
    ...loadConfig({ OPENFIELD_DATA_DIR: dataDir, PORT: '0' }, []),
    staticDir,
  };
  db = openDatabase(path.join(config.dataDir, 'open-field.db'));
  events = createEventHub();
  server = createServer(createApp({ config, db, events }));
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

function errorCode(result: { json: any }): string | undefined {
  return result.json?.error?.code;
}

test('creating a demo connection with empty fields applies demo defaults and never exposes apiKey', async () => {
  const result = await api('POST', '/api/connections', { adapter: 'demo' });
  assert.strictEqual(result.status, 201);
  const connection = result.json.connection;
  assert.strictEqual(connection.adapter, 'demo');
  assert.strictEqual(connection.name, 'Demo');
  assert.strictEqual(connection.baseUrl, 'demo://local');
  assert.strictEqual(connection.hasKey, false);
  assert.strictEqual(connection.keyLast4, null);
  assert.strictEqual(connection.concurrency, 1);
  assert.strictEqual(connection.routingPriority, 100);
  assert.strictEqual(connection.enabled, true);
  assert.deepEqual(connection.headers, {});
  assert.strictEqual(connection.lastSyncAt, null);
  assert.strictEqual('apiKey' in connection, false);
  assert.strictEqual(result.text.includes('apiKey'), false);
});

test('creating an OpenRouter connection exposes only hasKey and keyLast4 while storing the key', async () => {
  const result = await api('POST', '/api/connections', {
    adapter: 'openrouter',
    apiKey: 'sk-or-topsecret',
  });
  assert.strictEqual(result.status, 201);
  const connection = result.json.connection;
  assert.strictEqual(connection.name, 'OpenRouter');
  assert.strictEqual(connection.baseUrl, 'https://openrouter.ai/api/v1');
  assert.strictEqual(connection.hasKey, true);
  assert.strictEqual(connection.keyLast4, 'cret');
  assert.strictEqual(connection.concurrency, 2);
  assert.strictEqual(result.text.includes('sk-or-topsecret'), false);
  assert.strictEqual('apiKey' in connection, false);

  const row = db.get<{ api_key: string }>('SELECT api_key FROM connections WHERE id = ?', connection.id);
  assert.strictEqual(row?.api_key, 'sk-or-topsecret');

  const fetched = await api('GET', `/api/connections/${connection.id}`);
  assert.strictEqual(fetched.status, 200);
  assert.strictEqual(fetched.json.connection.hasKey, true);
  assert.strictEqual(fetched.json.connection.keyLast4, 'cret');
  assert.strictEqual(fetched.text.includes('sk-or-topsecret'), false);
});

test('invalid base URLs are rejected with invalid_request', async () => {
  for (const badUrl of ['ftp://x', 'http://u:p@host/v1', 'not a url']) {
    const result = await api('POST', '/api/connections', { adapter: 'openai', baseUrl: badUrl });
    assert.strictEqual(result.status, 400, badUrl);
    assert.strictEqual(errorCode(result), 'invalid_request');
  }
  const missing = await api('POST', '/api/connections', { adapter: 'openai' });
  assert.strictEqual(missing.status, 400);
  assert.strictEqual(errorCode(missing), 'invalid_request');
});

test('PATCH name keeps the key, PATCH apiKey:null clears it', async () => {
  const created = await api('POST', '/api/connections', {
    adapter: 'openrouter',
    apiKey: 'sk-or-topsecret',
  });
  const id = created.json.connection.id;

  const renamed = await api('PATCH', `/api/connections/${id}`, { name: 'Renamed' });
  assert.strictEqual(renamed.status, 200);
  assert.strictEqual(renamed.json.connection.name, 'Renamed');
  assert.strictEqual(renamed.json.connection.hasKey, true);
  assert.strictEqual(renamed.json.connection.keyLast4, 'cret');

  const cleared = await api('PATCH', `/api/connections/${id}`, { apiKey: null });
  assert.strictEqual(cleared.status, 200);
  assert.strictEqual(cleared.json.connection.hasKey, false);
  assert.strictEqual(cleared.json.connection.keyLast4, null);
  const row = db.get<{ api_key: string | null }>('SELECT api_key FROM connections WHERE id = ?', id);
  assert.strictEqual(row?.api_key, null);
});

test('changing baseUrl removes synced models and resets lastSyncAt', async () => {
  const created = await api('POST', '/api/connections', { adapter: 'openrouter', apiKey: 'sk-or-topsecret' });
  const id = created.json.connection.id;
  const oldSync = '2026-12-26T00:00:00.000Z';
  db.run('UPDATE connections SET last_sync_at = ? WHERE id = ?', oldSync, id);
  db.run(
    `INSERT INTO models (connection_id, model_id, descriptor_json, updated_at)
     VALUES (?, ?, ?, ?)`,
    id,
    'fake/model',
    JSON.stringify({ modelId: 'fake/model' }),
    oldSync,
  );

  const updated = await api('PATCH', `/api/connections/${id}`, { baseUrl: 'https://example.com/api/v1' });
  assert.strictEqual(updated.status, 200);
  assert.strictEqual(updated.json.connection.baseUrl, 'https://example.com/api/v1');
  assert.strictEqual(updated.json.connection.lastSyncAt, null);
  const models = db.all('SELECT * FROM models WHERE connection_id = ?', id);
  assert.strictEqual(models.length, 0);
});

test('changing adapter to demo forces demo URL, clears the key, and resets models', async () => {
  const created = await api('POST', '/api/connections', { adapter: 'openrouter', apiKey: 'sk-or-topsecret' });
  const id = created.json.connection.id;
  db.run(
    `INSERT INTO models (connection_id, model_id, descriptor_json, updated_at)
     VALUES (?, ?, ?, ?)`,
    id,
    'fake/model',
    '{}',
    '2026-12-26T00:00:00.000Z',
  );
  const updated = await api('PATCH', `/api/connections/${id}`, { adapter: 'demo' });
  assert.strictEqual(updated.status, 200);
  assert.strictEqual(updated.json.connection.adapter, 'demo');
  assert.strictEqual(updated.json.connection.baseUrl, 'demo://local');
  assert.strictEqual(updated.json.connection.hasKey, false);
  assert.strictEqual(updated.json.connection.concurrency, 1);
  assert.strictEqual(updated.json.connection.lastSyncAt, null);
  assert.strictEqual(db.all('SELECT * FROM models WHERE connection_id = ?', id).length, 0);
});

test('custom headers round-trip and can be cleared', async () => {
  const created = await api('POST', '/api/connections', {
    adapter: 'openai',
    baseUrl: 'http://localhost:1234/v1',
    headers: { 'X-Api-Key': 'abc' },
  });
  assert.strictEqual(created.status, 201);
  assert.deepEqual(created.json.connection.headers, { 'X-Api-Key': 'abc' });
  const id = created.json.connection.id;

  const patched = await api('PATCH', `/api/connections/${id}`, { headers: { 'X-Other': 'two' } });
  assert.strictEqual(patched.status, 200);
  assert.deepEqual(patched.json.connection.headers, { 'X-Other': 'two' });

  const cleared = await api('PATCH', `/api/connections/${id}`, { headers: null });
  assert.strictEqual(cleared.status, 200);
  assert.deepEqual(cleared.json.connection.headers, {});
});

test('invalid header names/values and limits reject without partial update', async () => {
  const created = await api('POST', '/api/connections', {
    adapter: 'openai',
    baseUrl: 'http://localhost:1234/v1',
    name: 'Original',
    headers: { 'X-Api-Key': 'abc' },
    routingPriority: 50,
    concurrency: 2,
  });
  assert.strictEqual(created.status, 201);
  const id = created.json.connection.id;

  const forbidden = ['Authorization', 'Host', 'Content-Length', 'Transfer-Encoding', 'Connection', 'Upgrade', 'authorization'];
  for (const name of forbidden) {
    const result = await api('PATCH', `/api/connections/${id}`, { headers: { [name]: 'x' } });
    assert.strictEqual(result.status, 400, name);
    assert.strictEqual(errorCode(result), 'invalid_request', name);
  }

  const invalidHeaders: unknown[] = [
    { 'X-Test': 'line1\nline2' },
    { 'X-Test': 'line1\rline2' },
    Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`X-H${i}`, 'v'])),
    { 'Bad Name': 'v' },
    { 'X:Y': 'v' },
    { '': 'v' },
    { 'X-Test': 5 },
    ['X-Array'],
  ];
  for (const headers of invalidHeaders) {
    const result = await api('PATCH', `/api/connections/${id}`, { headers });
    assert.strictEqual(result.status, 400, JSON.stringify(headers));
    assert.strictEqual(errorCode(result), 'invalid_request');
  }

  const invalidPatches: Array<Record<string, unknown>> = [
    { name: '' },
    { name: '   ' },
    { name: 'x'.repeat(81) },
    { routingPriority: -1 },
    { routingPriority: 10000 },
    { routingPriority: 1.5 },
    { routingPriority: '100' },
    { concurrency: 0 },
    { concurrency: 5 },
    { concurrency: 1.5 },
    { concurrency: '2' },
  ];
  for (const patch of invalidPatches) {
    const result = await api('PATCH', `/api/connections/${id}`, { name: 'Should not apply', ...patch });
    assert.strictEqual(result.status, 400, JSON.stringify(patch));
    assert.strictEqual(errorCode(result), 'invalid_request');
  }

  // Rejected PATCHes must not have changed anything.
  const fetched = await api('GET', `/api/connections/${id}`);
  assert.strictEqual(fetched.json.connection.name, 'Original');
  assert.deepEqual(fetched.json.connection.headers, { 'X-Api-Key': 'abc' });
  assert.strictEqual(fetched.json.connection.routingPriority, 50);
  assert.strictEqual(fetched.json.connection.concurrency, 2);

  // POST rejects the same invalid fields.
  const badPost = await api('POST', '/api/connections', {
    adapter: 'openai',
    baseUrl: 'http://localhost:1234/v1',
    concurrency: 5,
  });
  assert.strictEqual(badPost.status, 400);
  assert.strictEqual(errorCode(badPost), 'invalid_request');
});

test('emoji and Unicode names round-trip unchanged', async () => {
  const created = await api('POST', '/api/connections', { adapter: 'demo', name: 'Étude 写真' });
  assert.strictEqual(created.status, 201);
  assert.strictEqual(created.json.connection.name, 'Étude 写真');
  const fetched = await api('GET', `/api/connections/${created.json.connection.id}`);
  assert.strictEqual(fetched.json.connection.name, 'Étude 写真');
});

test('DELETE with an active job returns connection_busy and succeeds after the job completes', async () => {
  const created = await api('POST', '/api/connections', { adapter: 'openai', baseUrl: 'http://localhost:1234/v1' });
  const id = created.json.connection.id;
  const now = new Date().toISOString();
  db.run(
    `INSERT INTO generations
       (id, kind, status, target_mode, connection_id, model_id, intent_json, prompt, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    'gen_busy',
    'image',
    'running',
    'pinned',
    id,
    'model-1',
    '{}',
    'test',
    now,
  );
  db.run(
    `INSERT INTO jobs (id, generation_id, connection_id, state, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    'job_busy',
    'gen_busy',
    id,
    'submitting',
    now,
    now,
  );

  const busy = await api('DELETE', `/api/connections/${id}`);
  assert.strictEqual(busy.status, 409);
  assert.strictEqual(errorCode(busy), 'connection_busy');

  db.run(`UPDATE jobs SET state = 'completed' WHERE id = 'job_busy'`);
  const deleted = await api('DELETE', `/api/connections/${id}`);
  assert.strictEqual(deleted.status, 204);
  assert.strictEqual(deleted.text, '');

  const fetched = await api('GET', `/api/connections/${id}`);
  assert.strictEqual(fetched.status, 404);
  assert.strictEqual(errorCode(fetched), 'not_found');
});

test('GET /api/connections sorts by routing priority then creation time and publishes events', async () => {
  const seen: ServerEvent[] = [];
  events.subscribe((event) => seen.push(event));
  const first = await api('POST', '/api/connections', {
    adapter: 'openai',
    baseUrl: 'http://localhost:1234/v1',
    name: 'Late',
    routingPriority: 200,
  });
  const second = await api('POST', '/api/connections', {
    adapter: 'openai',
    baseUrl: 'http://localhost:1234/v1',
    name: 'Early',
    routingPriority: 10,
  });
  const list = await api('GET', '/api/connections');
  assert.strictEqual(list.status, 200);
  assert.deepEqual(
    list.json.connections.map((c: { name: string }) => c.name),
    ['Early', 'Late'],
  );
  const patch = await api('PATCH', `/api/connections/${first.json.connection.id}`, { name: 'Renamed Late' });
  assert.strictEqual(patch.status, 200);
  const id = second.json.connection.id;
  const del = await api('DELETE', `/api/connections/${id}`);
  assert.strictEqual(del.status, 204);

  assert.deepEqual(
    seen.map((event) => event.type),
    ['connection.updated', 'connection.updated', 'connection.updated', 'connection.updated'],
  );
  assert.strictEqual((seen[0] as { connectionId: string }).connectionId, first.json.connection.id);
  assert.strictEqual((seen[3] as { connectionId: string }).connectionId, id);
});

test('unknown connection routes return 404 not_found', async () => {
  for (const [method, route, body] of [
    ['GET', '/api/connections/con_missing', undefined],
    ['PATCH', '/api/connections/con_missing', { name: 'x' }],
    ['DELETE', '/api/connections/con_missing', undefined],
  ] as const) {
    const result = await api(method, route, body);
    assert.strictEqual(result.status, 404, `${method} ${route}`);
    assert.strictEqual(errorCode(result), 'not_found');
  }
});
