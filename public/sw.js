/* Krikbuzz Live — custom service worker (PWA offline shell + wicket push notifications).
 *
 * Caching strategy:
 *  - Navigations: network-first, cache the last successful HTML as an offline fallback.
 *  - Immutable Next.js build assets + icons: cache-first (stale-while-revalidate in background).
 *  - Everything else (API, /ws) is left alone — the live stream is never served from cache.
 *
 * Push:
 *  - Server sends { title, body, url, tag, seq, matchId } on every wicket.
 *  - notificationclick focuses an existing tab (or opens a new one) at the payload URL.
 */
const VERSION = 'krikbuzz-v2';
const SHELL_CACHE = `${VERSION}-shell`;
const STATIC_CACHE = `${VERSION}-static`;
const PAGES_CACHE = `${VERSION}-pages`;

const PRECACHE = [
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/icon-maskable-512.png',
  '/manifest.webmanifest',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(SHELL_CACHE);
      await Promise.allSettled(PRECACHE.map((url) => cache.add(new Request(url, { cache: 'reload' }))));
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys.filter((key) => !key.startsWith(VERSION)).map((key) => caches.delete(key)),
      );
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

function isStaticAsset(url) {
  return (
    url.pathname.startsWith('/_next/static/') ||
    url.pathname.startsWith('/icons/') ||
    url.pathname === '/manifest.webmanifest' ||
    url.pathname === '/favicon.ico' ||
    url.pathname === '/icon.svg'
  );
}

async function handleNavigation(request) {
  const pages = await caches.open(PAGES_CACHE);
  try {
    const response = await fetch(request);
    if (response && response.ok) {
      pages.put(request, response.clone()).catch(() => {});
      // Also keep it under its pathname so query strings / RSC variants still fall back cleanly.
      const url = new URL(request.url);
      if (url.pathname === '/') pages.put('/', response.clone()).catch(() => {});
    }
    return response;
  } catch (err) {
    const cached =
      (await pages.match(request, { ignoreSearch: true })) ||
      (await pages.match('/')) ||
      (await caches.match('/'));
    if (cached) return cached;
    return new Response(
      '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Offline · Krikbuzz Live</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f6f7f9;color:#0f172a;font-family:system-ui,sans-serif;text-align:center;padding:24px}main{max-width:420px}h1{font-size:20px;margin:0 0 8px}p{color:#475569;font-size:14px;line-height:1.6}a{color:#d81f26;font-weight:600}</style></head><body><main><h1>You are offline</h1><p>Krikbuzz needs one online visit to save the scorecard for offline viewing. Reconnect and reload to see the live match, or open the <a href="/">live scores &amp; news</a> you already visited.</p></main></body></html>',
      { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } },
    );
  }
}

async function handleStatic(request) {
  const cache = await caches.open(STATIC_CACHE);
  const cached = await cache.match(request);
  const network = fetch(request)
    .then((response) => {
      if (response && response.ok) cache.put(request, response.clone()).catch(() => {});
      return response;
    })
    .catch(() => null);
  if (cached) return cached;
  const response = await network;
  return response || Response.error();
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname === '/ws') return;

  if (request.mode === 'navigate') {
    event.respondWith(handleNavigation(request));
    return;
  }
  if (isStaticAsset(url)) {
    event.respondWith(handleStatic(request));
  }
});

/* ── Wicket push notifications ─────────────────────────────────────────── */

self.addEventListener('push', (event) => {
  let payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch {
    payload = { body: event.data ? event.data.text() : 'Wicket!' };
  }
  const title = payload.title || 'Wicket! 🏏';
  const options = {
    body: payload.body || 'A wicket has fallen — tap to open the live match centre.',
    icon: '/icons/icon-192.png',
    badge: '/icons/icon-192.png',
    tag: payload.tag || 'krikbuzz-wicket',
    renotify: true,
    timestamp: Date.now(),
    data: {
      url: payload.url || '/',
      seq: payload.seq ?? null,
      matchId: payload.matchId ?? null,
    },
    vibrate: [120, 60, 120],
  };
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl = (event.notification.data && event.notification.data.url) || '/';
  event.waitUntil(
    (async () => {
      const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const client of all) {
        if ('focus' in client) {
          try {
            if ('navigate' in client && new URL(client.url).pathname !== targetUrl) {
              await client.navigate(targetUrl);
            }
          } catch {
            // cross-origin or navigation unsupported — focus as-is
          }
          return client.focus();
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
      return undefined;
    })(),
  );
});
