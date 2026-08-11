/**
 * sw.js — offline shell.
 *
 * Scope notes: this file sits at the app root, so every relative URL below
 * resolves correctly whether the site is served from a user page
 * (paivh.github.io) or a project subpath (paivh.github.io/fast-food-compass/).
 * Do not hardcode a leading slash anywhere in here.
 *
 * Overpass responses are deliberately NOT cached. They are POSTs (which the
 * Cache API cannot store anyway) and stale POI data would be worse than an
 * honest "couldn't reach OpenStreetMap" — the in-memory cache in overpass.js
 * is the right place for that concern.
 */

const CACHE_VERSION = 'ffc-v1';

const SHELL = [
  '.',
  'index.html',
  'manifest.json',
  'css/styles.css',
  'js/app.js',
  'js/compass.js',
  'js/config.js',
  'js/declination.js',
  'js/geo.js',
  'js/heading.js',
  'js/location.js',
  'js/overpass.js',
  'js/smoothing.js',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/icon-maskable-512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_VERSION)
      .then((cache) =>
        // addAll is atomic: one 404 throws away the whole install. Adding
        // individually means a single renamed asset cannot brick the SW.
        Promise.all(
          SHELL.map((path) =>
            cache
              .add(new Request(path, { cache: 'reload' }))
              .catch((error) => console.warn('SW: failed to cache', path, error))
          )
        )
      )
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((key) => key !== CACHE_VERSION).map((key) => caches.delete(key)))
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;

  // Only GETs are cacheable, and we only handle our own origin.
  if (request.method !== 'GET') return;
  if (new URL(request.url).origin !== self.location.origin) return;

  // Navigations: try the network so a deployed update is picked up promptly,
  // fall back to the cached shell when offline.
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request).catch(() =>
        caches.match('index.html').then((cached) => cached || caches.match('.'))
      )
    );
    return;
  }

  // Everything else: cache first, then network, and backfill the cache.
  event.respondWith(
    caches.match(request).then((cached) => {
      if (cached) return cached;

      return fetch(request).then((response) => {
        if (response && response.ok && response.type === 'basic') {
          const copy = response.clone();
          caches.open(CACHE_VERSION).then((cache) => cache.put(request, copy));
        }
        return response;
      });
    })
  );
});
