/* Start-up and navigation: loads settings and the library (main process: vault-music + vault-raggae), the plays,
   the shared and Apple Music playlists; App.go(view) and App.open(key) switch what #view shows. */
(function () {
    window.SETTINGS = {};
    window.LIB = { items: [], byId: new Map(), byPath: new Map(), byArtistTitle: new Map(), byTitle: new Map(), shared: [], apple: [] };
    window.saveSettings = () => window.vm.saveSettings(window.SETTINGS);

    const norm = (p) => String(p || '').replace(/\//g, '\\').toLowerCase();
    let currentView = null;

    function indexLibrary(items) {
        LIB.items = items;
        LIB.byId = new Map(items.map(i => [i.id, i]));
        LIB.byPath = new Map(items.map(i => [norm(i.path), i]));
        LIB.byArtistTitle = new Map();
        LIB.byTitle = new Map();
        for (const it of items) {
            const t = normKey(musicTitleOf(it));
            for (const a of new Set([it.artist, it.album_artist].filter(Boolean))) LIB.byArtistTitle.set(`${normKey(a)}|${t}`, it);
            if (!LIB.byTitle.has(t)) LIB.byTitle.set(t, []);
            LIB.byTitle.get(t).push(it);
        }
        for (const p of LIB.apple) delete p._match;
    }

    async function loadListening() {
        const paths = LIB.items.filter(i => i.local).map(i => i.path);
        for (let i = 0; i < paths.length; i += 400) {
            const got = await window.vm.listening(paths.slice(i, i + 400));
            for (const [p, l] of Object.entries(got || {})) {
                const it = LIB.byPath.get(norm(p));
                if (it) Object.assign(it, { plays: l.plays || 0, skips: l.skips || 0, last_played: l.last_played || null });
            }
        }
    }

    function setStatus(text, ok) {
        const s = el('server-status');
        s.textContent = text;
        s.className = `server-status ${ok ? 'ok' : 'bad'}`;
    }

    async function reloadApple() {
        try {
            const d = await api('/api/v1/downloads/apple-music-local/playlists', { timeout: 90000 });
            LIB.apple = (d.playlists || []).filter(p => p.trackCount > 0);
        } catch (e) {
            LIB.apple = [];
            console.warn('[app] Apple Music playlists:', e.message);
        }
    }

    async function reloadLibrary() {
        const res = await window.vm.loadLibrary();
        window.SERVER = res.server;
        if (!res.success) {
            setStatus(`vault-music offline (${res.server})`, false);
            showToast(`vault-music did not answer: ${res.error}`, 'error');
            indexLibrary([]);
            return false;
        }
        indexLibrary(res.items);
        setStatus(`${res.items.length} songs · ${res.server.replace(/^https?:\/\//, '')}${res.raggae ? '' : ' · no vault-raggae tags'}`, true);
        await loadListening();
        return true;
    }

    const App = {
        reloadApple,
        async reloadLibrary() {
            await reloadLibrary();
            App.go(currentView || 'listen', {}, { replace: true });
        },

        /** Shows a top-level view (listen, songs, artists, albums, playlists, search, requests, downloads, musicbrainz). */
        go(view, params = {}, { replace = false } = {}) {
            Views.stopPolling();
            currentView = view;
            document.querySelectorAll('.nav-item').forEach(b => b.classList.toggle('active', b.dataset.view === view));
            if (!replace) history.pushState({ view, params }, '');
            if (view === 'songs') return App.open('all', { fromNav: true, replace: true });
            Tracks.clearCurrent();
            openKey = null;
            el('audio-main').scrollTop = 0;
            (Views[view] || Views.listen)(params);
            Tracks.renderSidebar();
        },

        /** Opens a track list by key: all, pl:<id>, apple:<id>, album:<artist|album>, artist:<name>. */
        open(key, { keepFilter = false, replace = false, fromNav = false } = {}) {
            Views.stopPolling();
            const lists = Tracks.getPlaylists();
            let spec = lists.get(key);
            if (!spec && key.startsWith('album:')) {
                const k = key.slice(6);
                const items = LIB.items.filter(i => albumKeyOf(i) === k)
                    .sort((a, b) => (a.disc || 0) - (b.disc || 0) || (a.track || 0) - (b.track || 0) || musicTitleOf(a).localeCompare(musicTitleOf(b)));
                const first = items[0] || {};
                spec = { key, name: first.album || 'Unknown Album', kind: `Album · ${first.album_artist || first.artist || ''}${first.year ? ` · ${first.year}` : ''}`, items, sortTrack: true };
            }
            if (!spec && key.startsWith('artist:')) {
                const name = key.slice(7);
                const items = LIB.items.filter(i => normKey(i.album_artist || i.artist) === normKey(name) || normKey(i.artist) === normKey(name));
                // by record (album, then disc / track), not by title (operator, Mon 30 Nov 2026)
                spec = { key, name, kind: 'Artist', items, defaultSort: { by: 'album', dir: 1 } };
            }
            if (!spec) spec = lists.get('all');
            spec = { ...spec, ordered: Boolean(spec.user || spec.apple || spec.sortTrack), sorted: false };
            if (!keepFilter) Tracks.clearCurrent();
            if (!replace) history.pushState({ key }, '');
            currentView = spec.key === 'all' ? 'songs' : null;
            document.querySelectorAll('.nav-item').forEach(b => b.classList.toggle('active', b.dataset.view === currentView));
            if (!keepFilter) el('audio-main').scrollTop = 0;
            openKey = spec.key;
            Tracks.renderTrackList(spec, { keepSort: keepFilter });
        },

        /** The open track list's key (the listening history's context), else the view's name. */
        currentKey: () => openKey || currentView,

        /** The nav collapsed to icons and covers (Ctrl+B); remembered in settings. */
        toggleNav(force) {
            const on = typeof force === 'boolean' ? force : !document.body.classList.contains('nav-collapsed');
            document.body.classList.toggle('nav-collapsed', on);
            SETTINGS.navCollapsed = on;
            saveSettings();
        },
    };
    let openKey = null;
    window.App = App;

    window.addEventListener('keydown', (e) => {
        const ctrl = e.ctrlKey || e.metaKey;
        if (ctrl && !e.shiftKey && !e.altKey && e.code === 'KeyB') { e.preventDefault(); App.toggleNav(); }
        else if (ctrl && !e.shiftKey && !e.altKey && e.code === 'KeyF') {
            const box = el('audio-track-search') || el('grid-filter');
            if (box) { e.preventDefault(); box.focus(); box.select(); }
        } else if (e.code === 'Escape' && document.activeElement && ['audio-track-search', 'grid-filter'].includes(document.activeElement.id)) {
            document.activeElement.blur();
        }
    });

    window.addEventListener('popstate', (e) => {
        const s = e.state || {};
        if (s.key) App.open(s.key, { replace: true });
        else App.go(s.view || 'listen', s.params || {}, { replace: true });
    });
    window.addEventListener('mouseup', (e) => {
        if (e.button === 3) history.back();
        if (e.button === 4) history.forward();
    });

    async function openSettings() {
        const url = await showPromptDialog('vault-music server (this PC: http://127.0.0.1:8733; the tailnet: http://100.71.101.21:8733)', SETTINGS.serverUrl || window.SERVER);
        if (!url || !/^https?:\/\//.test(url.trim())) return;
        SETTINGS.serverUrl = url.trim().replace(/\/$/, '');
        await saveSettings();
        await reloadLibrary();
        await reloadApple();
        App.go('listen');
    }

    document.addEventListener('DOMContentLoaded', async () => {
        document.querySelectorAll('.nav-item').forEach(b => {
            b.addEventListener('click', () => App.go(b.dataset.view));
            const label = b.querySelector('.nl');
            if (!b.title && label) b.title = label.textContent.trim();      // shown when the nav is collapsed
        });
        el('btn-settings').addEventListener('click', openSettings);
        el('btn-nav-toggle').addEventListener('click', () => App.toggleNav());
        window.SETTINGS = await window.vm.getSettings();
        window.SERVER = SETTINGS.serverUrl;
        document.body.classList.toggle('nav-collapsed', Boolean(SETTINGS.navCollapsed));
        // Library / Tools / Playlists fold on a click of their heading (operator, Tue 01 Dec 2026; remembered)
        const applyFolds = () => document.querySelectorAll('.nav-section').forEach(h => {
            const folded = Boolean((SETTINGS.navFolded || {})[h.dataset.section]);
            h.classList.toggle('is-folded', folded);
            const group = document.querySelector(`.nav-group[data-group="${h.dataset.section}"]`);
            if (group) group.classList.toggle('is-folded', folded);
        });
        document.querySelectorAll('.nav-section').forEach(h => h.addEventListener('click', () => {
            const folds = { ...(SETTINGS.navFolded || {}) };
            folds[h.dataset.section] = !folds[h.dataset.section];
            SETTINGS.navFolded = folds;
            saveSettings();
            applyFolds();
        }));
        applyFolds();
        window.applyPlayerSettings();
        el('view').innerHTML = '<div class="empty">Loading the library…</div>';
        const ok = await reloadLibrary();
        if (ok) {
            const [shared] = await Promise.all([api('/api/v1/profiles/playlists/all').catch(() => []), reloadApple()]);
            LIB.shared = Array.isArray(shared) ? shared : [];
            indexLibrary(LIB.items);
            window.restoreAudio(LIB.items);
        }
        App.go('listen', {}, { replace: true });
    });
})();
