import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { bootTestApp } from '../helpers/boot.ts';
import path from 'node:path';
import { generateServiceWorker } from '../../scripts/pwa-template.ts';
import { precacheFromDist } from '../../scripts/pwa-plugin.ts';
import { createPwaUpdateController } from '../../src/pwa/update-controller.ts';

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

test('precacheFromDist version changes when a precached file changes', async () => {
  const dir = mkdtempSync(path.join(process.cwd(), '.tmp-dist-'));
  try {
    touch(dir, 'index.html', 'a');
    const first = await precacheFromDist(dir);
    touch(dir, 'index.html', 'b');
    const second = await precacheFromDist(dir);
    assert.notEqual(first.version, second.version);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// Generated service worker behavior (executed in a VM with fake worker APIs)
// ---------------------------------------------------------------------------

class FakeCache {
  entries = new Map<string, { url: string; body: string }>();
  async addAll(urls: string[]): Promise<void> {
    for (const url of urls) {
      this.entries.set(new URL(url, 'https://app.test').pathname, { url, body: `cached:${url}` });
    }
  }
  async match(req: { url: string } | string): Promise<{ url: string; body: string } | undefined> {
    const url = typeof req === 'string' ? req : req.url;
    return this.entries.get(new URL(url, 'https://app.test').pathname);
  }
}

class FakeCaches {
  map = new Map<string, FakeCache>();
  async open(name: string): Promise<FakeCache> {
    let cache = this.map.get(name);
    if (!cache) {
      cache = new FakeCache();
      this.map.set(name, cache);
    }
    return cache;
  }
  async keys(): Promise<string[]> {
    return [...this.map.keys()];
  }
  async delete(name: string): Promise<boolean> {
    return this.map.delete(name);
  }
}

interface WorkerHarness {
  listeners: Record<string, Array<(event: any) => void>>;
  calls: { skipWaiting: number; claim: number; fetched: string[] };
  caches: FakeCaches;
  cache(name?: string): Promise<FakeCache>;
  dispatch(type: string, event: any): void;
}

function loadWorker(
  precache: string[],
  version: string,
  options: { caches?: FakeCaches; network?: (request: any) => Promise<any> } = {},
): WorkerHarness {
  const listeners: Record<string, Array<(event: any) => void>> = {};
  const calls = { skipWaiting: 0, claim: 0, fetched: [] as string[] };
  const self = {
    location: { origin: 'https://app.test' },
    addEventListener(type: string, fn: (event: any) => void) {
      (listeners[type] ??= []).push(fn);
    },
    skipWaiting() {
      calls.skipWaiting += 1;
    },
    clients: {
      async claim() {
        calls.claim += 1;
      },
    },
  };
  const caches = options.caches ?? new FakeCaches();
  const network =
    options.network ??
    (async (request: any) => {
      calls.fetched.push(request.url);
      return { url: request.url, body: `network:${request.url}` };
    });
  runInNewContext(generateServiceWorker(precache, version), {
    self,
    caches,
    fetch: network,
    URL,
    Promise,
  });
  return {
    listeners,
    calls,
    caches,
    cache: (name = `open-field-shell-${version}`) => caches.open(name),
    dispatch(type, event) {
      for (const fn of listeners[type] ?? []) fn(event);
    },
  };
}

function fetchRequest(url: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { method: 'GET', url: `https://app.test${url}`, mode: 'cors', ...overrides };
}

async function fetchThrough(
  worker: WorkerHarness,
  request: Record<string, unknown>,
): Promise<{ intercepted: boolean; response?: any }> {
  let promise: Promise<any> | undefined;
  worker.dispatch('fetch', {
    request,
    respondWith(value: Promise<any>) {
      promise = value;
    },
  });
  if (!promise) return { intercepted: false };
  return { intercepted: true, response: await promise };
}

test('worker install precaches shell without skipWaiting', async () => {
  const worker = loadWorker(['/index.html', '/offline.html'], 'v1');
  let wait: Promise<unknown> | undefined;
  worker.dispatch('install', {
    waitUntil(value: Promise<unknown>) {
      wait = value;
    },
  });
  await wait;
  const cache = await worker.cache();
  assert.equal((await cache.match({ url: 'https://app.test/index.html' }))?.body, 'cached:/index.html');
  assert.equal((await cache.match({ url: 'https://app.test/offline.html' }))?.body, 'cached:/offline.html');
  assert.equal(worker.calls.skipWaiting, 0);
});

test('worker activate deletes only old open-field-shell-* caches and claims clients', async () => {
  const caches = new FakeCaches();
  await caches.open('open-field-shell-old');
  await caches.open('open-field-shell-new');
  await caches.open('some-other-cache');
  const worker = loadWorker([], 'new', { caches });
  let wait: Promise<unknown> | undefined;
  worker.dispatch('activate', {
    waitUntil(value: Promise<unknown>) {
      wait = value;
    },
  });
  await wait;
  const names = await caches.keys();
  assert.ok(!names.includes('open-field-shell-old'), 'old shell cache removed');
  assert.ok(names.includes('open-field-shell-new'), 'current shell cache kept');
  assert.ok(names.includes('some-other-cache'), 'unrelated cache kept');
  assert.equal(worker.calls.claim, 1);
});

test('worker SKIP_WAITING message calls skipWaiting', () => {
  const worker = loadWorker([], 'v1');
  worker.dispatch('message', { data: { type: 'OTHER' } });
  assert.equal(worker.calls.skipWaiting, 0);
  worker.dispatch('message', { data: { type: 'SKIP_WAITING' } });
  assert.equal(worker.calls.skipWaiting, 1);
});

test('worker bypasses non-GET, cross-origin, and all /api paths', async () => {
  const worker = loadWorker(['/index.html'], 'v1');
  for (const [url, overrides] of [
    ['/index.html', { method: 'POST' }],
    ['https://other.test/index.html', {}],
    ['/api', {}],
    ['/api/events', {}],
    ['/api/assets/ast_1/file', {}],
    ['/api/generations?active=1', {}],
  ] as Array<[string, Record<string, unknown>]>) {
    const request =
      url.startsWith('http')
        ? { method: 'GET', url, mode: 'cors', ...overrides }
        : fetchRequest(url, overrides);
    const result = await fetchThrough(worker, request);
    assert.equal(result.intercepted, false, `${url} must not be intercepted`);
  }
});

test('worker navigation hits the network online and falls back to offline.html offline', async () => {
  const worker = loadWorker(['/offline.html'], 'v1');
  let wait: Promise<unknown> | undefined;
  worker.dispatch('install', {
    waitUntil(value: Promise<unknown>) {
      wait = value;
    },
  });
  await wait;

  const online = await fetchThrough(
    worker,
    fetchRequest('/library/ast_1', { mode: 'navigate' }),
  );
  assert.equal(online.intercepted, true);
  assert.equal(online.response.body, 'network:https://app.test/library/ast_1');

  const offlineWorker = loadWorker(['/offline.html'], 'offline', {
    network: async () => {
      throw new Error('offline');
    },
  });
  let offlineWait: Promise<unknown> | undefined;
  offlineWorker.dispatch('install', {
    waitUntil(value: Promise<unknown>) {
      offlineWait = value;
    },
  });
  await offlineWait;
  const offline = await fetchThrough(
    offlineWorker,
    fetchRequest('/library/ast_1', { mode: 'navigate' }),
  );
  assert.equal(offline.intercepted, true);
  assert.equal(offline.response.body, 'cached:/offline.html');
});

test('worker serves precached files cache-first without network', async () => {
  const worker = loadWorker(['/index.html', '/icons/icon-192.png'], 'v1');
  let wait: Promise<unknown> | undefined;
  worker.dispatch('install', {
    waitUntil(value: Promise<unknown>) {
      wait = value;
    },
  });
  await wait;

  const result = await fetchThrough(worker, fetchRequest('/icons/icon-192.png'));
  assert.equal(result.intercepted, true);
  assert.equal(result.response.body, 'cached:/icons/icon-192.png');
  assert.deepEqual(worker.calls.fetched, []);

  const withQuery = await fetchThrough(worker, fetchRequest('/index.html?utm=1'));
  assert.equal(withQuery.response.body, 'cached:/index.html');
  assert.deepEqual(worker.calls.fetched, []);
});

test('worker fetches uncached static files without caching them', async () => {
  const worker = loadWorker(['/index.html'], 'v1');
  let wait: Promise<unknown> | undefined;
  worker.dispatch('install', {
    waitUntil(value: Promise<unknown>) {
      wait = value;
    },
  });
  await wait;

  const result = await fetchThrough(worker, fetchRequest('/uncached.js'));
  assert.equal(result.intercepted, true);
  assert.equal(result.response.body, 'network:https://app.test/uncached.js');
  assert.deepEqual(worker.calls.fetched, ['https://app.test/uncached.js']);
  const cache = await worker.cache();
  assert.equal(await cache.match({ url: 'https://app.test/uncached.js' }), undefined);
});

// ---------------------------------------------------------------------------
// PWA update controller (framework-free logic behind usePwaUpdate)
// ---------------------------------------------------------------------------

interface FakeWorker {
  state: string;
  messages: unknown[];
  postMessage(message: unknown): void;
  addEventListener(type: string, fn: () => void): void;
  emit(type: string): void;
}

function fakeWorker(state = 'installing'): FakeWorker {
  const listeners: Record<string, Array<() => void>> = {};
  return {
    state,
    messages: [],
    postMessage(message: unknown) {
      this.messages.push(message);
    },
    addEventListener(type: string, fn: () => void) {
      (listeners[type] ??= []).push(fn);
    },
    emit(type: string) {
      for (const fn of listeners[type] ?? []) fn();
    },
  };
}

interface FakeRegistration {
  waiting: FakeWorker | null;
  installing: FakeWorker | null;
  addEventListener(type: string, fn: () => void): void;
  emit(type: string): void;
}

function fakeRegistration(): FakeRegistration {
  const listeners: Record<string, Array<() => void>> = {};
  return {
    waiting: null,
    installing: null,
    addEventListener(type: string, fn: () => void) {
      (listeners[type] ??= []).push(fn);
    },
    emit(type: string) {
      for (const fn of listeners[type] ?? []) fn();
    },
  };
}

interface FakeContainer {
  controller: object | null;
  registerCalls: Array<{ scriptURL: string; options: unknown }>;
  register(scriptURL: string, options: unknown): Promise<FakeRegistration>;
  addEventListener(type: string, fn: () => void): void;
  removeEventListener(type: string, fn: () => void): void;
  emit(type: string): void;
  listenerCount(type: string): number;
}

function fakeContainer(registration: FakeRegistration): FakeContainer {
  const listeners: Record<string, Array<() => void>> = {};
  return {
    controller: null,
    registerCalls: [],
    register(scriptURL: string, options: unknown) {
      this.registerCalls.push({ scriptURL, options });
      return Promise.resolve(registration);
    },
    addEventListener(type: string, fn: () => void) {
      (listeners[type] ??= []).push(fn);
    },
    removeEventListener(type: string, fn: () => void) {
      listeners[type] = (listeners[type] ?? []).filter((item) => item !== fn);
    },
    emit(type: string) {
      for (const fn of listeners[type] ?? []) fn();
    },
    listenerCount(type: string) {
      return (listeners[type] ?? []).length;
    },
  };
}

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

test('update controller registers /sw.js only in production with serviceWorker support', async () => {
  const registration = fakeRegistration();
  const container = fakeContainer(registration);
  const reloads: number[] = [];

  createPwaUpdateController({
    isProduction: false,
    container: container,
    reload: () => reloads.push(1),
  });
  await tick();
  assert.equal(container.registerCalls.length, 0, 'must not register outside production');

  createPwaUpdateController({
    isProduction: true,
    container: null,
    reload: () => reloads.push(1),
  });
  await tick();

  const prodContainer = fakeContainer(fakeRegistration());
  createPwaUpdateController({
    isProduction: true,
    container: prodContainer,
    reload: () => reloads.push(1),
  });
  await tick();
  assert.deepEqual(prodContainer.registerCalls, [
    { scriptURL: '/sw.js', options: { scope: '/', updateViaCache: 'none' } },
  ]);
});

test('update controller shows no banner on first-ever install without a controller', async () => {
  const registration = fakeRegistration();
  const installing = fakeWorker('installing');
  registration.installing = installing;
  const container = fakeContainer(registration);
  container.controller = null;

  const controller = createPwaUpdateController({
    isProduction: true,
    container: container,
    reload: () => {},
  });
  await tick();
  installing.state = 'installed';
  installing.emit('statechange');
  registration.waiting = installing;
  registration.emit('updatefound');
  assert.equal(controller.isUpdateReady(), false);
});

test('update controller flags an update when a new worker installs under an existing controller', async () => {
  const registration = fakeRegistration();
  const container = fakeContainer(registration);
  container.controller = {};
  const notifications: boolean[] = [];

  const controller = createPwaUpdateController({
    isProduction: true,
    container: container,
    reload: () => {},
  });
  controller.subscribe(() => notifications.push(controller.isUpdateReady()));
  await tick();

  const worker = fakeWorker('installing');
  registration.installing = worker;
  registration.emit('updatefound');
  assert.equal(controller.isUpdateReady(), false, 'not ready before installed');

  worker.state = 'installed';
  registration.waiting = worker;
  worker.emit('statechange');
  assert.equal(controller.isUpdateReady(), true);
  assert.deepEqual(notifications, [true]);

  controller.dismiss();
  assert.equal(controller.isUpdateReady(), false);
  assert.deepEqual(notifications, [true, false]);
});

test('update controller adopts an already-waiting worker when a controller exists', async () => {
  const waiting = fakeWorker('installed');
  const registration = fakeRegistration();
  registration.waiting = waiting;
  const container = fakeContainer(registration);
  container.controller = {};

  const controller = createPwaUpdateController({
    isProduction: true,
    container: container,
    reload: () => {},
    schedule: () => 1,
    cancelSchedule: () => {},
  });
  await tick();
  assert.equal(controller.isUpdateReady(), true);

  controller.applyUpdate();
  assert.deepEqual(waiting.messages, [{ type: 'SKIP_WAITING' }]);
  controller.dispose();
});

test('applyUpdate posts SKIP_WAITING, reloads once on controllerchange, and cancels the fallback', async () => {
  const waiting = fakeWorker('installed');
  const registration = fakeRegistration();
  registration.waiting = waiting;
  const container = fakeContainer(registration);
  container.controller = {};
  const scheduled: Array<{ callback: () => void; ms: number; cancelled: boolean }> = [];
  const reloads: number[] = [];

  const controller = createPwaUpdateController({
    isProduction: true,
    container: container,
    reload: () => reloads.push(1),
    schedule: (callback, ms) => {
      scheduled.push({ callback, ms, cancelled: false });
      return scheduled.length;
    },
    cancelSchedule: (id) => {
      const item = scheduled[Number(id) - 1];
      if (item) item.cancelled = true;
    },
  });
  await tick();
  assert.equal(controller.isUpdateReady(), true);

  controller.applyUpdate();
  assert.deepEqual(waiting.messages, [{ type: 'SKIP_WAITING' }]);
  assert.equal(scheduled.length, 1);
  assert.equal(scheduled[0].ms, 3000);
  assert.deepEqual(reloads, [], 'does not reload before the new worker takes control');

  container.emit('controllerchange');
  assert.deepEqual(reloads, [1]);
  assert.equal(scheduled[0].cancelled, true);

  container.emit('controllerchange');
  scheduled[0].callback();
  assert.deepEqual(reloads, [1], 'never reloads more than once');
});

test('applyUpdate falls back to a single reload after 3s without controllerchange', async () => {
  const waiting = fakeWorker('installed');
  const registration = fakeRegistration();
  registration.waiting = waiting;
  const container = fakeContainer(registration);
  container.controller = {};
  const scheduled: Array<{ callback: () => void; ms: number }> = [];
  const reloads: number[] = [];

  const controller = createPwaUpdateController({
    isProduction: true,
    container: container,
    reload: () => reloads.push(1),
    schedule: (callback, ms) => {
      scheduled.push({ callback, ms });
      return scheduled.length;
    },
    cancelSchedule: () => {},
  });
  await tick();
  controller.applyUpdate();
  assert.deepEqual(reloads, []);
  assert.equal(scheduled.length, 1);
  assert.equal(scheduled[0].ms, 3000);

  scheduled[0].callback();
  assert.deepEqual(reloads, [1]);
  container.emit('controllerchange');
  assert.deepEqual(reloads, [1]);
});

test('dispose removes the controllerchange listener', async () => {
  const registration = fakeRegistration();
  const container = fakeContainer(registration);
  const controller = createPwaUpdateController({
    isProduction: true,
    container: container,
    reload: () => {},
  });
  await tick();
  assert.equal(container.listenerCount('controllerchange'), 1);
  controller.dispose();
  assert.equal(container.listenerCount('controllerchange'), 0);
});

// ---------------------------------------------------------------------------
// Wiring and markup
// ---------------------------------------------------------------------------

test('index.html links manifest, favicon, apple-touch-icon and sets theme-color', () => {
  const html = readFileSync('index.html', 'utf8');
  assert.ok(html.includes('rel="manifest" href="/manifest.webmanifest"'));
  assert.ok(html.includes('rel="icon" href="/favicon.svg"'));
  assert.ok(html.includes('rel="apple-touch-icon" href="/icons/apple-touch-icon.png"'));
  assert.ok(html.includes('name="theme-color" content="#0B0E0B"'));
});

test('Shell renders UpdateBanner above shell content when an update is ready', () => {
  const src = readFileSync('src/app/Shell.tsx', 'utf8');
  assert.ok(src.includes('usePwaUpdate()'));
  assert.ok(src.includes('updateReady ? <UpdateBanner'));
  assert.ok(src.includes('onApply={applyUpdate}'));
  assert.ok(src.includes('onDismiss={dismiss}'));
});

test('UpdateBanner has exact copy and buttons wired to callbacks', () => {
  const src = readFileSync('src/app/UpdateBanner.tsx', 'utf8');
  assert.ok(src.includes('A new version of Open Field is ready.'));
  assert.ok(src.includes('Reload now'));
  assert.ok(src.includes('Later'));
  assert.ok(src.includes('onClick={onApply}'));
  assert.ok(src.includes('onClick={onDismiss}'));
  assert.ok(src.includes('role="status"'));
});

test('app stylesheet styles the update banner', () => {
  const css = readFileSync('src/styles/app.css', 'utf8');
  assert.ok(css.includes('.update-banner {'));
  assert.ok(css.includes('.update-banner p'));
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
