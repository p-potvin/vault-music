/**
 * Client-side IndexedDB storage for offline PWA music playback on iOS/Desktop.
 */

const DB_NAME = 'VaultMusicOfflineDB';
const DB_VERSION = 1;
const STORE_NAME = 'tracks';

function openDB() {
    return new Promise((resolve, reject) => {
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = (e) => {
            const db = e.target.result;
            if (!db.objectStoreNames.contains(STORE_NAME)) {
                db.createObjectStore(STORE_NAME, { keyPath: 'id' });
            }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
    });
}

/**
 * Cache an audio track and its binary blob into IndexedDB.
 */
async function saveTrackOffline(track, onProgress) {
    const res = await fetch(track.streamUrl);
    if (!res.ok) throw new Error('Failed to fetch audio stream for offline cache');

    const blob = await res.blob();
    const db = await openDB();

    const offlineItem = {
        id: track.id,
        title: track.title,
        artist: track.artist,
        album: track.album,
        year: track.year,
        coverUrl: track.coverUrl,
        blob: blob,
        size: blob.size,
        savedAt: Date.now()
    };

    return new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);
        store.put(offlineItem);
        tx.oncomplete = () => resolve(offlineItem);
        tx.onerror = () => reject(tx.error);
    });
}

/**
 * Get an offline track by ID.
 */
async function getOfflineTrack(id) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const store = tx.objectStore(STORE_NAME);
        const req = store.get(id);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => reject(req.error);
    });
}

/**
 * Get all cached offline tracks.
 */
async function getAllOfflineTracks() {
    const db = await openDB();
    return new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const store = tx.objectStore(STORE_NAME);
        const req = store.getAll();
        req.onsuccess = () => resolve(req.result || []);
        req.onerror = () => reject(req.error);
    });
}

/**
 * Remove an offline track from IndexedDB.
 */
async function removeTrackOffline(id) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);
        store.delete(id);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => reject(tx.error);
    });
}

/**
 * Calculate total offline storage usage.
 */
async function getOfflineStorageUsage() {
    const tracks = await getAllOfflineTracks();
    const totalBytes = tracks.reduce((acc, t) => acc + (t.size || 0), 0);
    return {
        count: tracks.length,
        totalBytes,
        formattedSize: (totalBytes / (1024 * 1024)).toFixed(1) + ' MB'
    };
}

/**
 * What app.js calls (it checks for `window.VaultOfflineDB`, which nothing set before Sun 06 Dec 2026, so saving a song
 * failed in every browser with "not supported"). IndexedDB stores the audio as a Blob; Safari on iOS 14+ keeps Blobs.
 */
const offlineSupported = typeof indexedDB !== 'undefined';
if (offlineSupported) {
    window.VaultOfflineDB = {
        async saveTrack(track, blob) {
            const db = await openDB();
            const item = {
                id: track.id, title: track.title, artist: track.artist, album: track.album, year: track.year,
                coverUrl: track.coverUrl, duration: track.duration, blob, size: blob.size, savedAt: Date.now(),
            };
            await new Promise((resolve, reject) => {
                const tx = db.transaction(STORE_NAME, 'readwrite');
                tx.objectStore(STORE_NAME).put(item);
                tx.oncomplete = () => resolve();
                tx.onerror = () => reject(tx.error);
                tx.onabort = () => reject(tx.error || new Error('The device refused the space (storage full?)'));
            });
            // ask the browser not to evict saved songs (Safari evicts a site's storage after weeks without a visit
            // unless the app is on the home screen)
            if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
            return item;
        },
        getTrack: getOfflineTrack,
        getAllTracks: getAllOfflineTracks,
        deleteTrack: removeTrackOffline,
        async getCachedTrackIds() {
            const db = await openDB();
            return new Promise((resolve, reject) => {
                const req = db.transaction(STORE_NAME, 'readonly').objectStore(STORE_NAME).getAllKeys();
                req.onsuccess = () => resolve(req.result || []);
                req.onerror = () => reject(req.error);
            });
        },
        usage: getOfflineStorageUsage,
    };
}

// The app shell offline (sw.js was never registered). Service workers need HTTPS (music.vaultwares.ca) or localhost.
if ('serviceWorker' in navigator && window.isSecureContext) {
    navigator.serviceWorker.register('/sw.js').catch((err) => console.warn('[offline] service worker:', err.message));
}
