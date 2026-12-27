const CACHE_NAME = 'ember-v3';
const MAX_CACHE_ENTRIES = 40;
const PRECACHE_URLS = [
  './',
  './index.html',
  './manifest.json',
  './icon.svg',
  'https://sazzadcheju49.github.io/portal-app/portalBridge.js?v=1',
  'https://sazzadcheju49.github.io/portal-app/dataSync.js?v=1'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(PRECACHE_URLS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys
          .filter((k) => k.startsWith('ember-') && k !== CACHE_NAME)
          .map((k) => caches.delete(k))
      ))
      .then(() => self.clients.claim())
  );
});

async function trimCache(cache) {
  const keys = await cache.keys();
  if (keys.length <= MAX_CACHE_ENTRIES) return;
  const keep = new Set(PRECACHE_URLS.map((u) => new URL(u, self.location.href).href));
  let excess = keys.length - MAX_CACHE_ENTRIES;
  for (let i = 0; i < keys.length && excess > 0; i++) {
    if (!keep.has(keys[i].url)) {
      await cache.delete(keys[i]);
      excess--;
    }
  }
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  if (req.mode === 'navigate') {
    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        const hit = (await cache.match(req, { ignoreSearch: true })) ||
          (await cache.match('./index.html'));
        if (hit) return hit;
        try {
          const fresh = await fetch(req);
          if (fresh && fresh.ok) {
            await cache.put('./index.html', fresh.clone());
          }
          return fresh;
        } catch (err) {
          const fallback = await cache.match('./index.html');
          if (fallback) return fallback;
          throw err;
        }
      })
    );
    return;
  }

  event.respondWith(
    caches.open(CACHE_NAME).then(async (cache) => {
      const hit = await cache.match(req);
      if (hit) return hit;
      const fresh = await fetch(req);
      if (fresh && fresh.ok && fresh.type === 'basic') {
        await cache.put(req, fresh.clone());
        await trimCache(cache);
      }
      return fresh;
    })
  );
});
