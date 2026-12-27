import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { bootTestApp } from '../helpers/boot.ts';
import path from 'node:path';
import { generateServiceWorker } from '../../scripts/pwa-template.ts';
import { precacheFromDist } from '../../scripts/pwa-plugin.ts';

function touch(dir: string, rel: string, content: string): void {
  const target = path.join(dir, rel);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, content);
}

test('generateServiceWorker injects VERSION and PRECACHE via JSON.stringify', () => {
  const source = generateServiceWorker(['/index.html', '/offline.html'], 'abc123');
  assert.ok(source.includes('const VERSION = ' + JSON.stringify('abc123') + ';'));
  assert.ok(source.includes('const PRECACHE = ' + JSON.stringify(['/index.html', '/offline.html']) + ';'));
});

test('generated source contains pinned install/activate/message/fetch behaviors', () => {
  const source = generateServiceWorker([], 'v1');
  assert.ok(source.includes('caches.open(CACHE)'));
  assert.ok(source.includes('addAll(PRECACHE)'));
  assert.ok(source.includes('self.skipWaiting()'));
  assert.ok(source.includes("event.data.type === 'SKIP_WAITING'"));
  assert.ok(source.includes('clients.claim()'));
  assert.ok(source.includes('respondWith') || source.includes('event.respondWith'));
  assert.ok(source.includes('/api/') || source.includes('/api'));
  assert.ok(source.includes('offline.html'));
});

test('precacheFromDist excludes sw.js and /api/* and maps nested paths', async () => {
  const dir = mkdtempSync(path.join(process.cwd(), '.tmp-dist-'));
  try {
    touch(dir, 'index.html', '<html></html>');
    touch(dir, 'offline.html', '<html></html>');
    touch(dir, 'icons/icon-192.png', 'png');
    touch(dir, 'api/leak.json', '{}');
    touch(dir, 'sw.js', 'self.skipWaiting()');
    const result = await precacheFromDist(dir);
    assert.deepEqual(result.precache, ['/icons/icon-192.png', '/index.html', '/offline.html']);
    assert.ok(result.version.length > 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('index.html links manifest, favicon, apple-touch-icon and sets theme-color', () => {
  const html = readFileSync('index.html', 'utf8');
  assert.ok(html.includes('rel="manifest" href="/manifest.webmanifest"'));
  assert.ok(html.includes('rel="icon" href="/favicon.svg"'));
  assert.ok(html.includes('rel="apple-touch-icon" href="/icons/apple-touch-icon.png"'));
  assert.ok(html.includes('name="theme-color" content="#0B0E0B"'));
});

test('Shell renders UpdateBanner', () => {
  const src = readFileSync('src/app/Shell.tsx', 'utf8');
  assert.ok(src.includes('<UpdateBanner'));
});

test('UpdateBanner has exact copy and buttons', () => {
  const src = readFileSync('src/app/UpdateBanner.tsx', 'utf8');
  assert.ok(src.includes('A new version of Open Field is ready.'));
  assert.ok(src.includes('Reload now'));
  assert.ok(src.includes('Later'));
});

test('usePwaUpdate registers the service worker and handles SKIP_WAITING', () => {
  const src = readFileSync('src/pwa/usePwaUpdate.ts', 'utf8');
  assert.ok(src.includes('serviceWorker'));
  assert.ok(src.includes('register'));
  assert.ok(src.includes('SKIP_WAITING'));
  assert.ok(src.includes('updateReady'));
});

test('GET /sw.js sets the pinned cache headers', async () => {
  const app = await bootTestApp({
    seed(_db, config) {
      writeFileSync(path.join(config.staticDir, 'sw.js'), 'self.skipWaiting()');
    },
  });
  try {
    const res = await app.request('GET', '/sw.js');
    assert.equal(res.status, 200);
    assert.equal(res.res.headers.get('Cache-Control'), 'no-cache, no-store, must-revalidate');
    assert.equal(res.res.headers.get('Content-Type'), 'text/javascript; charset=utf-8');
    assert.equal(res.res.headers.get('Service-Worker-Allowed'), '/');
  } finally {
    await app.close();
  }
});
