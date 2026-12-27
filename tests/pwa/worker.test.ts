import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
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
