/**
 * AETHER // Offline-First Service Worker (iPadOS / Safari optimized)
 * Strictly scoped to CACHE_PREFIX so unrelated origin caches are never deleted.
 */
const CACHE_PREFIX = 'aether-offline-';
const CACHE_VERSION = 'aether-offline-v7';
const APP_SHELL = [
  '/',
  '/index.html',
  '/manifest.webmanifest',
  '/css/fonts.css',
  '/css/aod-modules.css?v=7',
  '/fonts/space-grotesk-latin.woff2',
  '/fonts/jetbrains-mono-latin.woff2',
  '/js/aether-runtime.js?v=7',
  '/js/aod-engines.js?v=7',
  '/js/aod-views.js?v=7',
  '/js/aether-app.js?v=7',
  '/wasm/aether_core.wasm',
  '/icon.svg',
  '/icons/apple-touch-icon.png',
  '/icons/pwa-192x192.png',
  '/icons/pwa-512x512.png',
  '/icons/pwa-maskable-512x512.png',
];

function isAppCacheKey(key) {
  return typeof key === 'string' && key.startsWith(CACHE_PREFIX);
}

async function safeCachePut(cache, req, res) {
  try {
    if (res && res.status === 200) {
      await cache.put(req, res);
    }
  } catch {
    // Ignore quota or opaque-response write errors safely
  }
}

async function precacheShell() {
  const cache = await caches.open(CACHE_VERSION);
  await Promise.all(
    APP_SHELL.map(async (url) => {
      try {
        const res = await fetch(new Request(url, { cache: 'reload' }));
        await safeCachePut(cache, url, res);
      } catch {
        // Keep install resilient if an optional asset temporarily fails
      }
    })
  );
  return cache;
}

async function computeCacheStats() {
  const cache = await caches.open(CACHE_VERSION);
  const keys = await cache.keys();
  let cacheBytes = 0;
  let wasmCached = false;

  for (const req of keys) {
    if (req.url.endsWith('.wasm')) wasmCached = true;
    const res = await cache.match(req);
    if (res) {
      try {
        const blob = await res.clone().blob();
        cacheBytes += blob.size;
      } catch {
        // ignore unreadable opaque responses
      }
    }
  }

  return {
    cacheName: CACHE_VERSION,
    assetCount: keys.length,
    cacheBytes,
    wasmCached,
  };
}

self.addEventListener('install', (event) => {
  event.waitUntil(precacheShell().then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => isAppCacheKey(k) && k !== CACHE_VERSION)
            .map((k) => caches.delete(k))
        )
      )
      .then(() => self.clients.claim())
      .then(() =>
        self.clients.matchAll({ type: 'window', includeUncontrolled: false }).then((clients) => {
          clients.forEach((client) => {
            try {
              client.postMessage({ type: 'SW_UPDATED', cacheVersion: CACHE_VERSION });
            } catch {
              // ignore closed client
            }
          });
        })
      )
  );
});

self.addEventListener('message', (event) => {
  const port = event.ports && event.ports[0];
  const type = event.data && event.data.type;
  if (!port || !type) return;

  if (type === 'GET_CACHE_STATS') {
    event.waitUntil(
      computeCacheStats()
        .then((stats) => port.postMessage({ ok: true, ...stats }))
        .catch(() => port.postMessage({ ok: false, assetCount: 0, cacheBytes: 0, wasmCached: false }))
    );
    return;
  }

  if (type === 'REFRESH_CACHE') {
    event.waitUntil(
      precacheShell()
        .then(() => computeCacheStats())
        .then((stats) => port.postMessage({ ok: true, ...stats }))
        .catch(() => port.postMessage({ ok: false }))
    );
    return;
  }

  if (type === 'CLEAR_CACHE') {
    event.waitUntil(
      caches.keys()
        .then((keys) => Promise.all(keys.filter(isAppCacheKey).map((k) => caches.delete(k))))
        .then(() => port.postMessage({ ok: true, assetCount: 0, cacheBytes: 0, wasmCached: false }))
        .catch(() => port.postMessage({ ok: false }))
    );
  }
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // Always bypass live diagnostic API routes and Netlify Functions
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/.netlify/functions/')) return;

  // Network-first with cache fallback for HTML navigation
  if (req.mode === 'navigate' || url.pathname === '/' || url.pathname.endsWith('.html')) {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res && res.status === 200) {
            const clone = res.clone();
            caches.open(CACHE_VERSION).then((c) => safeCachePut(c, '/index.html', clone)).catch(() => {});
          }
          return res;
        })
        .catch(async () => {
          const cached = await caches.match(req);
          if (cached) return cached;
          return (await caches.match('/index.html')) || (await caches.match('/'));
        })
    );
    return;
  }

  // Network-first with cache fallback for mutable JS/CSS so runtime modules never skew across upgrades
  if (url.pathname.endsWith('.js') || url.pathname.endsWith('.css')) {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res && res.status === 200) {
            const clone = res.clone();
            caches.open(CACHE_VERSION).then((c) => safeCachePut(c, req, clone)).catch(() => {});
          }
          return res;
        })
        .catch(async () => {
          const cached = await caches.match(req);
          if (cached) return cached;
          return new Response('Offline', { status: 503, statusText: 'Offline' });
        })
    );
    return;
  }

  // Cache-first strategy for immutable Wasm, local fonts, manifest, and icons
  event.respondWith(
    caches.match(req).then((cached) => {
      if (cached) return cached;
      return fetch(req)
        .then((res) => {
          if (res && res.status === 200) {
            const clone = res.clone();
            caches.open(CACHE_VERSION).then((c) => safeCachePut(c, req, clone)).catch(() => {});
          }
          return res;
        })
        .catch(() => new Response('Offline', { status: 503, statusText: 'Offline' }));
    })
  );
});
