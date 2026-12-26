/**
 * The web app's service worker (docs/PLAN-20261206-WEB-REDESIGN.md, step 4), served at /app/sw.js by
 * src/routes/web-app.js, which puts `self.SHELL` (the renderer's files) and `self.SHELL_VERSION` in front of it.
 *
 *   /api/v1/stream/<id>        a song saved on this device (IndexedDB VaultMusicOfflineDB, shared with the old web
 *                              app's saves) is answered from there, byte ranges included (Safari asks for ranges);
 *                              anything else goes to the PC
 *   /api/v1/app/library, /api/v1/app/settings (GET)
 *                              the PC first, twice; then its last answer, marked `x-vm-offline: 1` when the PC does not
 *                              answer /health either, else `x-vm-kept: 1` (it is there: a download broke off)
 *   covers (/api/v1/art/…, /api/v1/app/art/…)   kept once seen
 *   /app/… (the app's files)   the PC first, the copy kept at install when it is out of reach
 */
const SHELL_CACHE = `vm-app-shell-${self.SHELL_VERSION}`;
const DATA_CACHE = 'vm-app-data';
const ART_CACHE = 'vm-app-art';
const DB_NAME = 'VaultMusicOfflineDB';
const STORE = 'tracks';

self.addEventListener('install', (event) => {
    // one by one: a file that fails must not stop the worker from installing
    event.waitUntil(caches.open(SHELL_CACHE).then(cache => Promise.allSettled(self.SHELL.map(url => cache.add(url)))));
    self.skipWaiting();
});

self.addEventListener('activate', (event) => {
    event.waitUntil(caches.keys()
        .then(keys => Promise.all(keys.filter(k => k.startsWith('vm-app-shell-') && k !== SHELL_CACHE).map(k => caches.delete(k))))
        // the list of every song on the PC, kept until 1.54.0 (11 MB)
        .then(() => caches.open(DATA_CACHE)).then(c => c.delete('/api/v1/app/library'))
        .then(() => self.clients.claim()));
});

function openDb() {
    return new Promise((resolve, reject) => {
        const req = indexedDB.open(DB_NAME, 1);
        req.onupgradeneeded = () => { if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE, { keyPath: 'id' }); };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
    });
}
async function savedSong(id) {
    try {
        const db = await openDb();
        return await new Promise((resolve) => {
            const req = db.transaction(STORE, 'readonly').objectStore(STORE).get(id);
            req.onsuccess = () => resolve(req.result || null);
            req.onerror = () => resolve(null);
        });
    } catch (_) {
        return null;
    }
}

/** A saved song's Blob as the answer, a byte range (206) when asked for one. */
function blobResponse(blob, rangeHeader) {
    const size = blob.size;
    const type = blob.type || 'audio/mp4';
    const m = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader || '');
    if (!m || (m[1] === '' && m[2] === '')) {
        return new Response(blob, { status: 200, headers: { 'Content-Type': type, 'Content-Length': String(size), 'Accept-Ranges': 'bytes' } });
    }
    let start, end;
    if (m[1] === '') { start = Math.max(0, size - Number(m[2])); end = size - 1; }        // bytes=-500: the last 500
    else { start = Number(m[1]); end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1); }
    if (start >= size || start > end) {
        return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
    }
    return new Response(blob.slice(start, end + 1, type), {
        status: 206,
        headers: { 'Content-Type': type, 'Content-Length': String(end - start + 1), 'Content-Range': `bytes ${start}-${end}/${size}`, 'Accept-Ranges': 'bytes' },
    });
}

async function stream(request, id) {
    const song = await savedSong(id);
    if (song && song.blob) return blobResponse(song.blob, request.headers.get('range'));
    return fetch(request);
}

/** An answer read to its end: one that breaks off fails here, not in the page. Its body is no longer compressed. */
async function whole(res, mark) {
    const headers = new Headers(res.headers);
    headers.delete('content-encoding');
    headers.delete('content-length');
    if (mark) headers.set(mark, '1');
    return new Response(await res.arrayBuffer(), { status: res.status, headers });
}

/** Whether the PC answers at all. */
const reachable = () => fetch('/health', { cache: 'no-store', signal: AbortSignal.timeout(5000) }).then(r => r.ok, () => false);

async function dataFirst(request) {
    const cache = await caches.open(DATA_CACHE);
    let error = null, indexing = false;
    for (let tries = 0; tries < 2 && !indexing; tries++) {
        try {
            const res = await fetch(request);
            // the PC is still indexing its library: the last answer meanwhile
            if (res.status === 503) { indexing = true; error = res; break; }
            const all = await whole(res);
            if (all.ok) cache.put(request, all.clone()).catch(() => {});
            return all;
        } catch (err) { error = err; }
    }
    const kept = await cache.match(request);
    if (!kept) { if (indexing) return error; throw error; }
    // a download that broke off is not a PC out of reach (Sat 26 Dec 2026: the app said so while the PC answered)
    return whole(kept, (indexing || await reachable()) ? 'x-vm-kept' : 'x-vm-offline');
}

async function cacheFirst(request, cacheName) {
    const cache = await caches.open(cacheName);
    const kept = await cache.match(request);
    if (kept) return kept;
    const res = await fetch(request);
    if (res.ok) cache.put(request, res.clone());
    return res;
}

self.addEventListener('fetch', (event) => {
    const req = event.request;
    if (req.method !== 'GET') return;
    const url = new URL(req.url);
    if (url.origin !== self.location.origin) return;
    const p = url.pathname;
    const song = /^\/api\/v1\/stream\/([^/]+)$/.exec(p);
    if (song) return event.respondWith(stream(req, decodeURIComponent(song[1])));
    if (p === '/api/v1/app/library' || p === '/api/v1/app/settings') return event.respondWith(dataFirst(req));
    if (p.startsWith('/api/v1/art/') || p.startsWith('/api/v1/app/art/')) return event.respondWith(cacheFirst(req, ART_CACHE));
    if (p.startsWith('/app/') || p.startsWith('/assets/')) {
        // the page itself: whichever URL it was opened at, the kept '/app/' when the PC is away
        const key = req.mode === 'navigate' ? new Request('/app/') : req;
        return event.respondWith(fetch(req).then((res) => {
            if (res.ok) { const copy = res.clone(); caches.open(SHELL_CACHE).then(c => c.put(key, copy)); }
            return res;
        }).catch(() => caches.match(key, { cacheName: SHELL_CACHE }).then(r => r || caches.match(key))));
    }
});
