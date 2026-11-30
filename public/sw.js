'use strict';

const CACHE_NAME = 'vrap-pwa-v1';
const PRECACHE_URLS = [
  '/offline.html',
  '/assets/icon-192.png',
  '/assets/vrap-logo.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(PRECACHE_URLS))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

function isCacheFirstStaticAsset(url) {
  const { pathname, search } = url;
  if ((pathname.startsWith('/css/') || pathname.startsWith('/js/')) && /[?&]v=[0-9a-f]{6,64}/i.test(search)) {
    return true;
  }
  return pathname.startsWith('/assets/') || pathname.startsWith('/vendor/');
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // Never cache dynamic API, MCP, manifest, service worker, or unversioned CSS/JS
  if (
    url.pathname.startsWith('/api/') ||
    url.pathname.startsWith('/mcp') ||
    url.pathname === '/sw.js' ||
    url.pathname === '/manifest.webmanifest' ||
    ((url.pathname === '/css/app.css' || url.pathname === '/js/app.js') && !/[?&]v=[0-9a-f]{6,64}/i.test(url.search))
  ) {
    return;
  }

  // Navigations: Network-First so SSR HTML and asset hashes stay fresh; offline fallback if disconnected
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res && res.ok) {
            const clone = res.clone();
            caches.open(CACHE_NAME).then((c) => c.put(req, clone)).catch(() => {});
          }
          return res;
        })
        .catch(() => caches.match(req).then((hit) => hit || caches.match('/offline.html'))),
    );
    return;
  }

  // Immutable hashed assets, icons, and MapLibre vendor bundle: Cache-First
  if (isCacheFirstStaticAsset(url)) {
    event.respondWith(
      caches.match(req).then(
        (cached) =>
          cached ||
          fetch(req).then((res) => {
            if (res && res.ok) {
              const clone = res.clone();
              caches.open(CACHE_NAME).then((c) => c.put(req, clone)).catch(() => {});
            }
            return res;
          }),
      ),
    );
  }
});
