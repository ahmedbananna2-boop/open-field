import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { createApp } from '../../server/app.ts';
import { loadConfig } from '../../server/config.ts';
import { openDatabase, type Db } from '../../server/db.ts';
import { createEventHub } from '../../server/events.ts';

let server: Server;
let db: Db;
let tempDir = '';
let baseUrl = '';

before(async () => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'open-field-health-'));
  const staticDir = path.join(tempDir, 'dist');
  mkdirSync(staticDir, { recursive: true });
  writeFileSync(path.join(staticDir, 'index.html'), '<!doctype html><title>Open Field</title>');
  const config = {
    ...loadConfig({ OPENFIELD_DATA_DIR: path.join(tempDir, 'data'), PORT: '0' }, []),
    staticDir,
  };
  db = openDatabase(path.join(config.dataDir, 'open-field.db'));
  const events = createEventHub();
  server = createServer(createApp({ config, db, events }));
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const { port } = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${port}`;
});

after(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => {
    server.close(() => resolve());
  });
  db.close();
  rmSync(tempDir, { recursive: true, force: true });
});

test('GET /api/health returns service health', async () => {
  const res = await fetch(`${baseUrl}/api/health`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type') ?? '', /^application\/json/);
  assert.deepEqual(await res.json(), { ok: true, version: '0.2.0', demo: false });
});

test('unknown API route returns a JSON not_found error', async () => {
  const res = await fetch(`${baseUrl}/api/nope`);
  assert.equal(res.status, 404);
  assert.match(res.headers.get('content-type') ?? '', /^application\/json/);
  const body = (await res.json()) as { error: { code: string; message: string } };
  assert.equal(body.error.code, 'not_found');
  assert.equal(body.error.message, 'Not found');
});
