import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request as httpRequest, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createApp } from '../../server/app.ts';
import { loadConfig } from '../../server/config.ts';
import { openDatabase, type Db } from '../../server/db.ts';
import { createEventHub, writeSse, type ServerEvent } from '../../server/events.ts';

interface SseClient {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  text: () => string;
  waitFor: (pattern: string | RegExp, timeoutMs?: number) => Promise<void>;
  close: () => void;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitUntil(check: () => boolean, message: string, timeoutMs = 2000): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error(`Timed out: ${message}`);
    }
    await delay(10);
  }
}

function connectSse(port: number, requestPath: string): Promise<SseClient> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, path: requestPath }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => {
        text += chunk;
      });
      let closed = false;
      resolve({
        status: res.statusCode ?? 0,
        headers: res.headers,
        text: () => text,
        waitFor: async (pattern, timeoutMs = 2000) => {
          const start = Date.now();
          while (!closed) {
            const current = text;
            const matched =
              typeof pattern === 'string' ? current.includes(pattern) : pattern.test(current);
            if (matched) {
              return;
            }
            if (Date.now() - start > timeoutMs) {
              throw new Error(`Timed out waiting for ${String(pattern)}; received: ${JSON.stringify(current)}`);
            }
            await delay(10);
          }
          throw new Error('Stream closed while waiting');
        },
        close: () => {
          closed = true;
          res.destroy();
          req.destroy();
        },
      });
    });
    req.on('error', (error: NodeJS.ErrnoException) => {
      if (error.code !== 'ECONNRESET') {
        reject(error);
      }
    });
    req.end();
  });
}

function header(client: { headers: Record<string, string | string[] | undefined> }, name: string): string {
  const value = client.headers[name.toLowerCase()];
  return Array.isArray(value) ? value.join(', ') : (value ?? '');
}

function heartbeatCount(text: string): number {
  return text.match(/: heartbeat\n\n/g)?.length ?? 0;
}

test('event hub delivers to all subscribers until unsubscribed and isolates failures', () => {
  const hub = createEventHub();
  const first: ServerEvent[] = [];
  const second: ServerEvent[] = [];
  const received = (event: ServerEvent) => first.push(event);

  const unsubscribeFirst = hub.subscribe(received);
  const unsubscribeSecond = hub.subscribe((event) => second.push(event));
  hub.subscribe(() => {
    throw new Error('subscriber exploded');
  });

  const events: ServerEvent[] = [
    { type: 'generation.updated', generationId: 'gen_1' },
    { type: 'asset.created', assetId: 'ast_1' },
    { type: 'asset.deleted', assetId: 'ast_2' },
    { type: 'connection.updated', connectionId: 'con_1' },
  ];
  for (const event of events) {
    hub.publish(event);
  }

  assert.deepEqual(first, events);
  assert.deepEqual(second, events);
  assert.equal(hub.subscriberCount(), 3);

  unsubscribeFirst();
  unsubscribeFirst();
  assert.equal(hub.subscriberCount(), 2);
  hub.publish({ type: 'asset.deleted', assetId: 'ast_3' });
  assert.equal(first.length, events.length);
  assert.equal(second.length, events.length + 1);

  unsubscribeSecond();
  assert.equal(hub.subscriberCount(), 1);
});

test('writeSse streams an initial heartbeat, event frames, heartbeats, and unsubscribes on close', async () => {
  const hub = createEventHub();
  const server: Server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname === '/events') {
      writeSse(res, hub, 25);
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const port = (server.address() as AddressInfo).port;

  try {
    const client = await connectSse(port, '/events');
    try {
      assert.equal(client.status, 200);
      assert.equal(header(client, 'content-type'), 'text/event-stream');
      assert.match(header(client, 'cache-control'), /no-cache/);
      assert.equal(header(client, 'connection'), 'keep-alive');
      assert.equal(header(client, 'x-accel-buffering'), 'no');
      assert.equal(header(client, 'x-content-type-options'), 'nosniff');

      await client.waitFor(': heartbeat\n\n');
      assert.equal(hub.subscriberCount(), 1);

      hub.publish({ type: 'generation.updated', generationId: 'gen_123' });
      const frame =
        'event: generation.updated\ndata: {"type":"generation.updated","generationId":"gen_123"}\n\n';
      await client.waitFor(frame);
      assert.ok(client.text().indexOf(': heartbeat\n\n') < client.text().indexOf(frame));

      hub.publish({ type: 'asset.created', assetId: 'ast_9' });
      await client.waitFor('event: asset.created\ndata: {"type":"asset.created","assetId":"ast_9"}\n\n');

      hub.publish({ type: 'connection.updated', connectionId: 'con_2' });
      await client.waitFor(
        'event: connection.updated\ndata: {"type":"connection.updated","connectionId":"con_2"}\n\n',
      );

      await waitUntil(() => heartbeatCount(client.text()) >= 2, 'second heartbeat');
    } finally {
      client.close();
    }

    await waitUntil(() => hub.subscriberCount() === 0, 'subscriber removal after close');
    hub.publish({ type: 'generation.updated', generationId: 'gen_after_close' });
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('GET /api/events through the app streams SSE and publishes events', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'open-field-events-'));
  const dataDir = path.join(dir, 'data');
  const staticDir = path.join(dir, 'dist');
  mkdirSync(staticDir, { recursive: true });
  writeFileSync(path.join(staticDir, 'index.html'), '<!doctype html><title>Open Field</title>');
  const config = { ...loadConfig({ OPENFIELD_DATA_DIR: dataDir, PORT: '0' }, []), staticDir };
  const db: Db = openDatabase(path.join(dataDir, 'open-field.db'));
  const hub = createEventHub();
  const app = createApp({ config, db, events: hub });
  const server = createServer(app);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const port = (server.address() as AddressInfo).port;

  try {
    const client = await connectSse(port, '/api/events');
    try {
      assert.equal(client.status, 200);
      assert.equal(header(client, 'content-type'), 'text/event-stream');
      assert.equal(header(client, 'cache-control'), 'no-cache');
      assert.equal(header(client, 'x-accel-buffering'), 'no');
      assert.equal(header(client, 'access-control-allow-origin'), '');

      await client.waitFor(': heartbeat\n\n');
      await waitUntil(() => hub.subscriberCount() === 1, 'subscriber registered');

      hub.publish({ type: 'generation.updated', generationId: 'gen_app_1' });
      await client.waitFor(
        'event: generation.updated\ndata: {"type":"generation.updated","generationId":"gen_app_1"}\n\n',
      );

      hub.publish({ type: 'asset.created', assetId: 'ast_app_1' });
      await client.waitFor(
        'event: asset.created\ndata: {"type":"asset.created","assetId":"ast_app_1"}\n\n',
      );
    } finally {
      client.close();
    }

    await waitUntil(() => hub.subscriberCount() === 0, 'subscriber removed after client close');
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
