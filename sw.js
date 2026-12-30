/* Офлайн-кэш для PWA «Пары» */
const CACHE_NAME = 'pary-shell-v39';
const ASSETS = [
  './',
  './index.html',
  './privacy.html',
  './styles.css',
  './app.js',
  './preset.js',
  './ai-config.js',
  './admin-config.js',
  './net.js',
  './vendor/qrcode.js',
  './vendor/leaflet/leaflet.css',
  './vendor/leaflet/leaflet.js',
  './manifest.webmanifest',
  './icons/icon-192.png',
  './icons/icon-512.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(ASSETS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // Сначала сеть — обновления видны сразу после перезагрузки.
  // Если сети нет, отдаём кэш (для переходов по страницам — index.html).
  const isNavigate = req.mode === 'navigate';
  event.respondWith(
    fetch(req)
      .then((resp) => {
        if (resp && resp.ok) {
          const isAppPage = isNavigate && (url.pathname.endsWith('/') || url.pathname.endsWith('/index.html'));
          // admin.html не должен перезаписывать кэш главной страницы приложения.
          const key = isNavigate ? (isAppPage ? './index.html' : null) : req;
          if (key) {
            const copy = resp.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(key, copy)).catch(() => {});
          }
        }
        return resp;
      })
      .catch(() => caches.match(isNavigate ? './index.html' : req, { ignoreSearch: true })
        .then((cached) => cached || Response.error()))
  );
});
