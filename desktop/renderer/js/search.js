/* ==========================================================================
   Sidebar search (operator, Thu 03 Dec 2026): one box at the top of the sidebar.
     scope   Library   the songs on this PC            Catalog   the whole music reference (vault-raggae)
     mode    Words     titles, artists, albums         Meaning   what it is about / sounds like
             Hybrid    both, fused (reciprocal rank)
   Library + Words filters as you type; the others ask the gateway on Enter. Library results open as a track list
   ("find"); catalog results as a grid of releases (Request / In the library), like New Releases.
     Library · Meaning   GET /api/v1/search/songs   (CLaMP 3: text and sound in one space; the model starts on
                                                     demand, ~40 s the first time)
     Library · Hybrid    the words list and the meaning list fused (RRF, k 60)
     Catalog · *         GET /api/v1/search/catalog (fts | semantic | hybrid, as in the Rust catalog)
   ========================================================================== */
(function () {
    const RRF_K = 60;
    let typingTimer = null;
    let seq = 0;
    let lastLibrary = null;          // { q, mode }: a library reload shows the search again (App.go(currentView))
    let lastCatalog = null;

    const opts = () => ({ scope: (SETTINGS.search && SETTINGS.search.scope) || 'library', mode: (SETTINGS.search && SETTINGS.search.mode) || 'words' });

    function init() {
        const box = el('nav-search');
        if (!box) return;
        const paint = () => {
            const o = opts();
            document.querySelectorAll('#nav-search-scope button').forEach(b => b.classList.toggle('on', b.dataset.scope === o.scope));
            document.querySelectorAll('#nav-search-mode button').forEach(b => b.classList.toggle('on', b.dataset.mode === o.mode));
            box.placeholder = o.scope === 'catalog' ? 'Search the whole catalog' : 'Search your library';
            el('nav-search-hint').textContent = o.scope === 'library' && o.mode === 'words' ? '' : 'Enter to search';
        };
        const set = (k, v) => {
            SETTINGS.search = { ...opts(), [k]: v };
            saveSettings();
            paint();
            if (box.value.trim() && (opts().scope === 'library' && opts().mode === 'words')) run();
        };
        document.querySelectorAll('#nav-search-scope button').forEach(b => b.addEventListener('click', () => set('scope', b.dataset.scope)));
        document.querySelectorAll('#nav-search-mode button').forEach(b => b.addEventListener('click', () => set('mode', b.dataset.mode)));
        box.addEventListener('input', () => {
            const o = opts();
            if (o.scope !== 'library' || o.mode !== 'words') return;
            clearTimeout(typingTimer);
            typingTimer = setTimeout(run, 180);
        });
        box.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') { e.preventDefault(); clearTimeout(typingTimer); run(); }
            else if (e.key === 'Escape') { box.value = ''; box.blur(); }
        });
        // collapsed sidebar: the magnifier opens it and puts the cursor in the box
        el('nav-search-icon').addEventListener('click', () => {
            if (document.body.classList.contains('nav-collapsed')) App.toggleNav(false);
            box.focus();
        });
        paint();
    }

    function run() {
        const q = el('nav-search').value.trim();
        if (!q) return;
        const o = opts();
        if (o.scope === 'catalog') { App.go('find_catalog', { q, mode: o.mode }); return; }
        library(q, o.mode);
    }

    // ── library ──
    const fold = (v) => normKey(v).replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

    /** Every word somewhere in title / artist / album / album artist / genre; a title hit ranks first. */
    function words(q) {
        const ws = fold(q).split(' ').filter(Boolean);
        if (!ws.length) return [];
        const out = [];
        for (const it of LIB.items) {
            const title = fold(musicTitleOf(it));
            const rest = fold(`${it.artist || ''} ${it.album_artist || ''} ${it.album || ''} ${it.genre || ''}`);
            const hay = `${title} ${rest}`;
            if (!ws.every(w => hay.includes(w))) continue;
            const phrase = ws.join(' ');
            const score = (title === phrase ? 0 : title.startsWith(phrase) ? 1 : title.includes(phrase) ? 2
                : ws.every(w => title.includes(w)) ? 3 : fold(it.artist).includes(phrase) ? 4 : 5);
            out.push([score, it]);
        }
        out.sort((a, b) => a[0] - b[0] || (b[1].plays || 0) - (a[1].plays || 0) || musicTitleOf(a[1]).localeCompare(musicTitleOf(b[1])));
        return out.map(([, it]) => it);
    }

    async function meaning(q) {
        const r = await api(`/api/v1/search/songs?${new URLSearchParams({ q, k: '80' })}`, { timeout: 130000 });
        return (r.hits || []).map(h => LIB.byVw.get(h.vw_id) || LIB.byPath.get(String(h.path || '').replace(/\//g, '\\').toLowerCase())).filter(Boolean);
    }

    /** Reciprocal-rank fusion of ranked lists (each a list of library items). */
    function fuse(...lists) {
        const score = new Map();
        for (const list of lists) list.forEach((it, i) => score.set(it, (score.get(it) || 0) + 1 / (RRF_K + i + 1)));
        return [...score.entries()].sort((a, b) => b[1] - a[1]).map(([it]) => it);
    }

    async function library(q, mode) {
        lastLibrary = { q, mode };
        const mine = ++seq;
        const label = { words: 'words', meaning: 'meaning', hybrid: 'words + meaning' }[mode];
        let items;
        if (mode === 'words') items = words(q).slice(0, 500);
        else {
            show(q, label, [], mode === 'meaning' ? 'Listening for it… (the sound model may take ~40 s to start)' : 'Searching…');
            try {
                const near = await meaning(q);
                items = mode === 'meaning' ? near : fuse(words(q).slice(0, 200), near);
            } catch (e) {
                if (mine !== seq) return;
                items = mode === 'hybrid' ? words(q).slice(0, 500) : [];
                showToast(`Meaning search: ${e.message}${mode === 'hybrid' ? ' (words only)' : ''}`, 'error');
            }
        }
        if (mine !== seq) return;
        show(q, label, items);
    }

    function show(q, label, items, pending) {
        LIB.dynamic.set('find', {
            name: `“${q}”`,
            kind: pending || `Search · your library · ${label} · ${items.length ? `${items.length} song${items.length === 1 ? '' : 's'}` : 'nothing found'}`,
            raw: items.map(it => ({ path: it.path, vw_id: it.vw_id })),
        });
        App.open('find', { replace: App.currentKey() === 'find' });
    }

    // ── catalog: a view of its own (App.go keeps it in the back / forward history) ──
    // the library reloaded (App.go(currentView)): the same search, on the new library
    Views.find = () => (lastLibrary ? library(lastLibrary.q, lastLibrary.mode) : Views.listen());

    Views.find_catalog = async function (params = {}) {
        if (!params.q && lastCatalog) params = lastCatalog;
        const { q = '', mode = 'words' } = params;
        if (!q) { Views.listen(); return; }
        lastCatalog = { q, mode };
        const view = el('view');
        const mine = ++seq;
        const label = { words: 'words', meaning: 'meaning', hybrid: 'hybrid' }[mode] || mode;
        view.innerHTML = `<div class="row"><h1 class="view-title grow">“${escapeHtml(q)}”</h1><span class="muted">Search · the whole catalog · ${label}</span></div>
            <div class="empty">Searching the catalog…</div>`;
        let data;
        try { data = await api(`/api/v1/search/catalog?${new URLSearchParams({ q, mode, limit: '60' })}`, { timeout: 70000 }); }
        catch (e) { if (mine === seq) view.querySelector('.empty').textContent = `The catalog did not answer: ${e.message}`; return; }
        if (mine !== seq) return;
        const rows = (data.results || []).map(r => ({
            title: r.title, artist: r.subtitle_or_artist || (r.cast_or_credits || [])[0] || '',
            type: (r.genres || [])[0] || '', date: r.release_date || r.year || '',
            cover: r.poster_url, cover_file: r.poster_local_path, mbUrl: r.external_ids && r.external_ids.mbid ? `https://musicbrainz.org/release/${r.external_ids.mbid}` : null,
            genres: (r.genres || []).slice(1),
        }));
        view.innerHTML = `<div class="row"><h1 class="view-title grow">“${escapeHtml(q)}”</h1>
            <span class="muted">${rows.length} release${rows.length === 1 ? '' : 's'} · the whole catalog · ${label}</span></div>
            <div class="grid" id="find-grid"></div>`;
        const grid = el('find-grid');
        if (!rows.length) { grid.outerHTML = '<div class="empty">Nothing in the catalog matches.</div>'; return; }
        rows.forEach(r => grid.appendChild(Views.releaseCard(r, { context: 'search' })));
    };

    window.Find = { init, words, fuse };
})();
