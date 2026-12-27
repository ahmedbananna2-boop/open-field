export function generateServiceWorker(precache: string[], version: string): string {
  const source = `
const VERSION = __VERSION__;
const PRECACHE = __PRECACHE__;
const CACHE_PREFIX = 'open-field-shell-';
const CACHE = CACHE_PREFIX + VERSION;

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE).then((c) => c.addAll(PRECACHE)).then(() => {})
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((names) => Promise.all(
        names
          .filter((n) => n.startsWith(CACHE_PREFIX) && n !== CACHE)
          .map((n) => caches.delete(n))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname === '/api') return;
  if (event.request.mode === 'navigate') {
    event.respondWith(
      fetch(event.request).catch(() => caches.open(CACHE).then((c) => c.match('/offline.html')))
    );
    return;
  }
  event.respondWith(
    caches.open(CACHE).then((c) => c.match(event.request, { ignoreSearch: true })).then((match) => {
      if (match) return match;
      return fetch(event.request);
    })
  );
});
`;
  return source
    .replace('__VERSION__', () => JSON.stringify(version))
    .replace('__PRECACHE__', () => JSON.stringify(precache));
}
