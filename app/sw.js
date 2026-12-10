/* Minimal service worker: caches the static app shell so the app opens offline.
   Only same-origin GET requests are handled. Calls to the AI providers (other
   origins, POST) never pass through the cache, so no answers or keys are stored. */
const CACHE = 'geo-engine-shell-v1';
const SHELL = ['./', 'index.html', 'styles.css', 'data.js', 'i18n.js', 'core.js', 'charts.js',
  'monitor.js', 'app.js', 'pwa.js', 'manifest.webmanifest', 'icon.svg', 'icon-maskable.svg'];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
  event.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

// Network first (a fresh deploy shows up at once), the cached shell when offline.
self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  event.respondWith(fetch(req).then(res => {
    if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)); }
    return res;
  }).catch(() => caches.match(req, { ignoreSearch: true }).then(hit => hit || caches.match('index.html'))));
});
