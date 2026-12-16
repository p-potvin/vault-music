/* Views other than track lists: Listen Now, Artists, Albums, Playlists, Search & Download, Requests, Downloads,
   Catalog Matching. Each renders into #view; App (app.js) switches between them. */
(function () {
    const V = {};
    let pollTimer = null;

    let stream = null;            // the Catalog Matching job's server-sent events, closed with the view
    function stopPolling() { clearInterval(pollTimer); pollTimer = null; if (stream) { stream.close(); stream = null; } }
    function poll(fn, ms) { stopPolling(); fn(); pollTimer = setInterval(() => { if (document.hasFocus()) fn(); }, ms); }
    V.stopPolling = stopPolling;

    function card({ key, name, sub, items, round = false, onClick }) {
        const c = document.createElement('div');
        c.className = 'card' + (round ? ' card--round' : '');
        const text = `<div class="card__title" title="${escapeHtml(name)}">${escapeHtml(name)}</div><div class="card__sub">${escapeHtml(sub || '')}</div>`;
        c.innerHTML = round
            ? `<div class="card__art">${Tracks.coverHtml(key, items, name, false)}</div>${text}`
            : `<div class="card__art">${Tracks.coverHtml(key, items, name, false)}<div class="card__overlay">${text}</div></div>`;
        c.addEventListener('click', onClick || (() => App.open(key)));
        // albums and artists: the song menu's actions for all their songs (Tracks.showGroupMenu, Tue 15 Dec 2026)
        const target = String(key || '').startsWith('album:') ? 'album' : String(key || '').startsWith('artist:') ? 'artist' : null;
        if (target) c.addEventListener('contextmenu', (e) => {
            e.preventDefault();
            Tracks.showGroupMenu(e, { kind: target, key, name, songs: items || [] });
        });
        return c;
    }

    function albumGroups(items) {
        const map = new Map();
        for (const it of items) {
            const key = albumKeyOf(it);
            if (!map.has(key)) map.set(key, { key: `album:${key}`, name: it.album || 'Unknown Album', artist: it.album_artist || it.artist || '', items: [], year: it.year, added: 0 });
            const g = map.get(key);
            g.items.push(it);
            g.added = Math.max(g.added, it.mtime || 0);
            if (!g.year && it.year) g.year = it.year;
        }
        return [...map.values()];
    }
    V.albumGroups = albumGroups;

    function artistGroups(items) {
        const map = new Map();
        for (const it of items) {
            const name = it.album_artist || it.artist || 'Unknown Artist';
            const k = normKey(name);
            if (!map.has(k)) map.set(k, { key: `artist:${name}`, name, items: [], albums: new Set() });
            const g = map.get(k);
            g.items.push(it);
            g.albums.add(albumKeyOf(it));
        }
        return [...map.values()];
    }
    V.artistGroups = artistGroups;

    // ── Listen Now ──
    V.listen = function () {
        const view = el('view');
        const items = LIB.items;
        view.innerHTML = `<h1 class="view-title">Listen Now</h1>`;
        const section = (title, sub) => {
            const h = document.createElement('h2');
            h.className = 'section-title';
            h.innerHTML = `${escapeHtml(title)}${sub ? ` <small>${escapeHtml(sub)}</small>` : ''}`;
            view.appendChild(h);
            const g = document.createElement('div');
            g.className = 'grid grid--row';
            view.appendChild(g);
            edgeRow(g);
            return g;
        };

        const recentAlbums = albumGroups(items).sort((a, b) => b.added - a.added).slice(0, 14);
        const g1 = section('Recently added');
        recentAlbums.forEach(a => g1.appendChild(card({ key: a.key, name: a.name, sub: a.artist, items: a.items })));

        const played = items.filter(i => i.last_played).sort((a, b) => String(b.last_played).localeCompare(String(a.last_played)));
        if (played.length) {
            const seen = new Set();
            const g2 = section('Recently played');
            for (const it of played) {
                const k = albumKeyOf(it);
                if (seen.has(k)) continue;
                seen.add(k);
                const grp = items.filter(x => albumKeyOf(x) === k);
                g2.appendChild(card({ key: `album:${k}`, name: it.album || 'Unknown Album', sub: it.artist, items: grp }));
                if (seen.size >= 14) break;
            }
        }

        const top = items.filter(i => i.plays > 0).sort((a, b) => b.plays - a.plays).slice(0, 50);
        if (top.length) {
            const h = document.createElement('h2');
            h.className = 'section-title';
            h.innerHTML = `Most played <small>${top.length} songs</small> <button class="btn btn-sm" id="ln-play-top">${icon('play', 12)} Play</button>`;
            view.appendChild(h);
            el('ln-play-top').onclick = () => window.playAudio(top[0], top, 0);
            const list = document.createElement('div');
            list.className = 'panel';
            list.innerHTML = `<table class="table"><tbody>${top.slice(0, 10).map((t, i) => `
                <tr data-i="${i}" style="cursor:default"><td class="num" style="width:28px">${i + 1}</td>
                <td>${escapeHtml(musicTitleOf(t))}</td><td class="muted">${escapeHtml(t.artist || '')}</td>
                <td class="muted">${escapeHtml(t.album || '')}</td><td class="num">${t.plays} plays</td></tr>`).join('')}</tbody></table>`;
            list.querySelectorAll('tr').forEach(tr => tr.addEventListener('dblclick', () => { const i = +tr.dataset.i; window.playAudio(top[i], top, i); }));
            view.appendChild(list);
        }

        const pls = [...Tracks.getPlaylists().values()].filter(p => p.user || p.apple);
        const pinned = new Set(SETTINGS.pinned || []);
        const shown = [...pls.filter(p => pinned.has(p.key)), ...pls.filter(p => p.user && !pinned.has(p.key)),
            ...pls.filter(p => p.apple && !pinned.has(p.key)).sort((a, b) => b.items.length - a.items.length)].slice(0, 14);
        if (shown.length) {
            const g3 = section('Playlists');
            shown.forEach(p => g3.appendChild(card({ key: p.key, name: p.name, sub: `${p.items.length} songs${p.apple ? ' · Apple Music' : ''}`, items: p.items })));
        }

        if (!items.length) view.insertAdjacentHTML('beforeend', '<div class="empty">The library is empty, or vault-music is not answering (see the bottom left).</div>');
    };

    // ── Artists / Albums / Playlists grids ──
    function gridView(title, entries, { round = false, filterPlaceholder = 'Filter…', sorts = null } = {}) {
        const view = el('view');
        view.innerHTML = `<div class="row"><h1 class="view-title grow">${escapeHtml(title)}</h1>
            ${sorts ? `<select class="input" id="grid-sort">${sorts.map(s => `<option value="${s.key}">${escapeHtml(s.label)}</option>`).join('')}</select>` : ''}
            <input class="input" id="grid-filter" placeholder="${escapeHtml(filterPlaceholder)}" style="width:220px"></div>
            <div class="grid" id="grid"></div>`;
        const grid = el('grid');
        const draw = () => {
            const term = el('grid-filter').value.toLowerCase().trim();
            let list = term ? entries.filter(e => `${e.name} ${e.sub || ''}`.toLowerCase().includes(term)) : entries;
            if (sorts) { const s = sorts.find(x => x.key === el('grid-sort').value); if (s) list = [...list].sort(s.fn); }
            grid.innerHTML = '';
            const frag = document.createDocumentFragment();
            list.slice(0, 600).forEach(e => frag.appendChild(card({ ...e, round })));
            grid.appendChild(frag);
            if (!list.length) grid.innerHTML = '<div class="empty">Nothing here.</div>';
        };
        el('grid-filter').addEventListener('input', draw);
        if (sorts) el('grid-sort').addEventListener('change', draw);
        draw();
    }

    V.artists = function () {
        const entries = artistGroups(LIB.items).map(a => ({ key: a.key, name: a.name, sub: `${a.albums.size} album${a.albums.size !== 1 ? 's' : ''} · ${a.items.length} song${a.items.length !== 1 ? 's' : ''}`, items: a.items, count: a.items.length }));
        gridView('Artists', entries, {
            round: true,
            sorts: [
                { key: 'name', label: 'Name', fn: (a, b) => a.name.localeCompare(b.name) },
                { key: 'songs', label: 'Most songs', fn: (a, b) => b.count - a.count },
            ],
        });
    };

    V.albums = function () {
        const entries = albumGroups(LIB.items).map(a => ({ key: a.key, name: a.name, sub: [a.artist, a.year].filter(Boolean).join(' · '), items: a.items, added: a.added, year: a.year || 0, artist: a.artist }));
        gridView('Albums', entries, {
            sorts: [
                { key: 'added', label: 'Recently added', fn: (a, b) => b.added - a.added },
                { key: 'name', label: 'Title', fn: (a, b) => a.name.localeCompare(b.name) },
                { key: 'artist', label: 'Artist', fn: (a, b) => a.artist.localeCompare(b.artist) || a.year - b.year },
                { key: 'year', label: 'Year', fn: (a, b) => b.year - a.year },
            ],
        });
    };

    V.playlists = function () {
        const pls = [...Tracks.getPlaylists().values()].filter(p => p.user || p.apple);
        const view = el('view');
        view.innerHTML = `<div class="row"><h1 class="view-title grow">Playlists</h1>
            <div class="chips" id="pl-chips">
                <button class="chip active" data-f="all">All</button>
                <button class="chip" data-f="user">Yours</button>
                <button class="chip" data-f="apple">Apple Music</button>
            </div>
            <input class="input" id="pl-filter" placeholder="Filter playlists…" style="width:200px">
            <button class="btn btn-primary" id="pl-new">${icon('plus', 14)} New Playlist</button></div>
            <div class="grid" id="grid"></div>`;
        let f = 'all';
        const draw = () => {
            const term = el('pl-filter').value.toLowerCase().trim();
            const list = pls.filter(p => (f === 'all' || (f === 'user' ? p.user : p.apple)) && (!term || p.name.toLowerCase().includes(term)));
            const grid = el('grid');
            grid.innerHTML = '';
            list.forEach(p => {
                const c = card({ key: p.key, name: p.name, sub: p.apple ? `${p.items.length} of ${p.total} in library · Apple Music` : `${p.items.length} songs`, items: p.items });
                c.addEventListener('contextmenu', (e) => Tracks.showPlaylistContextMenu(p, e));
                grid.appendChild(c);
            });
            if (!list.length) grid.innerHTML = '<div class="empty">No playlist here.</div>';
        };
        el('pl-chips').addEventListener('click', (e) => {
            if (!e.target.dataset.f) return;
            f = e.target.dataset.f;
            el('pl-chips').querySelectorAll('.chip').forEach(c => c.classList.toggle('active', c.dataset.f === f));
            draw();
        });
        el('pl-filter').addEventListener('input', draw);
        el('pl-new').onclick = () => Tracks.createPlaylist();
        draw();
    };

    /** A whole artist: their studio albums (the MusicBrainz reference), each with a checkbox; the ticked ones are
     *  requested one by one (operator, Tue 01 Dec 2026: pick and choose). With none known, the plain artist request. */
    async function requestArtistAlbums(artist) {
        let albums = [];
        try {
            albums = (await api(`/api/v1/requests/artist-albums?artist=${encodeURIComponent(artist)}`, { timeout: 60000 })).albums || [];
        } catch (e) {
            showToast(`The albums of ${artist} could not be listed: ${e.message}`, 'error');
        }
        if (!albums.length) {
            const go = await showConfirmDialog(`No album of "${artist}" in the MusicBrainz reference. Request the artist anyway (a discography torrent is looked for first)?`, 'Whole artist', 'Request');
            if (!go) return;
            try {
                const r = await api('/api/v1/requests', { method: 'POST', body: { kind: 'artist', artist, source: 'vault-music-desktop' } });
                showToast(r.duplicate ? 'Already requested' : 'Request queued: see Requests', 'success');
            } catch (e) { showToast(`Request failed: ${e.message}`, 'error'); }
            return;
        }
        const rows = albums.map(a => ({ artist, album: a.name, year: a.year, gid: a.gid }));
        const picked = await Tracks.pickAlbums(rows, { title: `${artist}: albums`, text: `${rows.length} studio album(s) in the MusicBrainz reference. Each one ticked is searched and grabbed, one at a time.` });
        if (!picked || !picked.length) return;
        let n = 0;
        for (const a of picked) {
            try { await api('/api/v1/requests', { method: 'POST', body: { kind: 'album', artist, album: a.album, mbid: a.gid, source: 'vault-music-desktop' } }); n++; } catch (_) {}
        }
        showToast(`${n} album request(s) queued`, 'success');
    }

    // ── Recent Playlists (operator, Tue 01 Dec 2026): by the day they were created, newest first ──
    V.recent_playlists = function () {
        const pls = [...Tracks.getPlaylists().values()].filter(p => p.user);
        const created = new Map(LIB.shared.map(p => [`pl:${p.id}`, Number(p.createdAt) || Date.parse(p.createdAt) || 0]));
        const now = new Date();
        const day0 = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
        const DAY = 86400000;
        const bucketOf = (t) => {
            if (!t) return 'Undated';
            if (t >= day0) return 'Today';
            if (t >= day0 - DAY) return 'Yesterday';
            if (t >= day0 - 7 * DAY) return 'Last Week';
            if (t >= day0 - 31 * DAY) return 'Last Month';
            if (t >= day0 - 92 * DAY) return 'Last 3 Months';
            if (t >= day0 - 183 * DAY) return 'Last 6 Months';
            if (t >= day0 - 366 * DAY) return 'Last Year';
            return String(new Date(t).getFullYear());
        };
        const sorted = pls.map(p => ({ p, t: created.get(p.key) || 0 })).sort((a, b) => b.t - a.t);
        const groups = new Map();
        for (const x of sorted) {
            const b = bucketOf(x.t);
            if (!groups.has(b)) groups.set(b, []);
            groups.get(b).push(x);
        }
        const view = el('view');
        view.innerHTML = `<div class="row"><h1 class="view-title grow">Recent Playlists</h1>
            <button class="btn btn-primary" id="rp-new">${icon('plus', 14)} New Playlist</button></div>`;
        el('rp-new').onclick = () => Tracks.createPlaylist();
        if (!sorted.length) view.insertAdjacentHTML('beforeend', '<div class="empty">No playlist yet.</div>');
        for (const [label, list] of groups) {
            const sec = document.createElement('div');
            sec.className = 'recent-group';
            sec.innerHTML = `<h2 class="section-title">${escapeHtml(label)} <small>${list.length}</small></h2><div class="grid"></div>`;
            const grid = sec.querySelector('.grid');
            for (const { p, t } of list) {
                const c = card({ key: p.key, name: p.name, sub: `${p.items.length} songs${t ? ` · ${new Date(t).toLocaleDateString()}` : ''}`, items: p.items });
                c.addEventListener('contextmenu', (e) => Tracks.showPlaylistContextMenu(p, e));
                grid.appendChild(c);
            }
            view.appendChild(sec);
        }
    };

    // ── Search & Download ──
    V.search = function () {
        const view = el('view');
        view.innerHTML = `<h1 class="view-title">Search &amp; Download</h1>
            <div class="panel">
                <div class="section-title">Request <small>searched and grabbed automatically · compressed to AAC 128k when done</small></div>
                <div class="row">
                    <select class="input" id="rq-kind"><option value="album">Album</option><option value="track">Song</option><option value="artist">Whole artist</option></select>
                    <input class="input grow" id="rq-artist" placeholder="Artist">
                    <input class="input grow" id="rq-what" placeholder="Album title">
                    <button class="btn btn-primary" id="rq-go">Request</button>
                </div>
            </div>
            <div class="panel">
                <div class="section-title">Apple Music playlists <small id="am-snap"></small></div>
                <div class="row">
                    <select class="input grow" id="am-pl"><option value="">Loading playlists…</option></select>
                    <button class="btn" id="am-suggest">Find missing albums</button>
                    <button class="btn" id="am-rescan" title="Copy the Apple Music library to the snapshot and read it again">Refresh snapshot</button>
                </div>
                <div id="am-out"></div>
            </div>
            <div class="panel">
                <div class="section-title">Torrent search <small>Jackett, music indexers · pick a release yourself</small></div>
                <div class="row"><input class="input grow" id="ts-q" placeholder="Artist, album, song…"><button class="btn btn-primary" id="ts-go">Search</button></div>
                <div id="ts-out"></div>
            </div>
            <div class="panel"><div class="section-title">Library storage</div><div id="storage-out" class="muted">…</div></div>`;

        const kind = el('rq-kind'), what = el('rq-what');
        kind.addEventListener('change', () => {
            what.style.display = kind.value === 'artist' ? 'none' : '';
            what.placeholder = kind.value === 'track' ? 'Song title' : 'Album title';
        });
        el('rq-go').onclick = async () => {
            const artist = el('rq-artist').value.trim();
            const w = what.value.trim();
            if (!artist || (kind.value !== 'artist' && !w)) { showToast('Artist and title are needed', 'error'); return; }
            if (kind.value === 'artist') { requestArtistAlbums(artist); return; }
            const body = { kind: kind.value, artist, source: 'vault-music-desktop' };
            if (kind.value === 'album') body.album = w;
            if (kind.value === 'track') body.title = w;
            try {
                const r = await api('/api/v1/requests', { method: 'POST', body });
                showToast(r.duplicate ? 'Already requested' : 'Request queued: see Requests', 'success');
                what.value = '';
            } catch (e) { showToast(`Request failed: ${e.message}`, 'error'); }
        };

        // Apple Music
        const apple = LIB.apple;
        el('am-pl').innerHTML = apple.length
            ? apple.map(p => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.name)} (${p.trackCount})</option>`).join('')
            : '<option value="">No Apple Music playlists in the snapshot</option>';
        api('/api/v1/downloads/apple-music-local/playlists', { timeout: 60000 }).then(d => {
            const m = d.snapshot && d.snapshot.manifest;
            if (m) el('am-snap').textContent = `snapshot ${new Date(m.timestamp).toLocaleString()} · ${d.totalPlaylists} playlists`;
        }).catch(() => {});
        el('am-suggest').onclick = async () => {
            const p = apple.find(x => x.id === el('am-pl').value);
            if (!p) return;
            const out = el('am-out');
            out.innerHTML = '<div class="muted">Comparing with the library…</div>';
            try {
                const s = await api('/api/v1/downloads/apple-music-local/suggestions', { method: 'POST', body: { playlist: p, maxAlbums: 50 } });
                const albums = s.albums || [];
                if (!albums.length) { out.innerHTML = '<div class="muted">Everything in this playlist is in the library.</div>'; return; }
                out.innerHTML = `<div class="muted" style="margin:6px 0">${s.missingTracks} missing song(s) across ${s.totalAlbums} album(s)</div>
                    <table class="table"><thead><tr><th></th><th>Artist</th><th>Album</th><th class="num">Missing</th></tr></thead><tbody>
                    ${albums.map((a, i) => `<tr><td><input type="checkbox" data-i="${i}" checked></td><td>${escapeHtml(a.artist)}</td><td>${escapeHtml(a.album)}</td><td class="num">${a.missingCount}/${a.totalTracks}</td></tr>`).join('')}
                    </tbody></table><div class="row" style="justify-content:flex-end;margin-top:8px"><button class="btn btn-primary" id="am-request">Request selected albums</button></div>`;
                el('am-request').onclick = async () => {
                    const picked = [...out.querySelectorAll('input[type=checkbox]:checked')].map(c => albums[+c.dataset.i]);
                    let n = 0;
                    for (const a of picked) {
                        try { await api('/api/v1/requests', { method: 'POST', body: { kind: 'album', artist: a.artist, album: a.album, trackCount: a.totalTracks, source: 'vault-music-desktop' } }); n++; } catch (_) {}
                    }
                    showToast(`${n} album request(s) queued`, 'success');
                };
            } catch (e) { out.innerHTML = `<div class="muted">Failed: ${escapeHtml(e.message)}</div>`; }
        };
        el('am-rescan').onclick = async () => {
            el('am-rescan').disabled = true;
            try {
                const r = await api('/api/v1/downloads/apple-music-local/backup-and-scan', { method: 'POST', timeout: 600000 });
                showToast(`Snapshot refreshed: ${r.totalPlaylists} playlists`, 'success');
                await App.reloadApple();
                V.search();
            } catch (e) { showToast(`Snapshot failed: ${e.message}`, 'error'); }
            el('am-rescan').disabled = false;
        };

        // Torrent search
        const runSearch = async () => {
            const q = el('ts-q').value.trim();
            if (!q) return;
            const out = el('ts-out');
            out.innerHTML = '<div class="muted">Searching…</div>';
            try {
                const r = await api(`/api/v1/downloads/search?q=${encodeURIComponent(q)}&filterMusic=true`, { timeout: 60000 });
                const results = (r.results || r || []).slice(0, 60);
                if (!results.length) { out.innerHTML = '<div class="muted">No result.</div>'; return; }
                out.innerHTML = `<table class="table"><thead><tr><th>Release</th><th>Indexer</th><th class="num">Size</th><th class="num">Seeders</th><th></th></tr></thead><tbody>
                    ${results.map((x, i) => `<tr><td class="clip" title="${escapeHtml(x.title)}">${escapeHtml(x.title)}</td><td class="muted">${escapeHtml(x.tracker || x.indexer || '')}</td>
                    <td class="num">${escapeHtml(x.formattedSize || formatBytes(x.size))}</td><td class="num">${x.seeders ?? ''}</td>
                    <td><button class="btn btn-sm" data-i="${i}">Download</button></td></tr>`).join('')}</tbody></table>`;
                out.querySelectorAll('button[data-i]').forEach(b => b.addEventListener('click', async () => {
                    const x = results[+b.dataset.i];
                    b.disabled = true;
                    try {
                        const res = await api('/api/v1/downloads/add', { method: 'POST', body: { magnetUrl: x.magnetUrl || x.magnet, torrentUrl: x.downloadUrl || x.link, category: 'music' } });
                        showToast(res.success === false ? `qBittorrent: ${res.error}` : 'Sent to qBittorrent', res.success === false ? 'error' : 'success');
                    } catch (e) { showToast(e.message, 'error'); b.disabled = false; }
                }));
            } catch (e) { out.innerHTML = `<div class="muted">Search failed: ${escapeHtml(e.message)}</div>`; }
        };
        el('ts-go').onclick = runSearch;
        el('ts-q').addEventListener('keydown', (e) => { if (e.key === 'Enter') runSearch(); });

        api('/api/v1/downloads/storage-status').then(s => {
            el('storage-out').innerHTML = `<div class="row"><div class="bar grow"><div style="width:${s.percentUsed}%"></div></div>
                <span class="mono">${s.usedGb} / ${s.maxGb} GB (${s.remainingGb} GB left) · ${escapeHtml(s.targetDir)}</span></div>`;
        }).catch(e => { el('storage-out').textContent = e.message; });
    };

    // ── Requests ──
    // Newest first, 50 at a time as the page scrolls (docs/PLAN-20261205-CATALOG-MATCHING.md, phase 3); a not-found
    // or failed request has Retry: kind and request edited, same request id, the earlier attempt kept in its history.
    const RQ_PAGE = 50;
    const RQ_RETRY = new Set(['not-found', 'failed', 'cancelled']);
    let rqMore = null;
    V.requests = function () {
        const view = el('view');
        view.innerHTML = `<div class="row"><h1 class="view-title grow">Requests</h1>
            <span class="muted">From this app, the web UI and other apps (vault-raggae's catalog): POST /api/v1/requests</span></div>
            <div class="panel"><div id="rq-list" class="muted">Loading…</div><div id="rq-foot" class="muted"></div></div>`;
        let shown = RQ_PAGE;
        let total = 0;
        let list = [];
        let loading = false;
        const what = (r) => `${escapeHtml(r.artist)}${r.album ? ` — ${escapeHtml(r.album)}` : ''}${r.title ? ` — “${escapeHtml(r.title)}”` : ''}`;
        const render = () => {
            if (!list.length) { el('rq-list').innerHTML = 'No request yet. Ask for an album, song or artist in Search &amp; Download.'; el('rq-foot').textContent = ''; return; }
            el('rq-list').classList.remove('muted');
            el('rq-list').innerHTML = `<table class="table rq-table"><colgroup><col style="width:96px"><col style="width:56px"><col><col style="width:24%"><col style="width:18%"><col style="width:84px"><col style="width:96px"><col style="width:72px"></colgroup>
                <thead><tr><th>Status</th><th>Kind</th><th>Request</th><th>Release</th><th>Note</th><th>From</th><th>When</th><th></th></tr></thead><tbody>
                ${list.map(r => `<tr>
                    <td><span class="status status--${escapeHtml(r.status)}">${escapeHtml(r.status)}</span></td>
                    <td class="muted">${escapeHtml(r.kind)}</td>
                    <td class="wrap">${what(r)}${(r.history || []).length ? ` <small class="muted" title="${escapeHtml(r.history.map(h => `${h.kind}: ${[h.artist, h.album, h.title].filter(Boolean).join(' — ')} (${h.status})`).join('\n'))}">· retried ${r.history.length}×</small>` : ''}</td>
                    <td class="wrap muted">${r.release ? `${escapeHtml(r.release.title)} · ${r.release.seeders} seeders` : ''}</td>
                    <td class="wrap muted">${escapeHtml(r.note || '')}</td>
                    <td class="wrap muted">${escapeHtml(r.source || '')}</td>
                    <td class="mono muted" title="${escapeHtml(new Date(r.createdAt).toLocaleString())}">${escapeHtml(new Date(r.createdAt).toLocaleDateString())}<br>${escapeHtml(new Date(r.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }))}</td>
                    <td>${r.status === 'queued' ? `<button class="btn btn-sm btn-danger" data-cancel="${escapeHtml(r.id)}">Cancel</button>` : RQ_RETRY.has(r.status) ? `<button class="btn btn-sm" data-retry="${escapeHtml(r.id)}">Retry</button>` : ''}</td>
                </tr>`).join('')}</tbody></table>`;
            el('rq-foot').textContent = list.length < total ? `${list.length} of ${total} · scroll for more` : `${total} request${total === 1 ? '' : 's'}`;
            el('rq-list').querySelectorAll('[data-cancel]').forEach(b => b.addEventListener('click', async () => {
                await api(`/api/v1/requests/${b.dataset.cancel}`, { method: 'DELETE' });
                draw();
            }));
            el('rq-list').querySelectorAll('[data-retry]').forEach(b => b.addEventListener('click', () => retry(list.find(r => r.id === b.dataset.retry))));
        };
        // the poll refreshes every row loaded so far (new requests come in at the top)
        const draw = async () => {
            if (loading || !el('rq-list')) return;
            loading = true;
            try {
                const data = await api(`/api/v1/requests?limit=${shown}&offset=0`);
                list = data.requests || [];
                total = data.total != null ? data.total : list.length;
                render();
            } catch (e) { el('rq-list').textContent = `Requests unavailable: ${e.message}`; }
            loading = false;
        };
        rqMore = () => { if (!loading && list.length < total) { shown += RQ_PAGE; draw(); } };
        const retry = (r) => {
            if (!r) return;
            const dlg = document.createElement('dialog');
            dlg.className = 'rq-dialog';
            dlg.innerHTML = `<form method="dialog"><h3>Retry request</h3>
                <p class="muted">${escapeHtml(r.status)}${r.note ? `: ${escapeHtml(r.note)}` : ''}</p>
                <label>Kind <select name="kind">${['album', 'track', 'artist'].map(k => `<option ${k === r.kind ? 'selected' : ''}>${k}</option>`).join('')}</select></label>
                <label>Artist <input name="artist" value="${escapeHtml(r.artist || '')}" required></label>
                <label data-for="album">Album <input name="album" value="${escapeHtml(r.album || '')}"></label>
                <label data-for="track">Song <input name="title" value="${escapeHtml(r.title || '')}"></label>
                <div class="muted" id="rq-err"></div>
                <div class="row"><span class="grow"></span><button class="btn" value="cancel" formnovalidate>Cancel</button><button class="btn btn-primary" value="retry">Retry</button></div></form>`;
            document.body.appendChild(dlg);
            const f = dlg.querySelector('form');
            const sync = () => {
                const k = f.kind.value;
                dlg.querySelector('[data-for="album"]').hidden = k === 'artist';
                dlg.querySelector('[data-for="track"]').hidden = k !== 'track';
            };
            f.kind.addEventListener('change', sync);
            sync();
            f.addEventListener('submit', async (e) => {
                if (e.submitter && e.submitter.value === 'cancel') return;
                e.preventDefault();
                const k = f.kind.value;
                const body = { kind: k, artist: f.artist.value.trim(), album: k === 'artist' ? '' : f.album.value.trim(), title: k === 'track' ? f.title.value.trim() : '' };
                try {
                    await api(`/api/v1/requests/${r.id}/retry`, { method: 'POST', body });
                    dlg.close();
                    showToast('Searching again', 'success');
                    draw();
                } catch (err) { el('rq-err').textContent = err.message; el('rq-err').className = 'cm-bad'; }
            });
            dlg.addEventListener('close', () => dlg.remove());
            dlg.showModal();
        };
        poll(draw, 5000);
    };
    document.addEventListener('DOMContentLoaded', () => {
        const main = el('audio-main');
        main.addEventListener('scroll', () => {
            if (el('rq-list') && rqMore && main.scrollTop + main.clientHeight >= main.scrollHeight - 300) rqMore();
        });
    });

    // ── Downloads ──
    // "Clean up torrents" (docs/PLAN-20261205-CATALOG-MATCHING.md, phase 2; src/services/torrent-cleanup.js): a dry run
    // lists what each part would do, Apply does it. Finished imports are listed in Catalog Matching.
    const CU_PARTS = {
        finished: ['Finished torrents', 'imported if they were not, then removed from qBittorrent; files kept'],
        incomplete: ['.incomplete', 'by its torrent: downloading or finished ones are left; with no torrent, whole entries are imported then deleted, partial and imported ones deleted'],
        stuck: ['Stuck downloads', 'stalled 1 h or under 100 % after 2 h: removed with their partial files, searched again'],
        folders: ['Other folders', '.downloads as .incomplete; .staging leftovers published into the library; .torrent copies of torrents qBittorrent no longer holds deleted'],
    };
    V.downloads = function () {
        const view = el('view');
        view.innerHTML = `<h1 class="view-title">Downloads</h1>
            <div class="panel"><div class="row"><div class="section-title grow">Clean up torrents <small>category music only · nothing is done without being listed first</small></div>
                    <button class="btn btn-primary" id="cu-preview">Preview clean-up</button>
                    <button class="btn btn-danger" id="cu-apply" disabled title="Run the preview first">Apply</button></div>
                <div class="row muted">Parts: ${Object.entries(CU_PARTS).map(([k, [head]]) => `<label><input type="checkbox" data-part="${k}" ${k === 'stuck' ? '' : 'checked'}> ${escapeHtml(head)}</label>`).join(' ')}</div>
                <div id="cu-log" class="cu-log" hidden></div>
                <div id="cu-out" class="muted">Preview lists what each ticked part would do; Apply does it and lists what was done.</div></div>
            <details class="panel" id="dl-panel"><summary class="section-title">qBittorrent (8082) <small id="dl-count">category music</small></summary><div id="dl-queue" class="muted">Loading…</div></details>`;
        const draw = async () => {
            try {
                const q = await api('/api/v1/downloads/queue?category=music');
                const items = q.items || [];
                el('dl-count').textContent = `${items.length} torrent${items.length === 1 ? '' : 's'} · category music`;
                el('dl-queue').innerHTML = items.length ? `<table class="table"><thead><tr><th>Name</th><th>State</th><th>Progress</th><th class="num">Size</th><th class="num">Speed</th></tr></thead><tbody>
                    ${items.map(t => { const name = String(t.name || '').replace(/&amp;/g, '&'); return `<tr><td class="clip" title="${escapeHtml(name)}">${escapeHtml(name)}</td><td class="muted">${escapeHtml(t.state)}</td>
                    <td><div class="row"><div class="bar grow"><div style="width:${t.progressPct || 0}%"></div></div><span class="mono">${escapeHtml(t.progress || '')}</span></div></td>
                    <td class="num">${escapeHtml(t.formattedSize || '')}</td><td class="num">${escapeHtml(t.downloadSpeed || '')}</td></tr>`; }).join('')}</tbody></table>` : 'Nothing downloading.';
            } catch (e) { el('dl-queue').textContent = `Queue unavailable: ${e.message}`; }
        };
        poll(draw, 4000);

        const show = (r) => {
            el('cu-out').classList.remove('muted');
            el('cu-out').innerHTML = Object.entries(CU_PARTS).map(([k, [head, sub]]) => {
                const items = r[k] || [];
                const failed = items.filter(i => i.error).length;
                return `<details class="cu-part" ${items.length && items.length <= 30 ? 'open' : ''}><summary><strong>${escapeHtml(head)}</strong> · ${items.length}${failed ? ` · <span class="cm-bad">${failed} failed</span>` : ''} <small class="muted">${escapeHtml(sub)}</small></summary>
                    ${items.length ? `<table class="table"><tbody>${items.map(i => `<tr class="${i.error ? 'cm-bad' : ''}">
                        <td class="clip" title="${escapeHtml(i.path || i.name || '')}">${escapeHtml(i.name || i.path || i.hash)}</td>
                        <td class="muted">${escapeHtml(i.state || '')}${i.reason ? ` · ${escapeHtml(i.reason)}` : ''}${i.torrent ? ` · ${escapeHtml(i.torrent)}` : ''}</td>
                        <td>${escapeHtml(i.error || i.result || i.action || '')}</td></tr>`).join('')}</tbody></table>` : '<div class="muted">Nothing.</div>'}</details>`;
            }).join('') + `<div class="muted">${r.dryRun ? 'Preview: nothing was changed.' : `Applied ${new Date().toLocaleString()}.`}</div>`;
        };
        // Apply does exactly the parts the preview showed: changing a tick asks for a new preview
        let previewed = null;
        view.querySelectorAll('[data-part]').forEach(c => c.addEventListener('change', () => { previewed = null; el('cu-apply').disabled = true; }));
        // the server's lines as they come (GET .../cleanup/progress): a long Apply is not silent until it ends
        let logNext = 0;
        const follow = (untilDone = false) => {
            const box = el('cu-log');
            box.hidden = false;
            box.innerHTML = '';
            let busy = false;
            const tick = async () => {
                if (busy || !el('cu-log')) return;
                busy = true;
                try {
                    const p = await api(`/api/v1/downloads/cleanup/progress?since=${logNext}`);
                    logNext = p.next;
                    const atEnd = box.scrollTop + box.clientHeight >= box.scrollHeight - 20;
                    box.insertAdjacentHTML('beforeend', p.lines.map(l => `<div class="${/ERROR|^Stopped/.test(l.text) ? 'cu-err' : ''}"><span class="cu-at">${escapeHtml(new Date(l.at).toLocaleTimeString())}</span>${escapeHtml(l.text)}</div>`).join(''));
                    if (atEnd) box.scrollTop = box.scrollHeight;
                    if (untilDone && !p.running) clearInterval(timer);
                } catch (_) { /* the next tick tries again */ }
                busy = false;
            };
            const timer = setInterval(() => { if (!el('cu-log')) clearInterval(timer); else tick(); }, 1000);
            return async () => { clearInterval(timer); busy = false; await tick(); };
        };
        // a clean-up already running (started before this view opened): follow it from its first line
        api('/api/v1/downloads/cleanup/progress?since=0').then(p => {
            logNext = p.running ? p.next - p.lines.length : p.next;
            if (p.running) follow(true);
        }).catch(() => {});
        const run = async (dryRun) => {
            const parts = dryRun ? [...view.querySelectorAll('[data-part]:checked')].map(c => c.dataset.part) : previewed;
            if (!parts || !parts.length) { showToast('Tick at least one part', 'error'); return; }
            el('cu-preview').disabled = el('cu-apply').disabled = true;
            el('cu-out').innerHTML = `<div class="muted">${dryRun ? 'Looking at qBittorrent and .incomplete…' : 'Cleaning up…'}</div>`;
            const stop = follow();
            try {
                const r = await api('/api/v1/downloads/cleanup', { method: 'POST', body: { dryRun, parts }, timeout: 3600000 }).finally(stop);
                previewed = dryRun ? parts : null;
                show(r);
                el('cu-apply').disabled = !dryRun || !(r.counts && (r.counts.finished || r.counts.incomplete || r.counts.stuck || r.counts.folders));
                if (!dryRun) draw();
            } catch (e) { el('cu-out').innerHTML = `<div class="cm-bad">Clean-up failed: ${escapeHtml(e.message)}</div>`; }
            el('cu-preview').disabled = false;
        };
        el('cu-preview').onclick = () => run(true);
        el('cu-apply').onclick = () => {
            const what = { finished: 'finished torrents leave qBittorrent (files kept)', incomplete: '.incomplete: entries no torrent will finish are imported or deleted', stuck: 'stuck torrents are deleted with their partial files and searched again', folders: '.downloads, .staging and the .torrent copies are cleaned the same way' };
            if (!confirm(`Apply the clean-up?\n\n${(previewed || []).map(p => `• ${what[p]}`).join('\n')}`)) return;
            run(false);
        };
    };

    // ── Catalog Matching (docs/PLAN-20261205-CATALOG-MATCHING.md, phase 1) ──
    // Each button starts a job on the server (src/services/catalog-jobs.js) over every library song; a song's sidecar
    // keeps what each step did, so a second press skips what is done. The log below follows the job live.
    const CM_STEPS = {
        entry: { head: 'Catalog entry', cell: (e) => !e ? '' : e.error ? (e.error === 'not found' ? `not found${e.api ? ' (API asked)' : ''}` : e.error)
            : e.source === 'linked' ? 'already linked' : e.source === 'api' ? 'found · API call' : 'found · local' },
        cover: { head: 'Cover art', cell: (c) => !c ? '' : c.ok ? `ok · ${({ local: 'folder picture', embedded: 'in the file', gateway: 'downloaded', caa: 'Cover Art Archive' })[c.source] || c.source}` : `failed: ${c.error || 'no cover'}` },
        lyrics: { head: 'Lyrics', cell: (l) => !l ? '' : l.status === 'error' ? `failed: ${l.error || ''}` : l.status === 'unknown' ? 'not indexed yet' : l.status === 'missing' ? `none found${l.source === 'kept' ? ' · checked recently' : ''}`
            : `${l.status} · ${({ local: 'local', api: 'API request', kept: 'checked recently', none: 'none found', title: 'from the title', clap: 'from the sound' })[l.source] || l.source}` },
        compress: { head: 'Compression', cell: (c) => !c ? '' : c.error ? `failed: ${c.error}` : c.action === 'compressed' ? `AAC 128k · ${formatBytes(c.before)} → ${formatBytes(c.after)}` : `left alone: ${c.reason || ''}` },
        embed: { head: 'CLaMP 3', cell: (e) => !e ? '' : e.error ? `failed: ${e.error}` : e.queued ? 'queued' : 'embedded' },
    };
    const CM_FAILED = { entry: (e) => e && e.error, cover: (c) => c && !c.ok, lyrics: (l) => l && l.status === 'error', compress: (c) => c && c.error, embed: (e) => e && e.error };

    V.musicbrainz = function (params = {}) {
        const view = el('view');
        view.innerHTML = `<h1 class="view-title">Catalog Matching</h1>
            <div class="panel"><div class="section-title">Reference <small>vault-raggae's MusicBrainz mirror, then musicbrainz.org</small></div><dl class="kv" id="mb-status"></dl></div>
            <div class="panel"><div class="section-title">Catalog Matching <small>every song under the library; songs already done are skipped</small></div>
                <div class="row">
                    <button class="btn btn-primary" data-job="tag-new" title="Songs never matched: catalog entry, cover art and lyrics">Tag New Songs</button>
                    <button class="btn" data-job="retag" title="Every song matched again, album.json links ignored">Re-Tag Whole Library</button>
                    <button class="btn" data-job="lyrics" title="Songs with no lyrics yet, or missing ones not looked at for 30 days (instrumentals and synced ones stay; a title such as (Instrumental) or Type Beat is never looked up)">Match Lyrics</button>
                    <button class="btn" data-job="covers" title="Album folders without a cover">Download Cover Art</button>
                </div></div>
            <div class="panel"><div class="section-title">File Processing <small>AAC 128k · lossy ≤ 160k and files that would not shrink are left alone</small></div>
                <div class="row">
                    <button class="btn" data-job="compress" title="Songs never compressed">Compress Songs</button>
                    <button class="btn" data-job="embed" title="Songs without a CLaMP 3 vector (vault-raggae)">Embed Songs</button>
                </div></div>
            <div class="panel"><div class="row"><div class="section-title grow" id="cm-title">Job log</div>
                    <label class="muted" title="Failures, songs not found, no cover, no lyrics"><input type="checkbox" id="cm-errors"> problems only</label>
                    <button class="btn btn-sm" id="cm-cancel" disabled>Cancel</button></div>
                <div class="chips" id="cm-totals"></div>
                <div class="muted mono" id="cm-active"></div>
                <div id="cm-log" class="cm-log"><div class="muted">No job yet.</div></div></div>
            <details class="panel" id="cm-finished-panel"><summary class="section-title">Finished downloads <small>imported from qBittorrent: compressed, tagged, embedded</small></summary><div id="cm-finished" class="muted">…</div></details>`;
        api('/api/v1/downloads/finished').then(f => {
            const rec = f.recent || [];
            el('cm-finished').innerHTML = rec.length ? `<table class="table"><tbody>${rec.map(r => `<tr><td class="clip">${escapeHtml(r.name || r.hash)}</td>
                <td class="muted">${r.skipped ? escapeHtml(r.skipped) : r.imported ? `${r.imported.scanned} file(s) · ${r.imported.compressed} compressed${r.imported.errors ? ` · ${r.imported.errors} error(s)` : ''}${r.loose ? ' · from .incomplete' : ''}` : ''}</td>
                <td class="mono muted">${r.finishedAt ? escapeHtml(new Date(r.finishedAt).toLocaleString()) : ''}</td></tr>`).join('')}</tbody></table>` : 'None since the service started.';
        }).catch(e => { el('cm-finished').textContent = e.message; });
        const status = async () => {
            try {
                const s = await api('/api/v1/metadata/status');
                el('mb-status').innerHTML = [
                    ['Mirror', s.localDbAvailable ? `online · ${s.localDbPath}` : 'offline'],
                    ['Fallback', s.remoteHost],
                ].map(([k, v]) => `<dt>${escapeHtml(k)}</dt><dd>${escapeHtml(v)}</dd>`).join('');
            } catch (e) { el('mb-status').innerHTML = `<dt>Error</dt><dd>${escapeHtml(e.message)}</dd>`; }
        };
        status();

        let job = null;
        let rows = [];
        const totals = (t, j = job) => {
            if (!t) { el('cm-totals').innerHTML = ''; return; }
            const left = Math.max(0, t.todo - t.done - t.failed);
            const chip = (n, k, cls = '', title = '') => `<span class="chip ${n ? cls : ''}" title="${escapeHtml(title)}"><b>${escapeHtml(String(n))}</b> ${escapeHtml(k)}</span>`;
            el('cm-totals').innerHTML = [
                chip(`${t.done + t.failed} / ${t.todo}`, j && !j.finishedAt ? `${left} left` : j && j.cancelled ? 'cancelled' : 'finished'),
                chip(t.done, 'done'), chip(t.skipped, 'skipped (already done)'), chip(t.failed, 'failed', 'cm-bad'),
                chip(t.notFound || 0, 'not found', 'cm-warn', 'Songs with no MusicBrainz match'),
                chip(t.noCover || 0, 'no cover', 'cm-warn'), chip(t.noLyrics || 0, 'no lyrics', 'cm-warn', 'Missing, untagged or not indexed yet'),
                chip(t.apiCalls, 'API calls', '', `musicbrainz.org requests: ${t.musicbrainz || 0} · LRCLIB lookups: ${t.lrclib || 0} · covers downloaded: ${t.covers || 0}`),
            ].join('') + `<span class="muted cm-api">MusicBrainz ${t.musicbrainz || 0} · LRCLIB ${t.lrclib || 0} · covers ${t.covers || 0}</span>`;
        };
        const busy = (on) => {
            view.querySelectorAll('[data-job]').forEach(b => { b.disabled = on; });
            el('cm-cancel').disabled = !on;
        };
        const isProblem = (r, steps) => !!r.error || (r.issues || []).length > 0 || steps.some(k => CM_FAILED[k](r.steps[k]));
        const rowHtml = (r, steps) => {
            const bad = !!r.error || steps.some(k => CM_FAILED[k](r.steps[k]));
            const warn = !bad && (r.issues || []).length > 0;
            return `<tr class="${bad ? 'cm-bad' : warn ? 'cm-warn' : ''}" title="${escapeHtml((r.issues || []).join(', '))}"><td class="clip" title="${escapeHtml(r.path)}">${escapeHtml(r.name)}</td>
                ${steps.map(k => `<td class="clip" title="${escapeHtml(CM_STEPS[k].cell(r.steps[k]))}">${escapeHtml(CM_STEPS[k].cell(r.steps[k]))}</td>`).join('')}</tr>`;
        };
        const drawLog = () => {
            if (!job) return;
            const steps = job.steps || [];
            el('cm-title').textContent = `${job.label} · started ${new Date(job.startedAt).toLocaleTimeString()}`;
            const shown = el('cm-errors').checked ? rows.filter(r => isProblem(r, steps)) : rows;
            el('cm-log').innerHTML = shown.length ? `<table class="table"><thead><tr><th>Song</th>${steps.map(k => `<th>${CM_STEPS[k].head}</th>`).join('')}</tr></thead>
                <tbody id="cm-body">${shown.slice(-3000).map(r => rowHtml(r, steps)).join('')}</tbody></table>` : `<div class="muted">${rows.length ? 'No problems.' : 'Waiting for the first song…'}</div>`;
        };
        el('cm-errors').onchange = drawLog;
        const connect = () => {
            if (stream) stream.close();
            stream = new EventSource(`${window.SERVER}/api/v1/catalog/jobs/events`);
            stream.addEventListener('job', (e) => { job = JSON.parse(e.data); if (job) { totals(job.totals); busy(!job.finishedAt); el('cm-active').textContent = (job.active || []).length ? `Working on: ${job.active.join(' · ')}` : ''; } });
            stream.addEventListener('rows', (e) => { rows = JSON.parse(e.data) || []; drawLog(); });
            stream.addEventListener('row', (e) => {
                const r = JSON.parse(e.data);
                rows.push(r);
                const body = document.getElementById('cm-body');
                if (!body) drawLog();
                else if (!el('cm-errors').checked || isProblem(r, job.steps || [])) body.insertAdjacentHTML('beforeend', rowHtml(r, job.steps || []));
            });
            stream.addEventListener('active', (e) => { const a = JSON.parse(e.data) || []; el('cm-active').textContent = a.length ? `Working on: ${a.join(' · ')}` : ''; });
            stream.addEventListener('totals', (e) => { if (job) { job.totals = JSON.parse(e.data); totals(job.totals); } });
            stream.addEventListener('end', (e) => { job = JSON.parse(e.data); totals(job.totals); busy(false); el('cm-active').textContent = ''; showToast(`${job.label}: ${job.totals.done} done, ${job.totals.failed} failed`, job.totals.failed ? 'error' : 'success'); });
        };
        const start = async (type, body = {}) => {
            if (type === 'retag' && !await showConfirmDialog('Match every song in the library again, ignoring the links album.json already has? This asks the MusicBrainz reference for every song and can take a long time.', 'Re-Tag Whole Library', 'Re-tag')) return;
            if (type === 'compress' && !await showConfirmDialog('Replace the songs that would shrink with AAC 128k copies? The originals are deleted. This cannot be undone.', 'Compress Songs', 'Compress', true)) return;
            try {
                const r = await api('/api/v1/catalog/jobs', { method: 'POST', body: { type, ...body } });
                job = r.job; rows = [];
                totals(job.totals); busy(true); drawLog();
                connect();
            } catch (e) { showToast(e.message, 'error'); }
        };
        view.querySelectorAll('[data-job]').forEach(b => { b.onclick = () => start(b.dataset.job); });
        el('cm-cancel').onclick = async () => { try { await api('/api/v1/catalog/jobs/cancel', { method: 'POST' }); showToast('Stopping after the current album'); } catch (e) { showToast(e.message, 'error'); } };
        connect();
        // the song menu's "Match with MusicBrainz": that song, matched again
        if (params.trackId || (params.trackIds && params.trackIds.length)) {
            start('tag', { trackIds: params.trackIds || [params.trackId] });   // an album's or artist's menu: all its songs
        }
    };

    // ── For You / Discover / New Releases as Listen Now rows (operator, Wed 09 Dec 2026) ──
    // vault-raggae builds 8 sections a page (app/music/sections.py); a visit shows 5 of them as rows of 8 cards
    // (GET /api/v1/taste/pages/:page/view), drawn again with Shuffle. A section's title opens it whole: songs as a track
    // list (songs not in the library greyed out, with Request), releases as a grid. Request lives in the right-click
    // menu and in those lists, not on the cards.
    const TASTE = {
        for_you: { name: 'For You', blurb: 'near what you play, little of what you skip' },
        discover: { name: 'Discover', blurb: 'songs you barely know, close to your taste' },
        new_releases: { name: 'New Releases', blurb: 'the last 90 days, by your artists and genres' },
    };
    const TASTE_KEEP_MS = 10 * 60 * 1000;        // one draw kept 10 min, so Back shows the same rows
    const tasteViews = new Map();
    const tasteBuilds = new Map();

    async function tasteGet(cache, page, part, fresh) {
        const hit = cache.get(page);
        if (hit && !fresh && Date.now() - hit.at < TASTE_KEEP_MS) return hit.data;
        const data = await api(`/api/v1/taste/pages/${page}/${part}`, { timeout: 60000 });
        cache.set(page, { at: Date.now(), data });
        return data;
    }

    /** The library song a section item is, or null (a catalog song, or one no longer here). */
    const libSong = (it) => (it && it.vw_id && LIB.byVw.get(it.vw_id)) || null;

    async function tastePageView(page, fresh = false) {
        const T = TASTE[page];
        const view = el('view');
        view.innerHTML = `<h1 class="view-title" data-taste-page="${page}">${escapeHtml(T.name)}</h1><div class="empty">Loading…</div>`;
        let data;
        let error = null;
        try { data = await tasteGet(tasteViews, page, 'view', fresh); } catch (e) { error = e; }
        if (!view.querySelector(`[data-taste-page="${page}"]`)) return;          // navigated away meanwhile
        const secs = (data && data.sections) || [];
        view.innerHTML = `<div class="row" data-taste-page="${page}"><h1 class="view-title grow">${escapeHtml(T.name)}</h1>
            <span class="muted">${escapeHtml(T.blurb)}</span>
            ${secs.length ? `<button class="btn btn-sm" id="taste-shuffle" title="Draw other sections and songs">${icon('shuffle', 12)} Shuffle</button>` : ''}</div>`;
        if (el('taste-shuffle')) el('taste-shuffle').onclick = () => tastePageView(page, true);
        if (!secs.length) {
            const why = error ? `The taste pages did not answer: ${escapeHtml(error.message)}`
                : (data && data.remote ? 'The taste pages are built on the PC that holds the library.' : 'Nothing built for this page yet.');
            view.insertAdjacentHTML('beforeend', `<div class="empty">${why}<br><small class="muted">vault-raggae's Taste Pages Build makes them from the listening history.</small></div>`);
            return;
        }
        // albums as squares, songs that are not singles in the Single songs carousel (operator, Tue 15 Dec 2026)
        const albums = new Map(albumGroups(LIB.items).map(a => [a.key, a]));
        const rows = [];
        const pool = [];
        for (const s of secs) {
            if (s.items.some(it => it.kind === 'release')) { rows.push({ s, cards: s.items.map(it => V.releaseCard(it, { context: page })) }); continue; }
            const cards = [];
            const fill = [];
            const singles = [];
            const seen = new Set();
            const square = (it, single) => {
                const song = libSong(it);
                const key = song ? `album:${albumKeyOf(song)}` : `rel:${normKey(it.artist)}|${normKey(it.album)}`;
                if (seen.has(key) || !(it.album || single)) return null;
                seen.add(key);
                const a = song && albums.get(key);
                return a ? card({ key: a.key, name: a.name, sub: a.artist, items: a.items })
                    : V.releaseCard({ title: it.album || it.title, artist: it.artist, type: single ? 'Single' : '',
                        cover: it.release_mbid ? `https://coverartarchive.org/release/${it.release_mbid}/front-250` : null }, { context: page });
            };
            for (const it of s.items) {
                if (isSingle(it)) { singles.push(it); const c = square(it, true); if (c) cards.push(c); continue; }
                pool.push(it);                        // a song that is not a single: the carousel
                fill.push(it);
            }
            // a section of album songs (vault-raggae builds songs, not singles, today): the row shows the albums they
            // are on, the songs themselves stay in the carousel; a row of one or two squares reads as a gap
            for (const it of fill) { if (cards.length >= 8) break; const c = square(it, false); if (c) cards.push(c); }
            if (cards.length >= 3) rows.push({ s, cards });
            else pool.push(...singles);
        }
        const songs = [];
        const had = new Set();
        for (const it of pool) {
            const k = it.vw_id || it.recording_mbid || `${normKey(it.artist)}|${normKey(it.title)}`;
            if (had.has(k)) continue;
            had.add(k);
            songs.push(it);
        }
        // the carousel is the 2nd or 3rd row, drawn once per visit (kept with the draw, so Back shows the same page)
        if (data._singlesAt == null) data._singlesAt = Math.random() < 0.5 ? 1 : 2;
        rows.forEach((r, i) => {
            if (i === data._singlesAt && songs.length) view.appendChild(singlesCarousel(songs, page));
            const h = document.createElement('h2');
            h.className = 'section-title section-title--link';
            h.title = `Open "${r.s.title}" whole (${r.s.total || r.s.items.length})`;
            h.innerHTML = `${escapeHtml(r.s.title)} <span class="section-title__more">${icon('chevron-right', 14)}</span>`;
            h.addEventListener('click', () => openSection(page, r.s));
            view.appendChild(h);
            const g = document.createElement('div');
            g.className = 'grid grid--row';
            r.cards.forEach(c => g.appendChild(c));
            view.appendChild(g);
            edgeRow(g);
        });
        if (songs.length && rows.length <= data._singlesAt) view.appendChild(singlesCarousel(songs, page));
    }

    /** A single: its release is named after it ("Let It Go" on "Let It Go - Single"), how singles are titled. */
    function isSingle(it) {
        const strip = (v) => String(v || '').replace(/\s*[-–:([]\s*(single|(feat|ft|with)\.?\s[^)\]]*)\s*[)\]]?\s*$/i, '');
        const a = normKey(strip(it.album));
        return !!a && a === normKey(strip(it.title));
    }

    // ── row edges instead of horizontal scrollbars (operator, Tue 15 Dec 2026) ──
    // Each end of a row fades into the background, tinted with the dominant colour of the album under it; a click on
    // an end moves the row and never opens the album. SETTINGS.rowEdges: 'arrows' (default: chevrons on hover) or
    // 'glow' (the end brightens on hover, no icon).
    const tints = new Map();
    /** The dominant colour of a loaded picture as "r, g, b" (saturated pixels weigh more), or null (unreadable). */
    function dominant(img) {
        if (!img || !img.complete || !img.naturalWidth) return null;
        if (tints.has(img.src)) return tints.get(img.src);
        let out = null;
        try {
            const cv = document.createElement('canvas');
            cv.width = cv.height = 24;
            const cx = cv.getContext('2d', { willReadFrequently: true });
            cx.drawImage(img, 0, 0, 24, 24);
            const d = cx.getImageData(0, 0, 24, 24).data;
            let r = 0, g = 0, b = 0, w = 0;
            for (let i = 0; i < d.length; i += 4) {
                const mx = Math.max(d[i], d[i + 1], d[i + 2]), mn = Math.min(d[i], d[i + 1], d[i + 2]);
                const wt = 0.15 + (mx ? (mx - mn) / mx : 0) * (mx / 255);       // colourful and bright pixels lead
                r += d[i] * wt; g += d[i + 1] * wt; b += d[i + 2] * wt; w += wt;
            }
            if (w) out = `${Math.round(r / w)}, ${Math.round(g / w)}, ${Math.round(b / w)}`;
        } catch (_) { out = null; }          // a picture from another origin cannot be read: the plain fade then
        tints.set(img.src, out);
        return out;
    }
    /** The tint under x (px, viewport) among `items`: the dominant colour of the picture there. */
    function tintAt(items, x) {
        for (const c of items) {
            const r = c.getBoundingClientRect();
            if (r.left <= x && r.right >= x) {
                const img = c.querySelector('img');
                if (img && !img.complete) img.addEventListener('load', () => setTimeout(() => window.dispatchEvent(new Event('vm-tint')), 0), { once: true });
                return dominant(img);
            }
        }
        return null;
    }
    function edgeEl(side, onClick) {
        const e = document.createElement('button');
        e.type = 'button';
        e.className = `row-edge row-edge--${side}`;
        e.title = side === 'l' ? 'Back' : 'More';
        e.innerHTML = `<span class="row-edge__arrow">${icon(side === 'l' ? 'chevron-left' : 'chevron-right', 22)}</span>`;
        e.addEventListener('click', (ev) => { ev.preventDefault(); ev.stopPropagation(); onClick(); });
        e.addEventListener('dblclick', (ev) => { ev.preventDefault(); ev.stopPropagation(); });
        return e;
    }
    const setTint = (edge, rgb) => { if (rgb) edge.style.setProperty('--edge-rgb', rgb); else edge.style.removeProperty('--edge-rgb'); };
    /** Wraps a horizontal row (.grid--row) with its two ends. */
    function edgeRow(g) {
        const wrap = document.createElement('div');
        wrap.className = 'row-edges';
        g.parentNode.insertBefore(wrap, g);
        wrap.appendChild(g);
        const step = (dir) => g.scrollBy({ left: dir * Math.max(200, g.clientWidth * 0.8), behavior: 'smooth' });
        const L = edgeEl('l', () => step(-1));
        const R = edgeEl('r', () => step(1));
        wrap.append(L, R);
        let raf = 0;
        const update = () => {
            raf = 0;
            if (!wrap.isConnected) { window.removeEventListener('resize', later); window.removeEventListener('vm-tint', later); return; }
            const max = g.scrollWidth - g.clientWidth;
            L.classList.toggle('is-on', g.scrollLeft > 2);
            R.classList.toggle('is-on', g.scrollLeft < max - 2);
            const box = g.getBoundingClientRect();
            const kids = [...g.children];
            setTint(L, tintAt(kids, box.left + 20));
            setTint(R, tintAt(kids, box.right - 20));
        };
        const later = () => { if (!raf) raf = requestAnimationFrame(update); };
        g.addEventListener('scroll', later, { passive: true });
        window.addEventListener('resize', later);
        window.addEventListener('vm-tint', later);
        g.querySelectorAll('img').forEach(i => { if (!i.complete) i.addEventListener('load', later, { once: true }); });
        setTimeout(later, 0);
        return wrap;
    }
    V.edgeRow = edgeRow;

    // ── Single songs: a carousel of pages of 2 columns x 4 or 5 songs; the page in view takes the middle 60 %, a third
    //    of each neighbour shows in the 20 % either side and fades out (operator, Tue 15 Dec 2026) ──
    function singlesCarousel(all, page) {
        const per = all.length >= 30 ? 10 : 8;
        const items = all.slice(0, per * 3);
        const pages = [];
        for (let i = 0; i < items.length; i += per) pages.push(items.slice(i, i + per));
        const n = pages.length;
        const box = document.createElement('section');
        box.className = 'singles' + (per === 10 ? ' singles--5' : '');
        box.innerHTML = `<h2 class="section-title">Single songs <small>${items.length}</small></h2><div class="singles__stage"></div>`;
        const stage = box.querySelector('.singles__stage');
        const playable = () => items.map(libSong).filter(Boolean);
        const els = pages.map((p) => {
            const pg = document.createElement('div');
            pg.className = 'singles__page';
            p.forEach(it => pg.appendChild(singleRow(it, playable, page)));
            stage.appendChild(pg);
            return pg;
        });
        // with three pages the one in view starts in the middle, so there is one on each side
        let cur = n >= 3 ? 1 : 0;
        let L = null, R = null;
        const place = (animate) => {
            els.forEach((pg, i) => {
                let off = i - cur;
                if (n >= 3) { if (off > n / 2) off -= n; if (off < -n / 2) off += n; }
                const was = pg.dataset.off == null ? off : Number(pg.dataset.off);
                pg.style.transition = animate && Math.abs(was - off) <= 1 ? '' : 'none';   // the page that wraps jumps
                pg.style.setProperty('--off', off);              // left: calc(side + off * page width), in style.css
                pg.style.visibility = Math.abs(off) > 1 ? 'hidden' : '';
                pg.classList.toggle('is-current', off === 0);
                pg.dataset.off = off;
            });
            if (L) {
                const wrapAround = n >= 3;
                L.classList.toggle('is-on', wrapAround || cur > 0);
                R.classList.toggle('is-on', wrapAround || cur < n - 1);
                setTimeout(tint, animate ? 420 : 0);
            }
        };
        const move = (dir) => { cur = n >= 3 ? (cur + dir + n) % n : Math.max(0, Math.min(n - 1, cur + dir)); place(true); };
        const tint = () => {
            if (!box.isConnected) return;
            const r = stage.getBoundingClientRect();
            const near = (x) => tintAt([...stage.querySelectorAll('.single')], x);
            setTint(L, near(r.left + r.width * 0.12));
            setTint(R, near(r.right - r.width * 0.12));
        };
        if (n > 1) {
            L = edgeEl('l', () => move(-1));
            R = edgeEl('r', () => move(1));
            L.classList.add('row-edge--wide'); R.classList.add('row-edge--wide');
            stage.append(L, R);
            stage.querySelectorAll('img').forEach(i => { if (!i.complete) i.addEventListener('load', () => tint(), { once: true }); });
        }
        place(false);
        return box;
    }

    /** One song of the carousel: artwork, then title · artist · album on one line. A mouse click opens its album, a
     *  double click or the play button plays it, a touch plays it; right-click is the song menu. */
    function singleRow(it, playable, page) {
        const song = libSong(it);
        const title = it.title || (song && musicTitleOf(song)) || '?';
        const artist = it.artist || (song && song.artist) || '';
        const album = it.album || (song && song.album) || '';
        const row = document.createElement('div');
        row.className = 'single' + (song ? '' : ' is-missing');
        row.innerHTML = `<div class="single__art">${song ? Tracks.coverHtml(`song:${song.id}`, [song], title, false) : ''}
            ${song ? `<button class="single__play" type="button" title="Play">${icon('play', 16)}</button>` : ''}</div>
            <div class="single__text" title="${escapeHtml([title, artist, album].filter(Boolean).join(' · '))}"><span class="single__title">${escapeHtml(title)}</span>
            <span class="single__sub">${escapeHtml(artist)}${album ? ` · ${escapeHtml(album)}` : ''}</span></div>`;
        if (!song) {
            const art = row.querySelector('.single__art');
            const src = it.release_mbid ? `https://coverartarchive.org/release/${it.release_mbid}/front-250` : null;
            const generated = () => { art.innerHTML = Tracks.coverHtml(null, [], title, false); };
            if (!src) generated();
            else {
                const img = document.createElement('img');
                img.alt = ''; img.loading = 'lazy'; img.draggable = false; img.crossOrigin = 'anonymous';
                img.onerror = generated;
                img.src = src;
                art.appendChild(img);
            }
        }
        const play = () => { const p = playable(); window.playAudio(song, p, Math.max(0, p.indexOf(song))); };
        const missingRow = { title, artist, album, missing: true, path: `missing:${it.recording_mbid || title}` };
        const menu = (e) => {
            e.preventDefault();
            if (song) { Tracks.showSongMenu(song, playable(), e); return; }
            const on = window.NotForMe && NotForMe.has(missingRow, 'song');
            showMenu(e, [{ heading: title },
                { label: 'Request this song', icon: 'download', onClick: () => Tracks.requestTrack(missingRow) },
                ...(window.NotForMe ? ['sep', { label: on ? 'Not for me (undo)' : 'Not for me', icon: 'eye-off', check: on, onClick: () => NotForMe.set(missingRow, 'song', !on) }] : [])]);
        };
        let pointer = 'mouse';
        row.addEventListener('pointerdown', (e) => { pointer = e.pointerType || 'mouse'; });
        row.addEventListener('contextmenu', menu);
        const btn = row.querySelector('.single__play');
        if (btn) btn.addEventListener('click', (e) => { e.stopPropagation(); play(); });
        row.addEventListener('click', (e) => {
            if (!song) { menu(e); return; }
            if (pointer === 'touch' || pointer === 'pen') { play(); return; }
            App.open(`album:${albumKeyOf(song)}`);
        });
        row.addEventListener('dblclick', (e) => { if (song && !e.target.closest('.single__play')) play(); });
        return row;
    }

    V.for_you = () => tastePageView('for_you');
    V.discover = () => tastePageView('discover');
    V.new_releases = () => tastePageView('new_releases');

    /** A section whole (all its items from the latest build): songs as a track list, releases as a grid. */
    async function openSection(page, s) {
        let full = s;
        try {
            const b = await tasteGet(tasteBuilds, page, 'sections', false);
            full = (b.sections || []).find(x => x.type === s.type && x.title === s.title) || s;
        } catch (_) { /* the drawn 8 then */ }
        const items = full.items || [];
        if (items.some(it => it.kind === 'release')) { releaseGrid(page, full); return; }
        const key = `taste:${page}:${normKey(full.title)}`;
        LIB.dynamic.set(key, { name: full.title, kind: `${TASTE[page].name} · ${items.length} songs`, nav: page,
            raw: items.map(it => ({ ...it, key: it.recording_mbid || it.vw_id })) });
        App.open(key);
    }

    function releaseGrid(page, s) {
        const view = el('view');
        view.innerHTML = `<div class="row"><button class="btn btn-sm" id="taste-back">${icon('chevron-left', 12)} ${escapeHtml(TASTE[page].name)}</button>
            <h1 class="view-title grow">${escapeHtml(s.title)}</h1><span class="muted">${s.items.length} releases · right-click to request</span></div>
            <div class="grid" id="taste-grid"></div>`;
        el('taste-back').onclick = () => App.go(page);
        const grid = el('taste-grid');
        for (const r of s.items) grid.appendChild(V.releaseCard(r, { context: page }));
    }

    /** Art for a card: `src` first, then `fallback`, then a generated cover (the overlay text stays). */
    function cardArt(c, src, fallback, title) {
        const art = c.querySelector('.card__art');
        const generated = () => Tracks.coverHtml(null, [], title, false);
        if (!src) { art.insertAdjacentHTML('afterbegin', generated()); return; }
        const img = document.createElement('img');
        img.alt = '';
        img.loading = 'lazy';
        img.draggable = false;
        img.src = src;
        img.onerror = () => {
            if (fallback && img.dataset.tried !== '1' && img.getAttribute('src') !== fallback) { img.dataset.tried = '1'; img.src = fallback; return; }
            img.onerror = null;
            img.insertAdjacentHTML('afterend', generated());
            img.remove();
        };
        art.prepend(img);
    }

    const overlay = (title, sub, meta) => `<div class="card__overlay"><div class="card__title" title="${escapeHtml(title)}">${escapeHtml(title)}</div>
        <div class="card__sub">${escapeHtml(sub || '')}</div>${meta ? `<div class="card__meta">${meta}</div>` : ''}</div>`;

    /** A release as a card, its text over the art: opens the album when it is in the library; Request, Not for me
     *  and MusicBrainz in the right-click menu (a click on a release not here opens the menu too). New Releases and
     *  the catalog search; `r`: { title, artist, type, date, cover, cover_file, rg_mbid?, mbUrl?, genres, known_artist? }. */
    V.releaseCard = function (r, { context = 'new_releases' } = {}) {
        // the same album by the same (album) artist, compared whole: "The Beatles" must not match "The Who"
        const inLib = LIB.items.filter(i => normKey(i.album) === normKey(r.title)
            && [i.album_artist, i.artist].some(a => a && normKey(a) === normKey(r.artist)));
        const c = document.createElement('div');
        c.className = 'card card--release' + (inLib.length ? '' : ' is-missing');
        const meta = escapeHtml([r.type, r.date].filter(Boolean).join(' · ')) + (r.known_artist ? ' · <span title="An artist you listen to">★</span>' : '');
        c.innerHTML = `<div class="card__art">${inLib.length ? '<span class="card__badge card__badge--ok">In the library</span>' : ''}${overlay(r.title, r.artist, meta)}</div>`;
        c.title = (r.genres || []).join(', ');
        // our 600 px copy (vault-raggae's covers) first, else the Cover Art Archive; a generated cover when neither loads
        cardArt(c, r.cover_file ? fileUrl(r.cover_file) : r.cover, r.cover, r.title);
        const request = async () => {
            try {
                const out = await api('/api/v1/requests', { method: 'POST', body: { kind: 'album', artist: r.artist, album: r.title, ...(r.rg_mbid ? { mbid: r.rg_mbid } : {}), source: 'vault-music-desktop' } });
                showToast(out.duplicate ? `"${r.title}" is already requested` : `Requested "${r.title}"`, 'success');
                c.classList.add('is-requested');
            } catch (err) { showToast(`Request failed: ${err.message}`, 'error'); }
        };
        const menu = (e) => {
            e.preventDefault();
            // Not for me on a release: by its release-group MBID alone (no names leave the app)
            const nfm = r.rg_mbid ? { label: 'Not for me', icon: 'eye-off', onClick: () => {
                if (window.logListeningEvent) window.logListeningEvent('not_for_me', { release_mbid: r.rg_mbid }, { target: 'album', context });
                c.classList.add('is-dimmed');
                showToast(`Not for me: "${r.title}" stays out of your generated pages`);
            } } : null;
            const mb = (r.mbUrl || r.rg_mbid) ? { label: 'Open on musicbrainz.org', icon: 'external-link', onClick: () => window.open(r.mbUrl || `https://musicbrainz.org/release-group/${r.rg_mbid}`) } : null;
            // in the library: the album's full menu (Tue 15 Dec 2026), with the release's own entries at the end
            if (inLib.length) {
                Tracks.showGroupMenu(e, { kind: 'album', key: `album:${albumKeyOf(inLib[0])}`, name: r.title, songs: inLib, extra: [nfm, mb].filter(Boolean) });
                return;
            }
            const items = [{ heading: r.title },
                { label: c.classList.contains('is-requested') ? 'Requested' : 'Request this album', icon: 'download', onClick: request }];
            if (nfm) items.push('sep', nfm);
            if (mb) items.push(mb);
            showMenu(e, items);
        };
        c.addEventListener('contextmenu', menu);
        c.addEventListener('click', (e) => {
            if (inLib.length) App.open(`album:${albumKeyOf(inLib[0])}`);
            else menu(e);
        });
        return c;
    };

    window.Views = V;
})();
