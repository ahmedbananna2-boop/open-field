import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request as httpRequest, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { createApp } from '../../server/app.ts';
import { loadConfig } from '../../server/config.ts';
import { openDatabase, type Db } from '../../server/db.ts';
import { createEventHub } from '../../server/events.ts';

const APP_JS = "console.log('app-js');\n";
const OUTSIDE_SECRET = 'OUTSIDE_SECRET_DO_NOT_SERVE';

let root = '';
let staticDir = '';
let db: Db;
let server: Server;
let port = 0;

function rawRequest(
  requestPath: string,
  options: { method?: string; headers?: Record<string, string> } = {},
): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: string }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      { host: '127.0.0.1', port, path: requestPath, method: options.method ?? 'GET', headers: options.headers },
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
    req.end();
  });
}

function header(
  result: { headers: Record<string, string | string[] | undefined> },
  name: string,
): string {
  const value = result.headers[name.toLowerCase()];
  return Array.isArray(value) ? value.join(', ') : (value ?? '');
}

before(async () => {
  root = mkdtempSync(path.join(tmpdir(), 'open-field-static-'));
  staticDir = path.join(root, 'dist');
  const dataDir = path.join(root, 'data');
  mkdirSync(path.join(staticDir, 'assets'), { recursive: true });
  mkdirSync(path.join(dataDir, 'media'), { recursive: true });
  writeFileSync(
    path.join(staticDir, 'index.html'),
    '<!doctype html><html><body><div id="root">spa-index</div></body></html>',
  );
  writeFileSync(path.join(staticDir, 'assets', 'app.js'), APP_JS);
  writeFileSync(path.join(staticDir, 'assets', 'app.css'), 'body{color:#fff}\n');
  writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: OUTSIDE_SECRET }));

  const mediaDir = path.join(dataDir, 'media');
  writeFileSync(path.join(mediaDir, 'hello.txt'), 'hello world');

  const config = { ...loadConfig({ OPENFIELD_DATA_DIR: dataDir, PORT: '0' }, []), staticDir };
  db = openDatabase(path.join(dataDir, 'open-field.db'));
  const now = '2026-01-01T00:00:00.000Z';
  const insertAsset = db.prepare(
    `INSERT INTO assets (id, kind, mime, ext, path, bytes, sha256, source, name, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  // Seed rows for the app's GET/HEAD /api/assets/:id/file route (Task 10
  // replaces the route with the real asset store, keeping this behavior).
  insertAsset.run('ast_1', 'audio', 'text/plain', 'txt', 'hello.txt', 11, 'h1', 'upload', 'hello world', now);
  insertAsset.run(
    'ast_2',
    'audio',
    'text/plain',
    'txt',
    'hello.txt',
    11,
    'h2',
    'upload',
    'evil"\r\nX-Injected: 1',
    now,
  );
  insertAsset.run('ast_gone', 'audio', 'text/plain', 'txt', 'gone.txt', 11, 'h3', 'upload', 'gone', now);
  insertAsset.run(
    'ast_escape',
    'audio',
    'text/plain',
    'txt',
    '../package.json',
    11,
    'h4',
    'upload',
    'escape',
    now,
  );
  insertAsset.run(
    'ast_absolute',
    'audio',
    'text/plain',
    'txt',
    path.join(root, 'package.json'),
    11,
    'h5',
    'upload',
    'absolute',
    now,
  );

  const events = createEventHub();
  const app = createApp({ config, db, events });
  server = createServer(app);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  port = (server.address() as AddressInfo).port;
});

after(async () => {
  await new Promise<void>((resolve) => {
    server.closeAllConnections();
    server.close(() => resolve());
  });
  db.close();
  rmSync(root, { recursive: true, force: true });
});

test('serves static JS with the right type and nosniff', async () => {
  const res = await rawRequest('/assets/app.js');
  assert.equal(res.status, 200);
  assert.match(header(res, 'content-type'), /^text\/javascript/);
  assert.equal(header(res, 'x-content-type-options'), 'nosniff');
  assert.equal(header(res, 'content-length'), String(Buffer.byteLength(APP_JS)));
  assert.equal(res.body, APP_JS);

  const css = await rawRequest('/assets/app.css');
  assert.equal(css.status, 200);
  assert.match(header(css, 'content-type'), /^text\/css/);
  assert.equal(css.body, 'body{color:#fff}\n');
});

test('serves index.html for root and extension-less SPA deep links', async () => {
  for (const requestPath of ['/', '/library/ast_1', '/settings/about', '/index.html']) {
    const res = await rawRequest(requestPath);
    assert.equal(res.status, 200, requestPath);
    assert.match(header(res, 'content-type'), /^text\/html/, requestPath);
    assert.equal(header(res, 'x-content-type-options'), 'nosniff', requestPath);
    assert.match(res.body, /spa-index/, requestPath);
  }
});

test('missing static files with extensions are JSON 404s, not index.html', async () => {
  const res = await rawRequest('/assets/nope.js');
  assert.equal(res.status, 404);
  assert.match(header(res, 'content-type'), /^application\/json/);
  const parsed = JSON.parse(res.body) as { error: { code: string; message: string } };
  assert.equal(parsed.error.code, 'not_found');
  assert.equal(res.body.includes('spa-index'), false);
});

test('traversal attempts never escape staticDir', async () => {
  const attempts = [
    '/../package.json',
    '/%2e%2e/package.json',
    '/..%2fpackage.json',
    '/assets/%2e%2e/%2e%2e/package.json',
    '/assets/..%5c..%5cpackage.json',
    '/%2e%2e%2f%2e%2e%2fpackage.json',
  ];
  for (const attempt of attempts) {
    const res = await rawRequest(attempt);
    assert.equal(res.body.includes(OUTSIDE_SECRET), false, attempt);
    assert.equal(res.status, 404, attempt);
    assert.match(header(res, 'content-type'), /^application\/json/, attempt);
    const parsed = JSON.parse(res.body) as { error: { code: string } };
    assert.equal(parsed.error.code, 'not_found', attempt);
  }
});

test('static files are served only for GET and HEAD', async () => {
  const head = await rawRequest('/assets/app.js', { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.match(header(head, 'content-type'), /^text\/javascript/);
  assert.equal(header(head, 'content-length'), String(Buffer.byteLength(APP_JS)));
  assert.equal(head.body, '');

  for (const method of ['POST', 'PUT', 'DELETE']) {
    const res = await rawRequest('/assets/app.js', { method });
    assert.equal(res.status, 404, method);
    assert.match(header(res, 'content-type'), /^application\/json/, method);
    const parsed = JSON.parse(res.body) as { error: { code: string } };
    assert.equal(parsed.error.code, 'not_found', method);
  }
});

test('/api/unknown returns a JSON 404, not HTML', async () => {
  for (const requestPath of ['/api/unknown', '/api']) {
    const res = await rawRequest(requestPath);
    assert.equal(res.status, 404, requestPath);
    assert.match(header(res, 'content-type'), /^application\/json/, requestPath);
    const parsed = JSON.parse(res.body) as { error: { code: string; message: string } };
    assert.equal(parsed.error.code, 'not_found', requestPath);
    assert.equal(parsed.error.message, 'Not found', requestPath);
    assert.equal(res.body.includes('spa-index'), false, requestPath);
    assert.equal(res.body.includes(root), false, requestPath);
  }
});

test('asset file: full GET, headers, and Content-Disposition', async () => {
  const res = await rawRequest('/api/assets/ast_1/file');
  assert.equal(res.status, 200);
  assert.equal(res.body, 'hello world');
  assert.equal(header(res, 'content-type'), 'text/plain');
  assert.equal(header(res, 'content-length'), '11');
  assert.equal(header(res, 'accept-ranges'), 'bytes');
  assert.equal(header(res, 'x-content-type-options'), 'nosniff');
  assert.equal(header(res, 'content-security-policy'), "default-src 'none'; sandbox");
  assert.match(header(res, 'content-disposition'), /^inline; filename="hello world\.txt"/);
  assert.equal(header(res, 'content-range'), '');

  const download = await rawRequest('/api/assets/ast_1/file?download=1');
  assert.equal(download.status, 200);
  assert.match(header(download, 'content-disposition'), /^attachment; filename="hello world\.txt"/);
  assert.equal(download.body, 'hello world');
});

test('asset file: Content-Disposition strips header-injection characters', async () => {
  const res = await rawRequest('/api/assets/ast_2/file');
  assert.equal(res.status, 200);
  const disposition = header(res, 'content-disposition');
  assert.match(disposition, /^inline; /);
  assert.equal(disposition.includes('\r'), false);
  assert.equal(disposition.includes('\n'), false);
  assert.equal(disposition.includes('"evil"'), false);
  assert.equal(res.headers['x-injected'], undefined);
});

test('asset file: Range bytes=0-4 returns 206 partial content', async () => {
  const res = await rawRequest('/api/assets/ast_1/file', { headers: { Range: 'bytes=0-4' } });
  assert.equal(res.status, 206);
  assert.equal(res.body, 'hello');
  assert.equal(header(res, 'content-range'), 'bytes 0-4/11');
  assert.equal(header(res, 'content-length'), '5');
  assert.equal(header(res, 'accept-ranges'), 'bytes');
  assert.equal(header(res, 'x-content-type-options'), 'nosniff');
  assert.equal(header(res, 'content-type'), 'text/plain');
});

test('asset file: open-ended and clamped ranges', async () => {
  const open = await rawRequest('/api/assets/ast_1/file', { headers: { Range: 'bytes=6-' } });
  assert.equal(open.status, 206);
  assert.equal(open.body, 'world');
  assert.equal(header(open, 'content-range'), 'bytes 6-10/11');
  assert.equal(header(open, 'content-length'), '5');

  const clamped = await rawRequest('/api/assets/ast_1/file', { headers: { Range: 'bytes=6-999' } });
  assert.equal(clamped.status, 206);
  assert.equal(clamped.body, 'world');
  assert.equal(header(clamped, 'content-range'), 'bytes 6-10/11');

  const suffix = await rawRequest('/api/assets/ast_1/file', { headers: { Range: 'bytes=-5' } });
  assert.equal(suffix.status, 206);
  assert.equal(suffix.body, 'world');
  assert.equal(header(suffix, 'content-range'), 'bytes 6-10/11');

  const suffixAll = await rawRequest('/api/assets/ast_1/file', { headers: { Range: 'bytes=-100' } });
  assert.equal(suffixAll.status, 206);
  assert.equal(suffixAll.body, 'hello world');
  assert.equal(header(suffixAll, 'content-range'), 'bytes 0-10/11');
});

test('asset file: unsatisfiable and malformed ranges return 416 with Content-Range */11', async () => {
  const ranges = [
    'bytes=99-',
    'bytes=11-11',
    'bytes=0-2,4-5',
    'bytes=abc',
    'items=0-2',
    'bytes=5-2',
    'bytes=-',
    'bytes=',
    'bytes=-0',
    'bytes=0-1-2',
  ];
  for (const range of ranges) {
    const res = await rawRequest('/api/assets/ast_1/file', { headers: { Range: range } });
    assert.equal(res.status, 416, range);
    assert.equal(header(res, 'content-range'), 'bytes */11', range);
    assert.equal(header(res, 'accept-ranges'), 'bytes', range);
    assert.match(header(res, 'content-type'), /^application\/json/, range);
    const parsed = JSON.parse(res.body) as { error: { code: string } };
    assert.equal(parsed.error.code, 'invalid_request', range);
  }
});

test('asset file: HEAD returns headers with no body, including ranged HEAD', async () => {
  const head = await rawRequest('/api/assets/ast_1/file', { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(header(head, 'content-length'), '11');
  assert.equal(header(head, 'content-type'), 'text/plain');
  assert.equal(header(head, 'accept-ranges'), 'bytes');
  assert.equal(head.body, '');

  const ranged = await rawRequest('/api/assets/ast_1/file', {
    method: 'HEAD',
    headers: { Range: 'bytes=0-4' },
  });
  assert.equal(ranged.status, 206);
  assert.equal(header(ranged, 'content-range'), 'bytes 0-4/11');
  assert.equal(header(ranged, 'content-length'), '5');
  assert.equal(ranged.body, '');
});

test('asset file: missing ids, missing files, and traversal ids are JSON 404s without path leaks', async () => {
  const cases = [
    '/api/assets/ast_nope/file',
    '/api/assets/ast_gone/file',
    '/api/assets/ast_escape/file',
    '/api/assets/ast_absolute/file',
    '/api/assets/..%2F..%2Fpackage.json/file',
    '/api/assets/%2e%2e%2f%2e%2e%2fpackage.json/file',
  ];
  for (const requestPath of cases) {
    const res = await rawRequest(requestPath);
    assert.equal(res.status, 404, requestPath);
    assert.match(header(res, 'content-type'), /^application\/json/, requestPath);
    const parsed = JSON.parse(res.body) as { error: { code: string; message: string } };
    assert.equal(parsed.error.code, 'not_found', requestPath);
    assert.equal(res.body.includes('spa-index'), false, requestPath);
    assert.equal(res.body.includes(OUTSIDE_SECRET), false, requestPath);
    assert.equal(res.body.includes(root), false, requestPath);
    assert.equal(res.body.includes('ENOENT'), false, requestPath);
  }
});

test('asset file: non-GET/HEAD methods are JSON 404s', async () => {
  const res = await rawRequest('/api/assets/ast_1/file', { method: 'POST' });
  assert.equal(res.status, 404);
  assert.match(header(res, 'content-type'), /^application\/json/);
  const parsed = JSON.parse(res.body) as { error: { code: string } };
  assert.equal(parsed.error.code, 'not_found');
});
