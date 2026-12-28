/* Start-up and navigation: loads settings and the library (main process: vault-music + vault-raggae), the plays,
   the shared and Apple Music playlists; App.go(view) and App.open(key) switch what #view shows. */
(function () {
    window.SETTINGS = {};
    // `items`: the user's own songs. `here`: the others on the server that an answer named (a taste page, a search, an
    // album) or that they played: like any song of the catalog, except that these play (michael, Sat 26 Dec 2026).
    window.LIB = { items: [], here: new Map(), byId: new Map(), byPath: new Map(), byVw: new Map(), byArtistTitle: new Map(), byTitle: new Map(), shared: [], apple: [], dynamic: new Map() };
    window.saveSettings = () => window.vm.saveSettings(window.SETTINGS);

    const norm = (p) => String(p || '').replace(/\//g, '\\').toLowerCase();
    let currentView = null;

    /** A song's plays: this app's own (its sidecar's `listening`) plus Apple Music's (the snapshot's library). */
    function applyListening(it, l) {
        it.plays_local = (l && l.plays) || 0;
        it.skips_local = (l && l.skips) || 0;
        it.last_played_local = (l && l.last_played) || null;
        if (l && 'playback' in l) it.playback = l.playback || null;
        it.plays = it.plays_local + (it.plays_apple || 0);
        it.skips = it.skips_local + (it.skips_apple || 0);
        const a = it.last_played_local, b = it.last_played_apple || null;
        it.last_played = a && b ? (a > b ? a : b) : (a || b);
    }
    window.applyListening = applyListening;

    /**
     * Apple Music's plays and favourites (vault-music's /apple-music-local/stats, read from the library snapshot),
     * matched to the library by artist + title. Plays add to this app's own; an Apple favourite is added to the
     * Favorites once (its Apple id is remembered, so removing it here sticks).
     */
    let appleStats = [];
    function matchTrack(t) {
        const k = `${normKey(t.artist)}|${normKey(t.title)}`;
        let it = LIB.byArtistTitle.get(k);
        if (!it) {
            const same = LIB.byTitle.get(normKey(t.title)) || [];
            if (same.length === 1 && normKey(same[0].artist).split(' ').some(w => w.length > 2 && normKey(t.artist).includes(w))) it = same[0];
        }
        return it || null;
    }
    function applyAppleStats() {
        for (const it of LIB.known()) { it.plays_apple = 0; it.skips_apple = 0; it.last_played_apple = null; }
        if (!appleStats.length) {     // no stats (none yet, or the server did not answer): the app's own plays only
            for (const it of LIB.known()) {
                if (it.plays_local !== undefined) applyListening(it, { plays: it.plays_local, skips: it.skips_local, last_played: it.last_played_local });
            }
            return { matched: 0, added: 0 };
        }
        const seen = new Set(SETTINGS.appleFavoritesImported || []);
        const favs = new Set(SETTINGS.favorites || []);
        let matched = 0, added = 0;
        for (const t of appleStats) {
            const it = matchTrack(t);
            if (!it) continue;
            matched++;
            it.plays_apple += t.plays || 0;
            it.skips_apple += t.skips || 0;
            if (t.lastPlayed && (!it.last_played_apple || t.lastPlayed > it.last_played_apple)) it.last_played_apple = t.lastPlayed;
            if (t.favorite && !seen.has(t.id)) {
                seen.add(t.id);
                if (!favs.has(it.path)) { favs.add(it.path); added++; }
            }
        }
        for (const it of LIB.known()) {
            if (it.plays_local !== undefined || it.plays_apple) applyListening(it, { plays: it.plays_local, skips: it.skips_local, last_played: it.last_played_local });
        }
        if (seen.size !== (SETTINGS.appleFavoritesImported || []).length) {
            SETTINGS.appleFavoritesImported = [...seen];
            SETTINGS.favorites = [...favs];
            saveSettings();
            if (added) {
                window.dispatchEvent(new CustomEvent('vault-music-favorites'));
                showToast(`${added} Apple Music favorite${added === 1 ? '' : 's'} added to Favorites`);
            }
        }
        return { matched, added };
    }

    /** Every song known to be on the server: the user's own, then the others named so far. */
    LIB.known = () => [...LIB.items, ...LIB.here.values()];
    /** A song that is not the user's own can be found by id, path and vw_id, and by name when none of theirs has it. */
    function indexHere(it) {
        LIB.byId.set(it.id, it);
        LIB.byPath.set(norm(it.path), it);
        if (it.vw_id) LIB.byVw.set(it.vw_id, it);
        const t = normKey(musicTitleOf(it));
        for (const a of new Set([it.artist, it.album_artist].filter(Boolean))) {
            const k = `${normKey(a)}|${t}`;
            if (!LIB.byArtistTitle.has(k)) LIB.byArtistTitle.set(k, it);
        }
    }
    /** Songs on the server that an answer named; those known already stay the objects the lists and the queue hold. */
    LIB.adopt = (items) => {
        const added = [];
        for (const it of items || []) {
            if (!it || !it.id || LIB.byId.has(it.id)) continue;
            if (window.SERVER) for (const k of ['src', 'coverUrl']) if (String(it[k] || '').startsWith('/')) it[k] = window.SERVER + it[k];
            withPlays(it);
            LIB.here.set(it.id, it);
            indexHere(it);
            added.push(it);
        }
        // the desktop app plays the files of this PC from its disk
        if (added.length && window.vm.localize) {
            window.vm.localize(added.map(i => ({ ...i }))).then(list => list.forEach((l, k) => {
                if (l.local) Object.assign(added[k], { local: true, sidecar: true, src: l.src, artFile: l.artFile });
            })).catch(err => console.warn('[library]', err.message));
        }
        return added;
    };
    /** Songs that became the user's own: asked for (`asked`), made a favourite, or put in a playlist. */
    LIB.keep = (ids, { asked = false } = {}) => {
        const kept = [].concat(ids).map(id => LIB.here.get(id)).filter(Boolean);
        for (const it of kept) { it.mine = true; if (asked) it.origin = 'user_requested'; LIB.here.delete(it.id); }
        if (kept.length) { indexLibrary([...LIB.items, ...kept]); applyAppleStats(); }
        return kept.length;
    };
    /** The plays and options that came with the song. */
    function withPlays(it) {
        applyListening(it, { ...(it.listening || {}), playback: it.playback || null });
        delete it.listening;
    }

    function indexLibrary(items) {
        LIB.items = items;
        LIB.byId = new Map(items.map(i => [i.id, i]));
        LIB.byPath = new Map(items.map(i => [norm(i.path), i]));
        LIB.byVw = new Map(items.filter(i => i.vw_id).map(i => [i.vw_id, i]));
        LIB.byArtistTitle = new Map();
        LIB.byTitle = new Map();
        for (const it of items) LIB.here.delete(it.id);
        for (const it of items) {
            const t = normKey(musicTitleOf(it));
            for (const a of new Set([it.artist, it.album_artist].filter(Boolean))) LIB.byArtistTitle.set(`${normKey(a)}|${t}`, it);
            if (!LIB.byTitle.has(t)) LIB.byTitle.set(t, []);
            LIB.byTitle.get(t).push(it);
        }
        for (const it of LIB.here.values()) indexHere(it);
        for (const p of LIB.apple) delete p._match;
        if (window.Albums) Albums.forget();
    }

    function setStatus(text, ok) {
        const s = el('server-status');
        s.textContent = text;
        s.className = `server-status ${ok ? 'ok' : 'bad'}`;
    }

    async function reloadApple() {
        // this device's own import comes first; someone else's device never sees the owner's Apple Music
        const own = window.AppleImport ? await AppleImport.mine() : null;
        if (own && (own.import || own.role === 'person')) {
            LIB.apple = own.playlists || [];
            appleStats = own.stats || [];
            if (LIB.items.length) applyAppleStats();
            return;
        }
        try {
            const d = await api('/api/v1/downloads/apple-music-local/playlists', { timeout: 90000 });
            LIB.apple = (d.playlists || []).filter(p => p.trackCount > 0);
        } catch (e) {
            LIB.apple = [];
            console.warn('[app] Apple Music playlists:', e.message);
        }
        try {
            const s = await api('/api/v1/downloads/apple-music-local/stats', { timeout: 90000 });
            appleStats = Array.isArray(s.tracks) ? s.tracks : [];
        } catch (e) {
            appleStats = [];
            console.warn('[app] Apple Music plays / favorites:', e.message);
        }
        // every refresh (start-up, the snapshot refresh, a new server address) applies them, and the lists re-index
        if (LIB.items.length) applyAppleStats();
    }

    /** Loads the library; `quiet` (the live refresh) keeps the one shown when the server does not answer. */
    async function reloadLibrary({ quiet = false } = {}) {
        const res = await window.vm.loadLibrary();
        window.SERVER = res.server;
        if (!res.success) {
            setStatus(`vault-music offline (${res.server})`, false);
            if (quiet) return false;
            showToast(`vault-music did not answer: ${res.error}`, 'error');
            indexLibrary([]);
            return false;
        }
        // each song comes with its plays; Apple Music's are carried over
        for (const it of res.items) {
            const old = LIB.byPath.get(norm(it.path));
            if (old) Object.assign(it, { plays_apple: old.plays_apple || 0, skips_apple: old.skips_apple || 0, last_played_apple: old.last_played_apple || null });
            withPlays(it);
        }
        // a song of the user's that is no longer in their list is not known to be here any more
        indexLibrary(res.items);
        LIB.adopt(res.here);
        setStatus(`${res.items.length} songs · ${res.server.replace(/^https?:\/\//, '')}${res.raggae ? '' : ' · no vault-raggae tags'}`, true);
        knowArtists(res.artists);
        if (!res.artists) learnArtists(res.items.flatMap(i => [i.artist, i.album_artist])).then(changed => { if (changed && (openKey || currentView)) rerender(); })
            .catch(err => console.warn('[artists]', err.message));
        if (window.Tracks && Tracks.migrateCovers) Tracks.migrateCovers().catch(err => console.warn('[covers]', err.message));
        return true;
    }

    // ── Live refresh (operator, Tue 01 Dec 2026: new downloads and playlist counts did not show up until a restart) ──
    // Every 45 s while the window is visible, and when it gets the focus: vault-music's /health says when the library
    // was last scanned (a finished download rescans it), and the shared playlists are compared by id / updatedAt /
    // size. The library is also reloaded every 15 min while some songs still wait for vault-raggae's tags (their length…).
    const LIVE_MS = 45 * 1000;
    const RETAG_MS = 15 * 60 * 1000;
    let lastScan = null;
    let lastFull = Date.now();
    let liveBusy = false;
    let pendingRender = false;
    const playlistSig = (list) => JSON.stringify((list || []).map(p => [p.id, p.name, p.updatedAt, (p.trackIds || []).length]));

    async function liveRefresh() {
        if (liveBusy || !window.SERVER || document.hidden) return;
        liveBusy = true;
        try {
            const health = await api('/health', { timeout: 8000 }).catch(() => null);
            if (!health) return;
            const scan = health.library ? health.library.lastScan : null;
            const untagged = LIB.items.some(i => i.local && !i.duration);
            let changed = false;
            if (lastScan === null) lastScan = scan;
            if (scan !== lastScan || (untagged && Date.now() - lastFull > RETAG_MS)) {
                lastScan = scan;
                lastFull = Date.now();
                changed = await reloadLibrary({ quiet: true });
            }
            const shared = await api('/api/v1/profiles/playlists/all', { timeout: 8000 }).catch(() => null);
            if (Array.isArray(shared) && playlistSig(shared) !== playlistSig(LIB.shared)) {
                LIB.shared = shared;
                changed = true;
            }
            if (changed || pendingRender) rerender();
        } finally {
            liveBusy = false;
        }
    }

    /** Shows the refreshed library where the user is: the open list (filter, scroll) or the sidebar's counts. */
    function rerender() {
        // not under an open menu or dialog, nor while typing in a view's own box: tried again on the next tick
        const typing = document.activeElement && document.activeElement.tagName === 'INPUT' && document.activeElement.id !== 'audio-track-search';
        if (document.querySelector('.mt-menu') || el('dialog-root').childElementCount || typing) { pendingRender = true; return; }
        pendingRender = false;
        const main = el('audio-main');
        const top = main.scrollTop;
        const focused = document.activeElement && document.activeElement.id === 'audio-track-search';
        if (openKey) {
            App.open(openKey, { keepFilter: true, replace: true });
            Tracks.renderUntil(top + main.clientHeight);
            main.scrollTop = top;
            if (focused && el('audio-track-search')) el('audio-track-search').focus();
        } else if (['listen', 'playlists', 'artists', 'albums'].includes(currentView)) {
            keepPlace();                                       // the grid's sort and filter, the scroll
            App.go(currentView, {}, { replace: true });
            restorePlace(kept.get(entry));
        } else {
            Tracks.renderSidebar();
        }
    }

    // ── Back and forward (michael, 18 and 24 Dec 2026) ──
    // Each history entry has an id (state.n). What the page looked like when it was left (scroll, a grid's sort and
    // filter, a list's sort and filter) is kept by that id and put back when Back or Forward returns to it.
    const GRID_INPUTS = ['grid-sort', 'grid-filter', 'pl-filter'];
    const kept = new Map();
    let entry = null;
    const newEntry = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const samePlace = (a, b) => Boolean(a && b) && a.key === b.key && a.view === b.view && JSON.stringify(a.params || {}) === JSON.stringify(b.params || {});

    /** Remembers the page in view, before another one is drawn over it. */
    function keepPlace() {
        if (!entry) return;
        const inputs = {};
        for (const id of GRID_INPUTS) if (el(id)) inputs[id] = el(id).value;
        kept.set(entry, { top: el('audio-main').scrollTop, inputs, list: Tracks.listState() });
        if (kept.size > 200) kept.delete(kept.keys().next().value);
    }
    /** A new history entry for `state`; the page already in view gets no second one. */
    function pushPlace(state) {
        keepPlace();
        if (samePlace(history.state, state)) return;
        entry = newEntry();
        history.pushState({ ...state, n: entry }, '');
    }
    let placing = 0;             // the scroll being put back; the user's own move stops it
    for (const ev of ['wheel', 'touchstart', 'mousedown', 'keydown']) window.addEventListener(ev, () => { placing++; }, { passive: true, capture: true });
    /** Puts a page back as it was left; a view that loads its rows late is followed for up to 3 s. */
    function restorePlace(place) {
        if (!place) return;
        for (const [id, value] of Object.entries(place.inputs)) {
            const box = el(id);
            if (!box || box.value === value) continue;
            box.value = value;
            box.dispatchEvent(new Event(box.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
        }
        Tracks.restoreList(place.list);
        const main = el('audio-main');
        const mine = ++placing;
        let tries = 0;
        const step = () => {
            if (mine !== placing) return;
            Tracks.renderUntil(place.top + main.clientHeight);
            main.scrollTop = place.top;
            if (Math.abs(main.scrollTop - place.top) > 2 && tries++ < 40) setTimeout(step, 75);
        };
        step();
    }

    const App = {
        reloadApple,
        /** Songs deleted from the library (operator, Wed 09 Dec 2026): out of the lists here and the player, no
         *  reload; `scan` is the server's lastScan after the delete, so the next live refresh does not reload either. */
        dropSongs(ids, scan) {
            const gone = new Set([].concat(ids));
            for (const id of gone) LIB.here.delete(id);
            indexLibrary(LIB.items.filter(i => !gone.has(i.id)));
            if (window.Player && Player.forget) Player.forget([...gone]);
            if (scan) lastScan = scan;
            rerender();
        },
        async reloadLibrary() {
            await reloadLibrary();
            App.go(currentView || 'listen', {}, { replace: true });
        },

        /** Shows a top-level view (listen, songs, artists, albums, playlists, search, requests, downloads, musicbrainz). */
        go(view, params = {}, { replace = false } = {}) {
            Views.stopPolling();
            Find.cancel();                 // a search still on its way must not open over the page gone to
            if (window.Ask) Ask.cancel();
            placing++;
            if (!replace) pushPlace({ view, params });
            currentView = params.nav || view;       // `nav`: the sidebar entry a page belongs to (a taste row opened whole)
            document.querySelectorAll('.nav-item').forEach(b => b.classList.toggle('active', b.dataset.view === currentView));
            if (view === 'songs') return App.open('all', { fromNav: true, replace: true });
            Tracks.clearCurrent();
            openKey = null;
            el('audio-main').scrollTop = 0;
            (Views[view] || Views.listen)(params);
            Tracks.renderSidebar();
        },

        /** Opens a list by key: all, pl:<id>, apple:<id>, album:<artist|album>, rel:<id> (an album not here),
         *  artist:<name> (its page, js/albums.js), artist-songs:<name> (its songs as a track list). */
        open(key, { keepFilter = false, replace = false, fromNav = false } = {}) {
            Views.stopPolling();
            if (key !== 'find') Find.cancel();
            if (window.Ask) Ask.cancel();
            if (!replace) pushPlace({ key });
            const before = Tracks.current();
            if (key.startsWith('artist:') && Albums.songsOf(key.slice(7)).length) {
                Tracks.clearCurrent();
                placing++;
                currentView = null;
                document.querySelectorAll('.nav-item').forEach(b => b.classList.remove('active'));
                openKey = key;
                if (!keepFilter) el('audio-main').scrollTop = 0;
                Albums.artist(key);
                Tracks.renderSidebar();
                return;
            }
            const album = key.startsWith('album:') || key.startsWith('rel:');
            const lists = Tracks.getPlaylists();
            let spec = lists.get(key);
            if (!spec && key.startsWith('album:')) {
                const k = key.slice(6);
                const all = LIB.known().filter(i => albumKeyOf(i) === k);
                if (!all.length) {               // a place kept from when every edition was one album (before 0.42.0)
                    const some = LIB.known().find(i => `${normKey(i.album_artist || i.artist)}|${normKey(i.album)}` === k);
                    if (some) { App.open(`album:${albumKeyOf(some)}`, { keepFilter, replace: true }); return; }
                }
                const copies = all.filter(i => !Albums.shown([i]).length);
                const items = Albums.shown(all)
                    .sort((a, b) => (a.disc || 0) - (b.disc || 0) || (a.track || 0) - (b.track || 0) || musicTitleOf(a).localeCompare(musicTitleOf(b)));
                const first = items[0] || {};
                spec = { key, name: first.album || 'Unknown Album', kind: `Album · ${artistText(first.album_artist || first.artist)}${first.year ? ` · ${first.year}` : ''}`, items, copies, sortTrack: true };
            }
            if (!spec && key.startsWith('rel:')) spec = Albums.releaseSpec(key);
            const own = spec ? spec.items : [];
            if (spec && album) spec = Albums.complete(spec);
            if (!spec && /^artist(-songs)?:/.test(key)) {
                const name = key.slice(key.indexOf(':') + 1);
                const items = Albums.songsOf(name);
                // by record (album, then disc / track), not by title (operator, Mon 30 Nov 2026)
                spec = { key, name: artistText(name), kind: 'Artist', items, defaultSort: { by: 'album', dir: 1 } };
            }
            if (!spec) spec = lists.get('all');
            spec = { ...spec, ordered: Boolean(spec.user || spec.apple || spec.sortTrack || spec.ordered),
                // a refresh (a song removed, the live reload) keeps the column the user sorted by
                sorted: Boolean(keepFilter && before && before.key === spec.key && before.sorted) };
            if (!keepFilter) { Tracks.clearCurrent(); placing++; }
            currentView = spec.key === 'all' ? 'songs' : (spec.nav || null);
            document.querySelectorAll('.nav-item').forEach(b => b.classList.toggle('active', b.dataset.view === currentView));
            if (!keepFilter) el('audio-main').scrollTop = 0;
            openKey = spec.key;
            Tracks.renderTrackList(spec, { keepSort: keepFilter });
            if (album && openKey === key) Albums.load(key, own);      // its whole song list, drawn when it arrives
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
        keepPlace();
        entry = s.n || null;
        if (s.key) App.open(s.key, { replace: true });
        else App.go(s.view || 'listen', s.params || {}, { replace: true });
        restorePlace(kept.get(entry));
    });
    // The mouse's back / forward buttons. Chromium goes back by itself on a button-3 mouseup the page did not keep:
    // without preventDefault one press went back twice (seen in Electron, Thu 24 Dec 2026).
    window.addEventListener('mouseup', (e) => {
        if (e.button !== 3 && e.button !== 4) return;
        e.preventDefault();
        if (e.button === 3) history.back(); else history.forward();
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
        // settings: the server address, and whether a skip may offer "Not for me?" (operator, Tue 01 Dec 2026)
        el('btn-settings').addEventListener('click', (e) => showMenu(e, [
            ...(window.vm.isWeb ? [] : [{ label: 'Server address…', icon: 'settings', onClick: openSettings }]),
            ...(window.vm.readAppleLibrary ? [{ label: 'Import from Apple Music…', icon: 'download', onClick: () => AppleImport.open() }] : []),
            ...(window.vm.isWeb ? [] : ['sep']),
            { label: 'Offer "Not for me?" after a skip', check: SETTINGS.notForMePrompt !== false, onClick: async () => {
                SETTINGS.notForMePrompt = SETTINGS.notForMePrompt === false;
                await saveSettings();
                showToast(SETTINGS.notForMePrompt ? 'A skip in your generated pages may offer "Not for me?" again' : '"Not for me?" will not be offered after skips');
            } },
            // operator, Tue 08 Dec 2026: to try the visualizer along the bottom, and lyrics lit a little early
            'sep',
            { heading: 'Visualizer' },
            { label: 'At the bottom', check: SETTINGS.visualizerBottom !== false, onClick: async () => {
                SETTINGS.visualizerBottom = SETTINGS.visualizerBottom === false;
                if (window.placeVisualizer) placeVisualizer();
                await saveSettings();
            } },
            ...[['waves', 'Waves'], ['bars', 'Bars']].map(([style, label]) => ({
                label, check: (SETTINGS.visualizerStyle === 'bars' ? 'bars' : 'waves') === style,
                onClick: async () => { SETTINGS.visualizerStyle = style; await saveSettings(); },
            })),
            // row ends (Tue 15 Dec 2026): two looks to compare, chevrons on hover or a glow
            'sep',
            { heading: 'Row ends' },
            ...[['arrows', 'Arrows on hover'], ['glow', 'Glow on hover']].map(([look, label]) => ({
                label, check: (SETTINGS.rowEdges === 'glow' ? 'glow' : 'arrows') === look,
                onClick: async () => { SETTINGS.rowEdges = look; document.body.classList.toggle('edges-glow', look === 'glow'); await saveSettings(); },
            })),
            ...(window.LyricsPanel ? ['sep', { heading: 'Lyrics' }] : []),
            ...(window.LyricsPanel ? LyricsPanel.LEADS_MS : []).map(ms => ({
                label: ms ? `Lit ${ms} ms early` : 'Lit on time',
                check: (SETTINGS.lyricsLeadMs ?? LyricsPanel.LEAD_DEFAULT_MS) === ms,
                onClick: async () => { SETTINGS.lyricsLeadMs = ms; await saveSettings(); },
            })),
        ]));
        el('btn-nav-toggle').addEventListener('click', () => App.toggleNav());
        window.SETTINGS = await window.vm.getSettings();
        window.SERVER = SETTINGS.serverUrl;
        document.body.classList.toggle('nav-collapsed', Boolean(SETTINGS.navCollapsed));
        document.body.classList.toggle('edges-glow', SETTINGS.rowEdges === 'glow');
        Find.init();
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
        // pins (operator, Tue 01 Dec 2026): a pinned nav entry goes to the top of its own group; right-click to pin
        const applyNavPins = () => document.querySelectorAll('.nav-group').forEach(g => {
            const pins = SETTINGS.pinnedNav || [];
            const items = [...g.querySelectorAll(':scope > .nav-item')];
            items.sort((a, b) => {
                const pa = pins.indexOf(a.dataset.view), pb = pins.indexOf(b.dataset.view);
                if (pa >= 0 || pb >= 0) return (pa < 0 ? 1e9 : pa) - (pb < 0 ? 1e9 : pb);
                return (+a.dataset.order) - (+b.dataset.order);
            });
            items.forEach(n => { g.appendChild(n); n.classList.toggle('is-pinned', pins.includes(n.dataset.view)); });
        });
        document.querySelectorAll('.nav-item').forEach((b, i) => {
            b.dataset.order = i;
            b.addEventListener('contextmenu', (e) => {
                const pins = SETTINGS.pinnedNav || [];
                const on = pins.includes(b.dataset.view);
                showMenu(e, [{ label: on ? 'Unpin' : 'Pin to the top', icon: 'pin', onClick: () => {
                    SETTINGS.pinnedNav = on ? pins.filter(v => v !== b.dataset.view) : [...pins, b.dataset.view];
                    saveSettings();
                    applyNavPins();
                } }]);
            });
        });
        applyNavPins();
        window.applyPlayerSettings();
        el('view').innerHTML = '<div class="empty">Loading the library…</div>';
        const ok = await reloadLibrary();
        if (ok) {
            const [shared] = await Promise.all([api('/api/v1/profiles/playlists/all').catch(() => []), reloadApple()]);
            LIB.shared = Array.isArray(shared) ? shared : [];
            indexLibrary(LIB.items);
            window.restoreAudio(LIB.items);
        }
        entry = newEntry();
        history.replaceState({ view: 'listen', params: {}, n: entry }, '');
        App.go('listen', {}, { replace: true });
        setInterval(liveRefresh, LIVE_MS);
        window.addEventListener('focus', liveRefresh);
        document.addEventListener('visibilitychange', liveRefresh);
    });
})();
