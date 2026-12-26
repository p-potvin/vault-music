/**
 * `window.vm` in a browser (docs/PLAN-20261206-WEB-REDESIGN.md, step 2): what desktop/preload.js gives the renderer
 * in Electron, done over vault-music's /api/v1/app routes on the server that served the page. Loaded only by the
 * web app (src/routes/web-app.js puts it in front of the renderer's own scripts); Electron never loads it.
 *
 *   library, plays / skips, Song Info, song options   /api/v1/app/*  (the PC's sidecars)
 *   settings      the shared ones on the server (favorites, playlist covers, macros…), the rest in this browser
 *   history       POST /api/v1/history, queued in this browser while the PC does not answer
 *   offline       songs saved on this device (IndexedDB VaultMusicOfflineDB, the old web app's store too); js/sw-app.js
 *                 plays them from there and keeps the library for when the PC is out of reach (step 4)
 *   not here      window controls, the taskbar, global shortcuts (the Media Session does lock screen / headset
 *                 buttons), "Show in Explorer", playlist covers from a file on this device
 */
(function () {
    if (window.vm) return;                       // Electron's preload already gave one
    const LOCAL_KEY = 'vault-music.settings';
    const QUEUE_KEY = 'vault-music.history-queue';
    // src/routes/app.js SHARED_KEYS
    const SHARED = ['favorites', 'appleFavoritesImported', 'playlistCovers', 'pinnedPlaylists', 'searchMacros', 'notForMePrompt'];
    const SESSION = (crypto.randomUUID && crypto.randomUUID()) || String(Math.random()).slice(2);
    let sharedSaved = '{}';

    async function call(path, { method = 'GET', body, timeout = 30000 } = {}) {
        const res = await fetch(path, {
            method,
            headers: body !== undefined ? { 'content-type': 'application/json' } : {},
            body: body !== undefined ? JSON.stringify(body) : undefined,
            signal: AbortSignal.timeout(timeout),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
        return data;
    }
    const readJson = (key, fallback) => { try { return JSON.parse(localStorage.getItem(key)) || fallback; } catch (_) { return fallback; } };

    // ── history: the same anonymized events as the desktop (js/history-event.js), queued until the PC has them ──
    let flushing = false;
    async function flushHistory() {
        if (flushing) return;
        const events = readJson(QUEUE_KEY, []);
        if (!events.length) return;
        flushing = true;
        try {
            await call('/api/v1/history', { method: 'POST', body: { events } });
            // only what was sent: events added meanwhile stay
            localStorage.setItem(QUEUE_KEY, JSON.stringify(readJson(QUEUE_KEY, []).slice(events.length)));
        } catch (_) { /* the PC is away: kept for the next try */ }
        flushing = false;
    }
    setInterval(flushHistory, 5 * 60 * 1000);
    window.addEventListener('online', flushHistory);

    // ── songs saved on this device (step 4) ──
    const DB_NAME = 'VaultMusicOfflineDB';
    const STORE = 'tracks';
    const openDb = () => new Promise((resolve, reject) => {
        const req = indexedDB.open(DB_NAME, 1);
        req.onupgradeneeded = () => { if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE, { keyPath: 'id' }); };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
    });
    const tx = async (mode, fn) => {
        const db = await openDb();
        return new Promise((resolve, reject) => {
            const t = db.transaction(STORE, mode);
            const out = fn(t.objectStore(STORE));
            t.oncomplete = () => resolve(out && 'result' in out ? out.result : undefined);
            t.onerror = () => reject(t.error);
            t.onabort = () => reject(t.error || new Error('the device refused the space (storage full?)'));
        });
    };
    const savedIds = new Set();
    let offlineNow = false;          // the library came from the copy kept while the PC was out of reach
    const offline = {
        has: (item) => Boolean(item && savedIds.has(item.id)),
        get count() { return savedIds.size; },
        get away() { return offlineNow; },
        async refresh() {
            try { (await tx('readonly', s => s.getAllKeys())).forEach(id => savedIds.add(id)); } catch (_) { /* no IndexedDB (private mode) */ }
            return savedIds;
        },
        /** The saved songs that are not in the library's answer (not the user's own) are added to it, from the saved copy. */
        async adopt(data) {
            const listed = new Set([...(data.items || []), ...(data.here || [])].map(i => i.id));
            for (const id of savedIds) {
                if (listed.has(id)) continue;
                const t = await tx('readonly', s => s.get(id)).catch(() => null);
                if (t) (data.here = data.here || []).push({ id, path: t.path, vw_id: t.vw_id, title: t.title, artist: t.artist, album: t.album, year: t.year, duration: t.duration,
                    coverUrl: t.coverUrl, src: `/api/v1/stream/${id}`, mine: false, origin: 'catalog_requested', local: false, sidecar: true });
            }
        },
        /** Saves the songs (one at a time, from the PC); a toast says how far it got. */
        async save(items) {
            const todo = (items || []).filter(it => it && it.id && it.src && !savedIds.has(it.id));
            if (!todo.length) { showToast('Already on this device'); return 0; }
            if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
            let done = 0;
            for (const it of todo) {
                try {
                    const res = await fetch(it.src);
                    if (!res.ok) throw new Error(`the PC answered ${res.status}`);
                    const blob = await res.blob();
                    await tx('readwrite', s => s.put({
                        id: it.id, path: it.path, vw_id: it.vw_id || null, title: it.title, artist: it.artist, album: it.album,
                        year: it.year, duration: it.duration, coverUrl: it.coverUrl, blob, size: blob.size, savedAt: Date.now(),
                    }));
                    if (it.coverUrl) fetch(it.coverUrl).catch(() => {});      // the service worker keeps the cover
                    savedIds.add(it.id);
                    done++;
                    if (todo.length > 1) showToast(`Saving on this device: ${done} / ${todo.length}`);
                } catch (err) {
                    showToast(`"${it.title}" was not saved: ${err.message}`, 'error');
                    break;
                }
            }
            if (done) showToast(`${done} song${done === 1 ? '' : 's'} saved on this device`, 'success');
            window.dispatchEvent(new CustomEvent('vault-music-offline'));
            return done;
        },
        async remove(items) {
            const ids = (items || []).map(it => it && it.id).filter(id => savedIds.has(id));
            for (const id of ids) { await tx('readwrite', s => s.delete(id)); savedIds.delete(id); }
            if (ids.length) showToast(`${ids.length} song${ids.length === 1 ? '' : 's'} removed from this device`);
            window.dispatchEvent(new CustomEvent('vault-music-offline'));
            return ids.length;
        },
        async usage() {
            let bytes = 0;
            try { (await tx('readonly', s => s.getAll())).forEach(t => { bytes += (t.blob && t.blob.size) || t.size || 0; }); } catch (_) {}
            return { count: savedIds.size, bytes };
        },
        /** "On this device": the saved songs as a list (the views' dynamic lists, like the sidebar search's). */
        async open() {
            await offline.refresh();
            const items = LIB.known().filter(it => savedIds.has(it.id));
            const { bytes } = await offline.usage();
            LIB.dynamic.set('offline', {
                name: 'On this device',
                kind: `Saved for when the PC is out of reach · ${items.length} song${items.length === 1 ? '' : 's'} · ${(bytes / 1048576).toFixed(0)} MB`,
                raw: items.map(it => ({ path: it.path, vw_id: it.vw_id })),
            });
            App.open('offline', { replace: App.currentKey() === 'offline' });
        },
    };
    window.addEventListener('vault-music-offline', () => { if (window.App && App.currentKey && App.currentKey() === 'offline') offline.open(); });

    /** A picture chosen on this device, as base64 (Song Info > Artwork). */
    const pickImageData = () => new Promise((resolve) => {
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = 'image/jpeg,image/png';
        input.onchange = () => {
            const f = input.files && input.files[0];
            if (!f) return resolve(null);
            if (f.size > 12 * 1024 * 1024) return resolve({ error: 'The picture is over 12 MB' });
            const r = new FileReader();
            r.onload = () => resolve({ data: String(r.result).split(',')[1], mime: f.type === 'image/png' ? 'image/png' : 'image/jpeg', name: f.name });
            r.onerror = () => resolve({ error: 'The picture could not be read' });
            r.readAsDataURL(f);
        };
        input.click();
    });

    window.vm = {
        isWeb: true,
        deviceId() { let id = localStorage.getItem('vault-music.device'); if (!id) { id = `web-${SESSION}`; localStorage.setItem('vault-music.device', id); } return id; },
        async getSettings() {
            const local = readJson(LOCAL_KEY, {});
            let shared = {};
            try { shared = await call('/api/v1/app/settings'); } catch (err) { console.warn('[settings] shared:', err.message); }
            sharedSaved = JSON.stringify(shared);
            return { ...local, ...shared, serverUrl: '' };      // '' : this page's own server
        },
        async saveSettings(settings) {
            const local = {}, shared = {};
            for (const [k, v] of Object.entries(settings || {})) {
                if (k === 'serverUrl') continue;
                (SHARED.includes(k) ? shared : local)[k] = v;
            }
            localStorage.setItem(LOCAL_KEY, JSON.stringify(local));
            const now = JSON.stringify(shared);
            if (now === sharedSaved) return true;            // columns, sidebar…: nothing for the server
            const gone = Object.keys(JSON.parse(sharedSaved)).filter(k => !(k in shared));
            const body = { ...shared };
            for (const k of gone) body[k] = null;
            await call('/api/v1/app/settings', { method: 'PUT', body });
            sharedSaved = now;
            return true;
        },
        async loadLibrary() {
            await offline.refresh();
            try {
                // a download that breaks off is asked for once more
                const get = async () => { const r = await fetch('/api/v1/app/library?mine=1', { signal: AbortSignal.timeout(90000) }); return [r, await r.json()]; };
                const [res, data] = await get().catch(() => get());
                if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
                offlineNow = res.headers.get('x-vm-offline') === '1';
                if (res.headers.get('x-vm-kept') === '1') setTimeout(() => showToast('The song list could not be read again: showing the last one', 'info'), 500);
                await offline.adopt(data);
                if (offlineNow) {
                    // the PC is out of reach (the service worker's copy of the list): only the saved songs play
                    for (const it of [...(data.items || []), ...(data.here || [])]) if (!savedIds.has(it.id)) it.missing = true;
                    setTimeout(() => showToast(`The PC is out of reach: the ${savedIds.size} song${savedIds.size === 1 ? '' : 's'} saved on this device play`, 'info'), 500);
                }
                return data;
            } catch (err) {
                return { success: false, error: err.message, items: [], server: '' };
            }
        },
        offline,
        recordPlay: (p) => call('/api/v1/app/plays', { method: 'POST', body: { path: p, kind: 'play' } }).catch(() => null),
        recordSkip: (p) => call('/api/v1/app/plays', { method: 'POST', body: { path: p, kind: 'skip' } }).catch(() => null),
        songInfo: (p) => call(`/api/v1/app/info?${new URLSearchParams({ path: p })}`),
        setPlayback: (p, playback) => call('/api/v1/app/playback', { method: 'PUT', body: { path: p, playback } }).catch(() => null),
        addHistory(event) {
            if (!event || typeof event !== 'object' || !event.item) return false;
            const q = readJson(QUEUE_KEY, []);
            q.push(HistoryEvent.toEvent(event, { device: 'web', session: SESSION }));
            localStorage.setItem(QUEUE_KEY, JSON.stringify(q.slice(-5000)));
            flushHistory();
            return true;
        },
        pickImageData,
        async pickImage() {
            // a playlist cover is a file path on the desktop; there is no such path for a picture on a phone
            if (window.showToast) showToast('Playlist covers are chosen in the desktop app', 'info');
            return null;
        },
        // Electron only: absent, so the renderer leaves them out (showInFolder, onPlayerCommand, onTopbarHover,
        // onWindowMaximized, playerState); the window buttons are hidden (body.is-web)
        windowMinimize() {}, windowToggleMaximize() {}, windowClose() {},
    };
    document.documentElement.classList.add('is-web');

    // "On this device" in the sidebar's Library group; the service worker (it needs HTTPS, or localhost)
    document.addEventListener('DOMContentLoaded', () => {
        const group = document.querySelector('.nav-group[data-group="library"]');
        if (group) {
            const b = document.createElement('button');
            b.className = 'nav-item';
            b.dataset.view = 'offline';      // app.js binds every .nav-item to App.go(its view): Views.offline below
            b.innerHTML = `<span class="ni">${window.icon ? icon('download', 16) : ''}</span><span class="nl">On this device</span>`;
            b.title = 'On this device';
            group.appendChild(b);
        }
        if (window.Views) window.Views.offline = () => offline.open();
    });
    if ('serviceWorker' in navigator && window.isSecureContext) {
        navigator.serviceWorker.register('sw.js', { scope: './' }).catch((err) => console.warn('[offline] service worker:', err.message));
    }
})();
