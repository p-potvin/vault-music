/**
 * `window.vm` in a browser (docs/PLAN-20261206-WEB-REDESIGN.md, step 2): what desktop/preload.js gives the renderer
 * in Electron, done over vault-music's /api/v1/app routes on the server that served the page. Loaded only by the
 * web app (src/routes/web-app.js puts it in front of the renderer's own scripts); Electron never loads it.
 *
 *   library, plays / skips, Song Info, song options   /api/v1/app/*  (the PC's sidecars)
 *   settings      the shared ones on the server (favorites, playlist covers, macros…), the rest in this browser
 *   history       POST /api/v1/history, queued in this browser while the PC does not answer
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
            try { return await call('/api/v1/app/library', { timeout: 120000 }); }
            catch (err) { return { success: false, error: err.message, items: [], server: '' }; }
        },
        listening: (paths) => call('/api/v1/app/listening', { method: 'POST', body: { paths }, timeout: 60000 }),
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
})();
