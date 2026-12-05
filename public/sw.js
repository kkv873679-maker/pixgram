const CACHE_NAME = 'pixgram-shell-v5.0.03-r1';
const SHELL_ASSETS = [
  '/',
  '/index.html',
  '/manifest.webmanifest',
  '/css/tokens.css',
  '/css/app.css',
  '/js/config.js',
  '/js/main.js',
  '/js/api.js',
  '/js/state.js',
  '/js/utils.js',
  '/js/icons.js',
  '/js/components/cameraStudio.js',
  '/js/components/instaExtras.js',
  '/js/components/postCard.js',
  '/js/components/modals.js',
  '/js/components/musicPicker.js',
  '/js/components/postDetailModal.js',
  '/js/components/storiesTray.js',
  '/js/components/storyViewer.js',
  '/js/components/updateChecker.js',
  '/js/components/videoCall.js',
  '/js/views/auth.js',
  '/js/views/feed.js',
  '/js/views/explore.js',
  '/js/views/reels.js',
  '/js/views/create.js',
  '/js/views/profile.js',
  '/js/views/notifications.js',
  '/js/views/messages.js',
  '/js/views/ai.js',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL_ASSETS)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (
    url.pathname.startsWith('/api/') ||
    url.pathname.startsWith('/uploads/') ||
    url.pathname.startsWith('/apk-assets/') ||
    url.pathname.startsWith('/owner') ||
    request.headers.has('range')
  ) {
    return;
  }

  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request).catch(() => caches.match('/index.html'))
    );
    return;
  }

  if (url.pathname.endsWith('.js') || url.pathname.endsWith('.css')) {
    event.respondWith(
      fetch(request)
        .then((networkRes) => {
          if (networkRes && networkRes.status === 200) {
            const clone = networkRes.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, clone));
          }
          return networkRes;
        })
        .catch(() => caches.match(request))
    );
    return;
  }

  event.respondWith(
    caches.match(request).then((cached) => {
      const fetchPromise = fetch(request)
        .then((networkRes) => {
          if (networkRes && networkRes.status === 200) {
            const clone = networkRes.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, clone));
          }
          return networkRes;
        })
        .catch(() => cached);
      return cached || fetchPromise;
    })
  );
});
