const CACHE_NAME = 'vault-music-shell-v6';
const ASSETS = [
    '/',
    '/index.html',
    '/style.css',
    '/app.js',
    '/search-query.js',
    '/offline-db.js',
    '/manifest.json',
    '/apple-touch-icon.png',
    '/icon-192.png',
    '/icon-512.png',
    '/favicon.png',
    '/favicon.ico',
    '/logo-64.png'
];

self.addEventListener('install', (event) => {
    event.waitUntil(
        caches.open(CACHE_NAME).then((cache) => {
            return cache.addAll(ASSETS);
        })
    );
    self.skipWaiting();
});

self.addEventListener('activate', (event) => {
    event.waitUntil(
        caches.keys().then((keys) => {
            return Promise.all(
                keys.filter(key => key !== CACHE_NAME).map(key => caches.delete(key))
            );
        })
    );
    self.clients.claim();
});

self.addEventListener('fetch', (event) => {
    // Let audio stream and API requests go directly to network
    if (event.request.url.includes('/api/v1/stream/') || event.request.url.includes('/api/v1/download/')) {
        return;
    }

    event.respondWith(
        fetch(event.request).catch(() => {
            return caches.match(event.request);
        })
    );
});
