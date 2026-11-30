// Wayfare service worker. The cache name is versioned: bump it when the
// shell changes, so a bad worker can never strand returning users on a
// stale shell. Old caches are deleted on activation.
const CACHE = 'wayfare-v1';
const SHELL = [
  './', 'index.html', 'manifest.json', 'privacy.html', 'css/app.css',
  'js/main.js', 'js/api.js', 'js/board.js', 'js/config.js', 'js/data.js',
  'js/geo.js', 'js/go-map.js', 'js/journey.js', 'js/leave.js', 'js/picker.js',
  'js/router.js', 'js/fares.js', 'js/state.js', 'js/surface.js', 'js/ttc-map.js',
  'js/util.js', 'data/go-lines.json', 'data/ttc-lines.json', 'data/ttc-subway.json',
  'data/network.json', 'data/go-fares.json', 'assets/go.svg', 'assets/go-white.svg',
  'assets/ttc.svg', 'assets/ttc-white.svg', 'assets/wayfare.svg'
];
const WORKER_ORIGIN = 'https://wayfare.huzaimm01.workers.dev';

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  const u = new URL(e.request.url);
  if (u.origin === WORKER_ORIGIN) {
    // Live data: network first, cache the answer, fall back to the cache
    // when the network is gone. The board labels that as last known times.
    // If the cache has nothing either, answer 503 so the board can fall
    // back to its own last-known copy instead of a bare network error.
    e.respondWith(fetch(e.request).then(r => {
      const copy = r.clone();
      caches.open(CACHE).then(c => c.put(e.request, copy));
      return r;
    }).catch(() => caches.match(e.request).then(hit => hit || new Response(
      JSON.stringify({ error: 'offline' }), { status: 503, headers: { 'content-type': 'application/json' } }))));
    return;
  }
  if (u.origin === self.location.origin) {
    // App shell and data: cache first, so the app opens offline; anything
    // not cached yet comes from the network and is cached for next time.
    e.respondWith(caches.match(e.request).then(hit => hit || fetch(e.request).then(r => {
      const copy = r.clone();
      caches.open(CACHE).then(c => c.put(e.request, copy));
      return r;
    }).catch(() => caches.match('index.html'))));
  }
});
