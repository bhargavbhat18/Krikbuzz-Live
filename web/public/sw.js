const SHELL_CACHE = 'krikbuzz-shell-v1';
const SCORECARD_CACHE = 'krikbuzz-scorecard-v1';
const SHELL_URLS = ['/', '/manifest.webmanifest'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then((cache) => cache.addAll(SHELL_URLS))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k !== SHELL_CACHE && k !== SCORECARD_CACHE)
            .map((k) => caches.delete(k)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

function shouldNeverCache(request, url) {
  if (request.method !== 'GET') return true;
  if (request.headers.has('authorization')) return true;
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return true;
  const path = url.pathname;
  if (path.startsWith('/api/auth/')) return true;
  if (path.startsWith('/ws')) return true;
  if (/^\/api\/matches\/[^/]+\/(chat|ask|predictions|push|simulate)/.test(path)) return true;
  return false;
}

function isPublicScorecardGet(request, url) {
  return (
    request.method === 'GET' &&
    !request.headers.has('authorization') &&
    /^\/api\/matches\/[^/]+\/scorecard$/.test(url.pathname)
  );
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  let url;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }

  if (shouldNeverCache(request, url)) return;

  // Network-first for public scorecard GETs so offline reloads can still read the last saved copy.
  if (isPublicScorecardGet(request, url)) {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response && response.ok && response.status === 200) {
            const copy = response.clone();
            caches.open(SCORECARD_CACHE).then((cache) => cache.put(request, copy)).catch(() => {});
          }
          return response;
        })
        .catch(() => caches.open(SCORECARD_CACHE).then((cache) => cache.match(request))),
    );
    return;
  }

  // Only cache same-origin app shell navigations and static Next.js assets.
  if (url.origin !== self.location.origin) return;

  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response && response.ok && response.status === 200) {
            const copy = response.clone();
            caches.open(SHELL_CACHE).then((cache) => cache.put(request, copy)).catch(() => {});
          }
          return response;
        })
        .catch(() =>
          caches.open(SHELL_CACHE).then(async (cache) => {
            return (await cache.match(request)) || (await cache.match('/'));
          }),
        ),
    );
    return;
  }

  if (url.pathname.startsWith('/_next/static/') || url.pathname === '/manifest.webmanifest') {
    event.respondWith(
      caches.open(SHELL_CACHE).then(async (cache) => {
        const cached = await cache.match(request);
        const networkPromise = fetch(request)
          .then((response) => {
            if (response && response.ok && response.status === 200) {
              cache.put(request, response.clone()).catch(() => {});
            }
            return response;
          })
          .catch(() => cached);
        return cached || networkPromise;
      }),
    );
  }
});

self.addEventListener('push', (event) => {
  if (!event.data) return;
  let payload = {};
  try {
    payload = event.data.json();
  } catch {
    payload = { title: 'Wicket!', body: event.data.text() };
  }

  const title = payload.title || 'WICKET! Krikbuzz Live';
  const options = {
    body: payload.body || 'A wicket just fell.',
    tag: payload.seq ? `wicket-${payload.seq}` : 'wicket',
    data: { url: payload.url || '/' },
  };

  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl = (event.notification.data && event.notification.data.url) || '/';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if ('focus' in client) return client.focus();
      }
      if (self.clients.openWindow) return self.clients.openWindow(targetUrl);
    }),
  );
});
