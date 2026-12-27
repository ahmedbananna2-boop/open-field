import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request as httpRequest, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, test } from 'node:test';
import { ApiError } from '../../shared/errors.ts';
import { createApp } from '../../server/app.ts';
import { loadConfig, type Config } from '../../server/config.ts';
import { openDatabase, type Db } from '../../server/db.ts';
import { createEventHub, type EventHub } from '../../server/events.ts';
import { readJsonBody, requestSecrets, sendApiError, sendJson } from '../../server/lib/http.ts';
import { createRouter, type RouteHandler } from '../../server/lib/router.ts';

interface TestServer {
  port: number;
  server: Server;
  close: () => Promise<void>;
}

const cleanups: Array<() => Promise<void> | void> = [];
const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'open-field-http-'));
  tempDirs.push(dir);
  return dir;
}

function makeConfig(overrides: Partial<Config> = {}): Config {
  const dir = makeTempDir();
  const staticDir = path.join(dir, 'dist');
  mkdirSync(path.join(staticDir, 'assets'), { recursive: true });
  writeFileSync(path.join(staticDir, 'index.html'), '<!doctype html><title>Open Field</title>');
  const config = loadConfig({ OPENFIELD_DATA_DIR: path.join(dir, 'data'), PORT: '0' }, []);
  return { ...config, staticDir, ...overrides };
}

async function listen(server: Server): Promise<TestServer> {
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const { port } = server.address() as AddressInfo;
  return {
    port,
    server,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

async function bootApp(
  config: Config,
  options: { logger?: Pick<Console, 'info' | 'warn' | 'error'> } = {},
): Promise<{ port: number; db: Db; events: EventHub; close: () => Promise<void> }> {
  const db = openDatabase(path.join(config.dataDir, 'open-field.db'));
  const events = createEventHub();
  const app = createApp({ config, db, events, logger: options.logger });
  const testServer = await listen(createServer(app));
  const close = async () => {
    await testServer.close();
    db.close();
  };
  cleanups.push(close);
  return { port: testServer.port, db, events, close };
}

afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()?.();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

interface RawResult {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

function rawRequest(
  port: number,
  requestPath: string,
  options: { method?: string; headers?: Record<string, string>; body?: string } = {},
): Promise<RawResult> {
  return new Promise((resolve, reject) => {
    const body = options.body;
    const headers: Record<string, string> = { ...options.headers };
    if (body !== undefined && headers['Content-Length'] === undefined && headers['content-length'] === undefined) {
      headers['Content-Length'] = String(Buffer.byteLength(body));
    }
    const req = httpRequest(
      { host: '127.0.0.1', port, path: requestPath, method: options.method ?? 'GET', headers },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      },
    );
    req.on('error', reject);
    req.end(body);
  });
}

function openStream(
  port: number,
  requestPath: string,
  headers: Record<string, string> = {},
): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; res: IncomingMessage; req: ReturnType<typeof httpRequest> }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, path: requestPath, headers }, (res) => {
      resolve({ status: res.statusCode ?? 0, headers: res.headers, res, req });
    });
    req.on('error', (error) => {
      // Destroying an SSE request intentionally can surface a socket error; callers ignore it.
      if ((error as NodeJS.ErrnoException).code !== 'ECONNRESET') {
        reject(error);
      }
    });
    req.end();
  });
}

function header(result: RawResult | { headers: Record<string, string | string[] | undefined> }, name: string): string {
  const value = result.headers[name.toLowerCase()];
  return Array.isArray(value) ? value.join(', ') : (value ?? '');
}

function rawSocketStatus(port: number, requestText: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const socket = connect(port, '127.0.0.1', () => {
      socket.write(requestText);
    });
    let response = '';
    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => {
      response += chunk;
    });
    socket.on('end', () => {
      const match = /^HTTP\/\d\.\d (\d{3})/.exec(response);
      if (match?.[1]) {
        resolve(Number(match[1]));
      } else {
        reject(new Error(`Unexpected raw response: ${JSON.stringify(response)}`));
      }
    });
    socket.on('error', reject);
  });
}

function parseError(body: string): { code: string; message: string; details?: unknown } {
  const parsed = JSON.parse(body) as { error: { code: string; message: string; details?: unknown } };
  return parsed.error;
}

test('loopback app: health works without auth and sends no CORS headers', async () => {
  const { port } = await bootApp(makeConfig());
  const res = await fetch(`http://127.0.0.1:${port}/api/health`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type') ?? '', /^application\/json/);
  assert.equal(res.headers.get('access-control-allow-origin'), null);
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.deepEqual(await res.json(), { ok: true, version: '0.1.1', demo: false });
});

test('loopback app: rejects non-loopback Host headers and allows loopback spellings', async () => {
  const { port } = await bootApp(makeConfig());

  const evil = await rawRequest(port, '/api/health', { headers: { Host: 'evil.example:4780' } });
  assert.equal(evil.status, 403);
  assert.match(header(evil, 'content-type'), /^application\/json/);
  assert.equal(parseError(evil.body).code, 'unauthorized');

  const subdomain = await rawRequest(port, '/api/health', { headers: { Host: '127.0.0.1.evil.example:4780' } });
  assert.equal(subdomain.status, 403);
  assert.equal(parseError(subdomain.body).code, 'unauthorized');

  const localhost = await rawRequest(port, '/api/health', { headers: { Host: 'localhost:4780' } });
  assert.equal(localhost.status, 200);
  assert.deepEqual(JSON.parse(localhost.body), { ok: true, version: '0.1.1', demo: false });

  const ipv6 = await rawRequest(port, '/api/health', { headers: { Host: '[::1]:4780' } });
  assert.equal(ipv6.status, 200);

  const loopbackIp = await rawRequest(port, '/api/health', { headers: { Host: '127.0.0.1:4780' } });
  assert.equal(loopbackIp.status, 200);

  // A missing Host header (HTTP/1.0-style request over a raw socket) is rejected.
  const rawStatus = await rawSocketStatus(port, 'GET /api/health HTTP/1.0\r\n\r\n');
  assert.equal(rawStatus, 403);
});

test('loopback app: host allowlist also guards static routes', async () => {
  const { port } = await bootApp(makeConfig());
  const res = await rawRequest(port, '/', { headers: { Host: 'evil.example:4780' } });
  assert.equal(res.status, 403);
  assert.equal(parseError(res.body).code, 'unauthorized');

  const ok = await rawRequest(port, '/', { headers: { Host: 'localhost:4780' } });
  assert.equal(ok.status, 200);
  assert.match(header(ok, 'content-type'), /^text\/html/);
});

test('non-loopback app: requires the bearer token and accepts the configured one', async () => {
  const token = 'test-secret-token-123';
  const dir = makeTempDir();
  const config = loadConfig(
    { OPENFIELD_DATA_DIR: path.join(dir, 'data'), PORT: '0', OPENFIELD_TOKEN: token },
    ['--host', '0.0.0.0'],
  );
  const { port } = await bootApp({ ...config, staticDir: path.join(dir, 'dist') });
  assert.equal(config.authRequired, true);

  const missing = await rawRequest(port, '/api/health', { headers: { Host: '0.0.0.0:4780' } });
  assert.equal(missing.status, 401);
  assert.equal(parseError(missing.body).code, 'unauthorized');
  assert.equal(missing.body.includes(token), false);
  assert.match(header(missing, 'www-authenticate'), /^Bearer/);

  const wrong = await rawRequest(port, '/api/health', { headers: { Host: '0.0.0.0:4780', Authorization: 'Bearer wrong-token' } });
  assert.equal(wrong.status, 401);
  assert.equal(wrong.body.includes('wrong-token'), false);
  assert.equal(wrong.body.includes(token), false);

  const basic = await rawRequest(port, '/api/health', { headers: { Host: '0.0.0.0:4780', Authorization: 'Basic dXNlcjpwYXNz' } });
  assert.equal(basic.status, 401);

  const emptyBearer = await rawRequest(port, '/api/health', { headers: { Host: '0.0.0.0:4780', Authorization: 'Bearer ' } });
  assert.equal(emptyBearer.status, 401);

  const ok = await rawRequest(port, '/api/health', { headers: { Host: '0.0.0.0:4780', Authorization: `Bearer ${token}` } });
  assert.equal(ok.status, 200);
  assert.deepEqual(JSON.parse(ok.body), { ok: true, version: '0.1.1', demo: false });

  const lowerScheme = await rawRequest(port, '/api/health', { headers: { Host: '0.0.0.0:4780', Authorization: `bearer ${token}` } });
  assert.equal(lowerScheme.status, 200);

  const configuredHost = await rawRequest(port, '/api/health', {
    headers: { Host: '0.0.0.0:4780', Authorization: `Bearer ${token}` },
  });
  assert.equal(configuredHost.status, 200);

  const evilHost = await rawRequest(port, '/api/health', {
    headers: { Host: 'evil.example:4780', Authorization: `Bearer ${token}` },
  });
  assert.equal(evilHost.status, 403);
  assert.equal(parseError(evilHost.body).code, 'unauthorized');
});

test('non-loopback app: loopback Host spellings are rejected by the host allowlist', async () => {
  const token = 'test-secret-token-123';
  const dir = makeTempDir();
  const config = loadConfig(
    { OPENFIELD_DATA_DIR: path.join(dir, 'data'), PORT: '0', OPENFIELD_TOKEN: token },
    ['--host', '0.0.0.0'],
  );
  const { port } = await bootApp({ ...config, staticDir: path.join(dir, 'dist') });

  const api = await rawRequest(port, '/api/health', { headers: { Host: 'localhost:4780' } });
  assert.equal(api.status, 403);
  assert.equal(parseError(api.body).code, 'unauthorized');

  const root = await rawRequest(port, '/', { headers: { Host: 'localhost:4780' } });
  assert.equal(root.status, 403);
  assert.equal(parseError(root.body).code, 'unauthorized');

  // Loopback IP-literal spellings are also rejected for non-loopback binds.
  const ipv4 = await rawRequest(port, '/api/health', { headers: { Host: '127.0.0.1:4780' } });
  assert.equal(ipv4.status, 403);
  assert.equal(parseError(ipv4.body).code, 'unauthorized');

  const ipv6 = await rawRequest(port, '/api/health', { headers: { Host: '[::1]:4780' } });
  assert.equal(ipv6.status, 403);
  assert.equal(parseError(ipv6.body).code, 'unauthorized');
});

test('non-loopback app: SSE endpoint also requires auth', async () => {
  const token = 'test-secret-token-123';
  const dir = makeTempDir();
  const config = loadConfig(
    { OPENFIELD_DATA_DIR: path.join(dir, 'data'), PORT: '0', OPENFIELD_TOKEN: token },
    ['--host', '0.0.0.0'],
  );
  const { port } = await bootApp({ ...config, staticDir: path.join(dir, 'dist') });

  const denied = await rawRequest(port, '/api/events', { headers: { Host: '0.0.0.0:4780' } });
  assert.equal(denied.status, 401);
  assert.equal(parseError(denied.body).code, 'unauthorized');

  const stream = await openStream(port, '/api/events', { Host: '0.0.0.0:4780', Authorization: `Bearer ${token}` });
  assert.equal(stream.status, 200);
  assert.equal(header(stream, 'content-type'), 'text/event-stream');
  stream.res.destroy();
  stream.req.destroy();
});

test('non-loopback app with no token fails closed', async () => {
  const base = makeConfig();
  for (const token of [null, '']) {
    const { port } = await bootApp({ ...base, authRequired: true, token });
    const res = await rawRequest(port, '/api/health', { headers: { Authorization: 'Bearer anything' } });
    assert.equal(res.status, 401);
    assert.equal(parseError(res.body).code, 'unauthorized');
  }
});

interface HelperContext {
  port: number;
  logs: string[];
}

const SECRET = 'sk-or-supersecret-token';

async function bootHelperServer(): Promise<HelperContext> {
  const router = createRouter();
  const logs: string[] = [];
  const logger: Pick<Console, 'info' | 'warn' | 'error'> = {
    info: (...args: unknown[]) => logs.push(args.map(String).join(' ')),
    warn: (...args: unknown[]) => logs.push(args.map(String).join(' ')),
    error: (...args: unknown[]) => logs.push(args.map(String).join(' ')),
  };

  const withBody: RouteHandler = async (req, res) => {
    const body = await readJsonBody(req);
    sendJson(res, 200, { body });
  };
  const acceptBody: RouteHandler = async (req, res) => {
    await readJsonBody(req);
    sendJson(res, 200, { ok: true });
  };

  router.add('POST', '/api/echo', withBody);
  router.add('POST', '/api/accept', acceptBody);
  router.add('GET', '/api/items/:id/parts/:part', (_req, res, ctx) => {
    sendJson(res, 200, { params: ctx.params });
  });
  router.add('GET', '/api/provider-error', () => {
    throw new ApiError(400, 'provider_error', `Provider rejected key ${SECRET}`, {
      apiKey: SECRET,
      nested: [`Bearer ${SECRET}`],
      count: 2,
      flag: true,
    });
  });
  router.add('GET', '/api/boom', () => {
    throw new Error(`unexpected failure with ${SECRET}`);
  });
  router.add('GET', '/api/echo-auth', (req) => {
    throw new ApiError(400, 'provider_auth', `Rejected ${String(req.headers.authorization)}`);
  });
  router.add('GET', '/api/teapot', () => {
    throw new ApiError(418, 'conflict', 'short and stout');
  });

  const server = createServer((req, res) => {
    void (async () => {
      try {
        const url = new URL(req.url ?? '/', 'http://localhost');
        await router.handle(req, res, url, () => {
          sendJson(res, 404, { error: { code: 'not_found', message: 'Not found' } });
        });
      } catch (error) {
        sendApiError(req, res, error, { secrets: requestSecrets(req, { token: SECRET }), logger });
      }
    })();
  });
  const testServer = await listen(server);
  cleanups.push(testServer.close);
  return { port: testServer.port, logs };
}

test('mutating JSON routes reject missing or non-JSON Content-Type with 415', async () => {
  const { port } = await bootHelperServer();

  const plain = await rawRequest(port, '/api/echo', {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain' },
    body: '{"a":1}',
  });
  assert.equal(plain.status, 415);
  assert.equal(parseError(plain.body).code, 'unsupported_media_type');

  const missing = await rawRequest(port, '/api/echo', { method: 'POST', body: '{"a":1}' });
  assert.equal(missing.status, 415);
  assert.equal(parseError(missing.body).code, 'unsupported_media_type');

  const form = await rawRequest(port, '/api/echo', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'a=1',
  });
  assert.equal(form.status, 415);

  const ok = await rawRequest(port, '/api/echo', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: '{"a":1,"b":[true,null],"text":"héllo 写真"}',
  });
  assert.equal(ok.status, 200);
  assert.deepEqual(JSON.parse(ok.body), { body: { a: 1, b: [true, null], text: 'héllo 写真' } });

  const upper = await rawRequest(port, '/api/echo', {
    method: 'POST',
    headers: { 'Content-Type': 'Application/JSON' },
    body: '"hello"',
  });
  assert.equal(upper.status, 200);
  assert.deepEqual(JSON.parse(upper.body), { body: 'hello' });
});

test('malformed JSON is a generic 400 and never echoes body content or secrets', async () => {
  const { port } = await bootHelperServer();
  const res = await rawRequest(port, '/api/echo', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: `{"secret":"${SECRET}",`,
  });
  assert.equal(res.status, 400);
  const error = parseError(res.body);
  assert.equal(error.code, 'invalid_request');
  assert.equal(res.body.includes(SECRET), false);

  const empty = await rawRequest(port, '/api/echo', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '   ',
  });
  assert.equal(empty.status, 400);
  assert.equal(parseError(empty.body).code, 'invalid_request');
});

test('JSON bodies are capped at 2 MiB with 413 payload_too_large', async () => {
  const { port } = await bootHelperServer();
  const limit = 2 * 1024 * 1024;
  const exact = JSON.stringify('a'.repeat(limit - 2));
  assert.equal(Buffer.byteLength(exact), limit);
  const atLimit = await rawRequest(port, '/api/accept', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: exact,
  });
  assert.equal(atLimit.status, 200);
  assert.deepEqual(JSON.parse(atLimit.body), { ok: true });

  const over = await rawRequest(port, '/api/accept', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify('a'.repeat(limit)),
  });
  assert.equal(over.status, 413);
  assert.equal(parseError(over.body).code, 'payload_too_large');

  const after = await rawRequest(port, '/api/items/1/parts/2');
  assert.equal(after.status, 200);
});

test('router decodes params, rejects malformed encoding, and calls next when unmatched', async () => {
  const { port } = await bootHelperServer();

  const decoded = await rawRequest(port, '/api/items/a%20b/parts/c%2Fd');
  assert.equal(decoded.status, 200);
  assert.deepEqual(JSON.parse(decoded.body), { params: { id: 'a b', part: 'c/d' } });

  const malformed = await rawRequest(port, '/api/items/%E0%A4%A/parts/x');
  assert.equal(malformed.status, 400);
  assert.equal(parseError(malformed.body).code, 'invalid_request');
  assert.match(header(malformed, 'content-type'), /^application\/json/);

  const unknown = await rawRequest(port, '/api/unknown');
  assert.equal(unknown.status, 404);
  assert.equal(parseError(unknown.body).code, 'not_found');

  const wrongMethod = await rawRequest(port, '/api/items/1/parts/2', { method: 'POST' });
  assert.equal(wrongMethod.status, 404);
  assert.equal(parseError(wrongMethod.body).code, 'not_found');
});

test('API errors scrub secrets from messages and details', async () => {
  const { port, logs } = await bootHelperServer();
  const res = await rawRequest(port, '/api/provider-error', {
    headers: { Authorization: `Bearer ${SECRET}` },
  });
  assert.equal(res.status, 400);
  const error = parseError(res.body);
  assert.equal(error.code, 'provider_error');
  assert.equal(res.body.includes(SECRET), false);
  assert.equal(error.message, 'Provider rejected key [REDACTED]');
  assert.deepEqual(error.details, {
    apiKey: '[REDACTED]',
    nested: ['Bearer [REDACTED]'],
    count: 2,
    flag: true,
  });
  assert.equal(logs.length, 0);
});

test('unexpected errors log redacted and return a generic 500 without the message', async () => {
  const { port, logs } = await bootHelperServer();
  const res = await rawRequest(port, '/api/boom', {
    headers: { Authorization: `Bearer ${SECRET}` },
  });
  assert.equal(res.status, 500);
  assert.match(header(res, 'content-type'), /^application\/json/);
  assert.deepEqual(JSON.parse(res.body), {
    error: { code: 'internal_error', message: 'Internal server error' },
  });
  assert.equal(res.body.includes(SECRET), false);
  assert.equal(res.body.includes('unexpected failure'), false);
  assert.equal(res.body.includes('stack'), false);

  assert.equal(logs.length, 1);
  assert.equal(logs[0]?.includes(SECRET), false);
  assert.equal(logs[0]?.includes('unexpected failure'), true);
  assert.equal(logs[0]?.includes('[REDACTED]'), true);
});

test('ApiError with a custom status keeps its code and message', async () => {
  const { port } = await bootHelperServer();
  const res = await rawRequest(port, '/api/teapot');
  assert.equal(res.status, 418);
  const error = parseError(res.body);
  assert.equal(error.code, 'conflict');
  assert.equal(error.message, 'short and stout');
  assert.equal('details' in error, false);
});

test('unknown API paths return a JSON 404 and never redirect', async () => {
  const { port } = await bootHelperServer();
  const res = await rawRequest(port, '/api/redirect-me');
  assert.equal(res.status, 404);
  assert.equal(header(res, 'location'), '');
  assert.match(header(res, 'content-type'), /^application\/json/);
});

test('requestSecrets includes the configured token and supplied Authorization values', () => {
  const req = {
    headers: { authorization: 'Bearer opaque-supplied-secret' },
  } as IncomingMessage;
  const secrets = requestSecrets(req, { token: 'configured-token' });
  assert.ok(secrets.includes('configured-token'));
  assert.ok(secrets.includes('opaque-supplied-secret'));
  assert.equal(secrets.includes('Bearer opaque-supplied-secret'), false);
  assert.deepEqual(
    requestSecrets(
      { headers: { authorization: 'Basic dXNlcjpwYXNz' } } as IncomingMessage,
      { token: null },
    ),
    ['Basic dXNlcjpwYXNz'],
  );
  assert.deepEqual(requestSecrets({ headers: {} } as IncomingMessage, { token: null }), []);
});

test('supplied Authorization values are scrubbed even when not key-shaped', async () => {
  const { port } = await bootHelperServer();
  const supplied = 'opaque-supplied-secret-value';
  const res = await rawRequest(port, '/api/echo-auth', {
    headers: { Authorization: `Bearer ${supplied}` },
  });
  assert.equal(res.status, 400);
  const error = parseError(res.body);
  assert.equal(error.code, 'provider_auth');
  assert.equal(res.body.includes(supplied), false);
  assert.equal(res.body.includes('opaque-supplied'), false);
  assert.match(error.message, /\[REDACTED\]/);
});
