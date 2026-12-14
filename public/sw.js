const CACHE_NAME = 'ermate-cache-v5';
const ASSETS_TO_CACHE = [
  '/app/index.html',
  '/favicon-v4.png',
  '/pwa-192.png',
  '/pwa-512.png',
  '/pwa-maskable-512.png',
  '/icon-192.png',
  '/icon-512.png',
  '/logo.png'
];

// On install, pre-cache core app shell assets (never cache the public landing page "/")
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      return cache.addAll(ASSETS_TO_CACHE).catch((err) => {
        console.warn('[Service Worker] Pre-cache skipped or errored during dev build:', err);
      });
    })
  );
  self.skipWaiting();
});

// Listen for message events (e.g. SKIP_WAITING from useAppUpdate)
self.addEventListener('message', (event) => {
  if (event.data?.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

// Clean up old caches on activate
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((cacheNames) => {
      return Promise.all(
        cacheNames.map((cache) => {
          if (cache !== CACHE_NAME) {
            return caches.delete(cache);
          }
        })
      );
    })
  );
  self.clients.claim();
});

// Network-first for app shell/assets; never cache "/" or static legal/pricing pages
self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;

  const url = event.request.url;
  if (url.includes('/api/') || url.includes('/__/') || url.includes('firestore.googleapis.com') || url.includes('identitytoolkit.googleapis.com')) {
    return;
  }

  const parsedUrl = new URL(url);
  if (
    parsedUrl.pathname === '/' ||
    parsedUrl.pathname === '/index.html' ||
    parsedUrl.pathname === '/pricing.html' ||
    parsedUrl.pathname === '/terms.html' ||
    parsedUrl.pathname === '/privacy.html' ||
    parsedUrl.pathname === '/refund.html' ||
    parsedUrl.pathname === '/contact.html' ||
    parsedUrl.pathname === '/about.html'
  ) {
    return;
  }

  event.respondWith(
    fetch(event.request)
      .then((networkResponse) => {
        if (networkResponse && networkResponse.status === 200 && networkResponse.type === 'basic') {
          const responseToCache = networkResponse.clone();
          caches.open(CACHE_NAME).then((cache) => {
            cache.put(event.request, responseToCache);
          });
        }
        return networkResponse;
      })
      .catch(() => {
        return caches.match(event.request).then((cachedResponse) => {
          if (cachedResponse) {
            return cachedResponse;
          }
          if (parsedUrl.pathname.startsWith('/app') && event.request.headers.get('accept')?.includes('text/html')) {
            return caches.match('/app/index.html');
          }
        });
      })
  );
});