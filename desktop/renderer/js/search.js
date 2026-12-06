/* ==========================================================================
   Sidebar search (operator, Thu 03 Dec 2026; the query language of phase 7, Sun 06 Dec 2026).

   One box, no toggles: what it does is typed (js/search-query.js has the grammar) and shown in the pill at its right
   edge (`Lib · Words`). Recognised tokens are coloured as you type; `key:` opens suggestions (Ctrl+Space too); a bare
   year offers a "y:1999" chip instead of being guessed.

     where   lib: (default) the songs on this PC      cat: the whole music reference (vault-raggae)
     how     default: words as you type, meaning added on Enter (RRF, k 60)
             w: words only      sem: meaning only      h: both on Enter
   Library filters run here, on the songs already loaded (no request); only the meaning half asks the gateway, and
   never when there are no words to listen for. Catalog searches run on Enter: the filters the gateway takes
   (years, one genre) go with the words; the rest are checked on its answers.

     Library meaning    GET /api/v1/search/songs    (CLaMP 3; the model starts on demand, ~40 s the first time)
     Catalog            GET /api/v1/search/catalog  (fts | semantic | hybrid; filters only: a browse, no model)
   ========================================================================== */
(function () {
    const RRF_K = 60;
    const Q = window.SearchQuery;
    const norm = (p) => String(p || '').replace(/\//g, '\\').toLowerCase();
    let typingTimer = null;
    let seq = 0;
    let lastLibrary = null;          // the query text: a library reload shows the search again (App.go(currentView))
    let lastCatalog = null;
    let acIndex = 0;

    const parse = (text) => Q.parse(text);

    // ── the box: colours, pill, chips, suggestions ──
    function paint() {
        const box = el('nav-search');
        const q = parse(box.value);
        // the coloured copy under the (transparent) text
        const hl = el('nav-search-hl');
        const s = box.value;
        let html = '', at = 0;
        for (const sp of q.spans) {
            html += escapeHtml(s.slice(at, sp.start));
            html += `<span class="sq-${sp.type}${sp.raw.startsWith('-') || sp.raw.startsWith('!') ? ' sq-neg' : ''}">${escapeHtml(s.slice(sp.start, sp.end))}</span>`;
            at = sp.end;
        }
        hl.innerHTML = html + escapeHtml(s.slice(at)) + ' ';
        hl.scrollLeft = box.scrollLeft;
        // the pill: where · how (· hint)
        const d = Q.describe(q);
        const pill = el('nav-search-pill');
        pill.innerHTML = `<b>${d.where}</b> · ${d.how}`;
        pill.title = [d.hint, 'Click to change where and how'].filter(Boolean).join(' · ');
        box.placeholder = q.scope === 'catalog' ? 'Search the whole catalog' : 'Search your library  (a: y: g: d: …)';
        // under the box: an error, or the year chip
        const under = el('nav-search-under');
        const err = q.errors[0];
        if (err) under.innerHTML = `<span class="sq-msg">${escapeHtml(err.message)}</span>`;
        else if (q.suggestions.length) under.innerHTML = q.suggestions.map((g, i) => `<button class="sq-chip" data-sug="${i}">${escapeHtml(g.label)}?</button>`).join('');
        else under.innerHTML = d.hint ? `<span class="sq-hint">${escapeHtml(d.hint)}</span>` : '';
        under.querySelectorAll('[data-sug]').forEach(b => b.addEventListener('mousedown', (e) => {
            e.preventDefault();
            const g = q.suggestions[Number(b.dataset.sug)].replace;
            setText(s.slice(0, g.start) + g.text + s.slice(g.end), g.start + g.text.length);
            run();
        }));
        return q;
    }

    function setText(text, cursor) {
        const box = el('nav-search');
        box.value = text;
        box.setSelectionRange(cursor, cursor);
        box.focus();
        paint();
    }

    function hideAc() { const ac = el('nav-search-ac'); ac.hidden = true; ac.innerHTML = ''; }

    function showAc(force = false) {
        const box = el('nav-search');
        const typedNow = (/(\S*)$/.exec(box.value.slice(0, box.selectionStart)) || ['', ''])[1].replace(/^[-!]/, '').toLowerCase();
        // a value typed in full needs no suggestion
        const list = Q.complete(box.value, box.selectionStart).filter(c => c.label.toLowerCase() !== typedNow);
        const ac = el('nav-search-ac');
        const word = /(^|\s)[-!]?[A-Za-z]*(:[^\s"]*)?$/.exec(box.value.slice(0, box.selectionStart));
        // keys only once two letters are typed (or Ctrl+Space); values as soon as `key:` is there
        if (!list.length || (!force && word && !word[0].includes(':') && word[0].trim().replace(/^[-!]/, '').length < 2)) { hideAc(); return; }
        acIndex = Math.min(acIndex, list.length - 1);
        ac.innerHTML = list.slice(0, 8).map((c, i) => `<div class="sq-ac__row${i === acIndex ? ' on' : ''}" data-i="${i}"><b>${escapeHtml(c.label)}</b>${c.detail ? `<small>${escapeHtml(c.detail)}</small>` : ''}</div>`).join('');
        ac.hidden = false;
        ac.querySelectorAll('[data-i]').forEach(r => r.addEventListener('mousedown', (e) => { e.preventDefault(); pick(list[Number(r.dataset.i)]); }));
        ac._list = list;
    }

    function pick(c) {
        const box = el('nav-search');
        const cur = box.selectionStart;
        const text = box.value.slice(0, c.from) + c.insert + box.value.slice(cur);
        setText(text, c.from + c.insert.length);
        if (c.insert.endsWith(':')) showAc(true); else { hideAc(); typed(); }
    }

    /** The pill's menu: where and how, written into the text (the text stays the only state). */
    function pillMenu(ev) {
        const box = el('nav-search');
        const q = parse(box.value);
        const strip = (types) => {
            let s = box.value;
            for (const sp of [...q.spans].reverse()) if (types.includes(sp.type)) s = s.slice(0, sp.start) + s.slice(sp.end).replace(/^\s+/, '');
            return s.trim();
        };
        const setScope = (tok) => { const rest = strip(['scope']); setText(tok ? `${tok} ${rest}` : rest, 999); typed(); };
        const setMode = (tok) => {
            let s = strip(['mode']);
            const scope = /^(lib|cat):\s*/.exec(s);
            s = scope ? `${scope[0]}${tok ? `${tok} ` : ''}${s.slice(scope[0].length)}` : `${tok ? `${tok} ` : ''}${s}`;
            setText(s, 999);
            typed();
        };
        showMenu(ev, [
            { heading: 'Where' },
            { label: 'Library', check: q.scope === 'library', onClick: () => setScope('') },
            { label: 'Catalog  (cat:)', check: q.scope === 'catalog', onClick: () => setScope('cat:') },
            'sep',
            { heading: 'How' },
            { label: 'Words, meaning on Enter', check: q.mode === 'auto', onClick: () => setMode('') },
            { label: 'Words only  (w:)', check: q.mode === 'words', onClick: () => setMode('w:') },
            { label: 'Meaning only  (sem:)', check: q.mode === 'meaning', onClick: () => setMode('sem:') },
            { label: 'Both  (h:)', check: q.mode === 'hybrid', onClick: () => setMode('h:') },
            'sep',
            { label: 'Search syntax…', onClick: () => showToast('a:artist  al:album  t:title  y:2000..2005  g:rock,punk  d:<7d  dur:<3m  plays:0  has:lyrics  sort:-plays  "exact"  -not  a | b', 'info') },
        ], 'nav-search-menu');
    }

    /** Typing: the library's words and filters at once; anything slower waits for Enter. */
    function typed() {
        const q = paint();
        if (q.scope !== 'library' || q.empty || q.errors.length) return;
        clearTimeout(typingTimer);
        typingTimer = setTimeout(() => library(el('nav-search').value, { enter: false }), 180);
    }

    function init() {
        const box = el('nav-search');
        if (!box) return;
        box.addEventListener('input', () => { acIndex = 0; typed(); showAc(); });
        box.addEventListener('scroll', () => { el('nav-search-hl').scrollLeft = box.scrollLeft; });
        box.addEventListener('keydown', (e) => {
            const ac = el('nav-search-ac');
            if (!ac.hidden && ac._list) {
                if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); acIndex = (acIndex + (e.key === 'ArrowDown' ? 1 : -1) + Math.min(8, ac._list.length)) % Math.min(8, ac._list.length); showAc(true); return; }
                if (e.key === 'Tab' || (e.key === 'Enter' && ac._list[acIndex] && !box.value.slice(0, box.selectionStart).endsWith(ac._list[acIndex].label))) {
                    e.preventDefault(); pick(ac._list[acIndex]); return;
                }
                if (e.key === 'Escape') { e.preventDefault(); hideAc(); return; }
            }
            if (e.key === ' ' && e.ctrlKey) { e.preventDefault(); showAc(true); return; }
            if (e.key === 'Enter') { e.preventDefault(); clearTimeout(typingTimer); hideAc(); run(); }
            else if (e.key === 'Escape') { box.value = ''; paint(); box.blur(); }
        });
        box.addEventListener('blur', () => setTimeout(hideAc, 120));
        el('nav-search-pill').addEventListener('click', pillMenu);
        // collapsed sidebar: the magnifier opens it and puts the cursor in the box
        el('nav-search-icon').addEventListener('click', () => {
            if (document.body.classList.contains('nav-collapsed')) App.toggleNav(false);
            box.focus();
        });
        paint();
    }

    function run() {
        const text = el('nav-search').value.trim();
        const q = parse(text);
        if (q.empty) return;
        if (q.errors.length) { showToast(q.errors[0].message, 'error'); return; }
        if (q.scope === 'catalog') { App.go('find_catalog', { q: text }); return; }
        library(text, { enter: true });
    }

    // ── library ──
    const songs = new WeakMap();        // item -> the fields the grammar reads (folded text cached on it)
    function songOf(it) {
        let s = songs.get(it);
        if (!s) {
            s = {
                title: musicTitleOf(it), artist: it.artist, album: it.album, album_artist: it.album_artist, genre: it.genre,
                year: it.year, duration: it.duration, added: it.mtime, lyrics: it.lyrics, embedded: it.embedded,
                cover: !!(it.artFile || it.coverUrl),
                get plays() { return it.plays || 0; },
                get favorite() { return favs().has(norm(it.path)); },
            };
            songs.set(it, s);
        }
        return s;
    }
    let favSet = null, favSrc = null;
    function favs() {
        if (favSrc !== SETTINGS.favorites) { favSrc = SETTINGS.favorites; favSet = new Set((favSrc || []).map(norm)); }
        return favSet;
    }

    /** The filters, then the words' rank (title hits first), then plays; `sort:` last. */
    function words(q) {
        const now = Date.now();
        const out = [];
        for (const it of LIB.items) {
            const s = songOf(it);
            if (!Q.matches(q, s, { now })) continue;
            out.push([Q.rank(q, s), it]);
        }
        out.sort((a, b) => a[0] - b[0] || (b[1].plays || 0) - (a[1].plays || 0) || musicTitleOf(a[1]).localeCompare(musicTitleOf(b[1])));
        return sortItems(q, out.map(([, it]) => it));
    }
    const sortItems = (q, items) => {
        if (!q.sort) return items;
        const sorted = Q.sortSongs(q, items.map(songOf));
        const back = new Map(items.map(it => [songOf(it), it]));
        return sorted.map(s => back.get(s));
    };

    async function meaning(q) {
        const r = await api(`/api/v1/search/songs?${new URLSearchParams({ q: q.meaningText, k: '120' })}`, { timeout: 130000 });
        const now = Date.now();
        // the filters hold for the meaning half too
        return (r.hits || []).map(h => LIB.byVw.get(h.vw_id) || LIB.byPath.get(String(h.path || '').replace(/\//g, '\\').toLowerCase()))
            .filter(it => it && Q.matches({ ...q, clauses: q.clauses.filter(c => c.any.every(t => t.kind !== 'text' || t.negated)) }, songOf(it), { now }));
    }

    /** Reciprocal-rank fusion of ranked lists (each a list of library items). */
    function fuse(...lists) {
        const score = new Map();
        for (const list of lists) list.forEach((it, i) => score.set(it, (score.get(it) || 0) + 1 / (RRF_K + i + 1)));
        return [...score.entries()].sort((a, b) => b[1] - a[1]).map(([it]) => it);
    }

    async function library(text, { enter }) {
        lastLibrary = text;
        const q = parse(text);
        const mine = ++seq;
        const listen = enter && q.needsMeaning;              // the sound model: on Enter, with words to listen for
        const how = q.mode === 'meaning' ? 'meaning' : listen ? 'words + meaning' : q.freeText ? 'words' : 'filters';
        let items;
        if (!listen) items = q.mode === 'meaning' && q.freeText ? [] : words(q).slice(0, 2000);
        else {
            const first = q.mode === 'meaning' ? [] : words(q).slice(0, 2000);
            show(text, how, first, q.mode === 'meaning' ? 'Listening for it… (the sound model may take ~40 s to start)' : null, true);
            try {
                const near = await meaning(q);
                items = q.mode === 'meaning' ? sortItems(q, near) : sortItems(q, fuse(first.slice(0, 200), near).concat(first.slice(200)));
            } catch (e) {
                if (mine !== seq) return;
                items = q.mode === 'meaning' ? [] : first;
                showToast(`Meaning search: ${e.message}${q.mode === 'meaning' ? '' : ' (words only)'}`, 'error');
            }
        }
        if (mine !== seq) return;
        show(text, how, items);
    }

    function show(text, how, items, pending, waiting) {
        LIB.dynamic.set('find', {
            name: `“${text}”`,
            kind: pending || `Search · your library · ${how}${waiting ? ' (meaning on its way…)' : ''} · ${items.length ? `${items.length} song${items.length === 1 ? '' : 's'}` : 'nothing found'}`,
            raw: items.map(it => ({ path: it.path, vw_id: it.vw_id })),
        });
        App.open('find', { replace: App.currentKey() === 'find' });
    }

    // ── catalog: a view of its own (App.go keeps it in the back / forward history) ──
    // the library reloaded (App.go(currentView)): the same search, on the new library
    Views.find = () => (lastLibrary ? library(lastLibrary, { enter: false }) : Views.listen());

    Views.find_catalog = async function (params = {}) {
        if (!params.q && lastCatalog) params = lastCatalog;
        const text = String(params.q || '');
        const q = parse(text);
        if (q.empty) { Views.listen(); return; }
        lastCatalog = { q: text };
        const req = Q.catalogRequest(q);
        const modeParam = !req.q ? 'words' : q.mode === 'auto' ? (q.vibe.length || q.freeText ? 'hybrid' : 'words') : q.mode;
        const label = !req.q ? 'filters' : { words: 'words', meaning: 'meaning', hybrid: 'words + meaning' }[modeParam];
        const view = el('view');
        const mine = ++seq;
        const note = req.unsupported.length ? ` · ${req.unsupported.map(f => `${f}:`).join(' ')} only applies to the library` : '';
        view.innerHTML = `<div class="row"><h1 class="view-title grow">“${escapeHtml(text)}”</h1><span class="muted">Search · the whole catalog · ${label}${escapeHtml(note)}</span></div>
            <div class="empty">Searching the catalog…</div>`;
        const qs = new URLSearchParams({ mode: modeParam, limit: '100' });
        if (req.q || q.vibe.length) qs.set('q', [req.q, ...(modeParam === 'words' ? [] : q.vibe)].filter(Boolean).join(' '));
        for (const [k, v] of Object.entries(req.params)) qs.set(k, String(v));
        let data;
        try { data = await api(`/api/v1/search/catalog?${qs}`, { timeout: 70000 }); }
        catch (e) { if (mine === seq) view.querySelector('.empty').textContent = `The catalog did not answer: ${e.message}`; return; }
        if (mine !== seq) return;
        const now = Date.now();
        const rows = (data.results || data.items || []).map(r => ({
            title: r.title, artist: r.subtitle_or_artist || (r.cast_or_credits || [])[0] || '',
            type: (r.genres || [])[0] || '', date: r.release_date || r.year || '', year: r.year,
            cover: r.poster_url, cover_file: r.poster_local_path, mbUrl: r.external_ids && r.external_ids.mbid ? `https://musicbrainz.org/release/${r.external_ids.mbid}` : null,
            genres: (r.genres || []).slice(1), allGenres: r.genres || [],
        })).filter(r => Q.matches(req.after, {
            // a release: its title is the album's; fields the catalog has no value for never match
            title: r.title, album: r.title, artist: r.artist, album_artist: r.artist, genre: r.allGenres.join(' '),
            year: r.year || (parseInt(String(r.date).slice(0, 4), 10) || null),
        }, { now })).slice(0, 60);
        view.innerHTML = `<div class="row"><h1 class="view-title grow">“${escapeHtml(text)}”</h1>
            <span class="muted">${rows.length} release${rows.length === 1 ? '' : 's'} · the whole catalog · ${label}${escapeHtml(note)}</span></div>
            <div class="grid" id="find-grid"></div>`;
        const grid = el('find-grid');
        if (!rows.length) { grid.outerHTML = '<div class="empty">Nothing in the catalog matches.</div>'; return; }
        rows.forEach(r => grid.appendChild(Views.releaseCard(r, { context: 'search' })));
    };

    window.Find = { init, words: (text) => words(parse(text)), fuse, parse };
})();
