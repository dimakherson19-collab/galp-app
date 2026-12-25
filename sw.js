/**
 * GALP v0.9 — Offline Service Worker (galpOS 1.0 / CMegaRuntime2B)
 * Забезпечує повну офлайн-роботу архіву, ядра CMegaRuntime2B та WASM.
 */

const CACHE_VERSION = 'galp-offline-v2b-2';
const RUNTIME_CACHE = 'galp-runtime-v2b-2';

const PRECACHE_URLS = [
  '/',
  '/manifest.json',
  '/icon.png',
  '/pwa-192x192.png',
  '/pwa-512x512.png',
  '/apple-touch-icon.png',
  '/CMegaRuntime2B/manifest.json',
  '/CMegaRuntime2B/bridge.mjs',
  '/CMegaRuntime2B/core.mjs',
  '/CMegaRuntime2B/perf/scheduler.mjs',
  '/CMegaRuntime2B/network/client.mjs',
  '/CMegaRuntime2B/wasm/cmega_kernel.wasm',
  '/galp_gleam/galp_router.mjs',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_VERSION).then(async (cache) => {
      await Promise.allSettled(
        PRECACHE_URLS.map(async (url) => {
          const res = await fetch(url, { cache: 'no-store' });
          if (res && res.ok) {
            await cache.put(url, res);
          }
        })
      );
    }).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((key) => key !== CACHE_VERSION && key !== RUNTIME_CACHE)
          .map((key) => caches.delete(key))
      )
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // API запити: не кешуємо, в офлайні повертаємо структурований JSON 503
  if (url.pathname.startsWith('/api/')) {
    event.respondWith(
      fetch(req).catch(() =>
        new Response(
          JSON.stringify({ ok: false, offline: true, reason: 'Офлайн-режим: сервер недоступний.' }),
          {
            status: 503,
            headers: {
              'Content-Type': 'application/json; charset=utf-8',
              'Cache-Control': 'no-store',
            },
          }
        )
      )
    );
    return;
  }

  // Навігація (HTML): Network-First з резервним відкриттям кешованої головної сторінки
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(CACHE_VERSION).then((cache) => cache.put('/', copy)).catch(() => {});
          }
          return res;
        })
        .catch(async () => {
          const cachedRoot = await caches.match('/');
          if (cachedRoot) return cachedRoot;
          const cachedIndex = await caches.match('/index.html');
          if (cachedIndex) return cachedIndex;
          return new Response(
            '<!DOCTYPE html><html lang="uk"><head><meta charset="utf-8"><title>GALP — Офлайн</title></head><body style="background:#090d16;color:#f3f4f6;font-family:sans-serif;padding:24px;"><h1>GALP зараз офлайн</h1><p>Підключіться до інтернету хоча б один раз, щоб кешувати архів для офлайн-роботи.</p></body></html>',
            { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
          );
        })
    );
    return;
  }

  // Статика, CMegaRuntime2B (.mjs / .wasm), іконки, стилі: Cache-First + фонове оновлення
  const isCacheableStatic =
    url.pathname.startsWith('/CMegaRuntime2B/') ||
    url.pathname.startsWith('/galp_gleam/') ||
    url.pathname.startsWith('/assets/') ||
    /\.(mjs|js|css|wasm|png|svg|ico|json|woff2?)$/i.test(url.pathname);

  if (isCacheableStatic) {
    event.respondWith(
      caches.match(req, { ignoreSearch: true }).then((cached) => {
        const networkFetch = fetch(req)
          .then((res) => {
            if (res && res.ok) {
              const copy = res.clone();
              const bucket =
                url.pathname.startsWith('/CMegaRuntime2B/') || url.pathname.startsWith('/galp_gleam/')
                  ? CACHE_VERSION
                  : RUNTIME_CACHE;
              caches.open(bucket).then((cache) => cache.put(req, copy)).catch(() => {});
            }
            return res;
          })
          .catch(() => cached);

        return cached || networkFetch;
      })
    );
  }
});