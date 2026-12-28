/* Views other than track lists: Listen Now, Artists, Albums, Playlists, Search & Download, Requests, Downloads,
   Catalog Matching. Each renders into #view; App (app.js) switches between them. */
(function () {
    const V = {};
    let pollTimer = null;

    let stream = null;            // the Catalog Matching job's server-sent events, closed with the view
    function stopPolling() { clearInterval(pollTimer); pollTimer = null; if (stream) { stream.close(); stream = null; } }
    function poll(fn, ms) { stopPolling(); fn(); pollTimer = setInterval(() => { if (document.hasFocus()) fn(); }, ms); }
    V.stopPolling = stopPolling;

    /** `by`: who it is by, as links before `sub`. */
    function card({ key, name, by, sub, items, round = false, onClick }) {
        const c = document.createElement('div');
        c.className = 'card' + (round ? ' card--round' : '');
        const text = `<div class="card__title" title="${escapeHtml(name)}">${escapeHtml(name)}</div><div class="card__sub">${[by ? artistLinks(by) : '', escapeHtml(sub || '')].filter(Boolean).join(' · ')}</div>`;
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
        for (const it of Albums.shown(items)) {
            const key = albumKeyOf(it);
            if (!map.has(key)) map.set(key, { key: `album:${key}`, name: it.album || 'Unknown Album', by: it.album_artist || it.artist, artist: artistText(it.album_artist || it.artist), items: [], year: it.year, added: 0 });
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
            // everyone the album is by; without an album artist, the song's first one (michael, Mon 28 Dec 2026)
            const names = it.album_artist ? artistsOf(it.album_artist) : artistsOf(it.artist).slice(0, 1);
            for (const name of names.length ? names : ['Unknown Artist']) {
                const k = normKey(name) || name;
                if (!map.has(k)) map.set(k, { key: `artist:${name}`, name, items: [], albums: new Set() });
                const g = map.get(k);
                g.items.push(it);
                g.albums.add(albumKeyOf(it));
            }
        }
        return [...map.values()];
    }
    V.artistGroups = artistGroups;

    // ── Listen Now ──
    V.listen = function () {
        const view = el('view');
        const items = LIB.items;
        view.innerHTML = `<h1 class="view-title">Listen Now</h1>`;
        if (window.Ask) view.appendChild(Ask.bar());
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
        recentAlbums.forEach(a => g1.appendChild(card({ key: a.key, name: a.name, by: a.by, items: a.items })));

        const known = LIB.known();            // what was played, theirs or not
        const played = known.filter(i => i.last_played).sort((a, b) => String(b.last_played).localeCompare(String(a.last_played)));
        if (played.length) {
            const seen = new Set();
            const g2 = section('Recently played');
            for (const it of played) {
                const k = albumKeyOf(it);
                if (seen.has(k)) continue;
                seen.add(k);
                const grp = Albums.shown(known.filter(x => albumKeyOf(x) === k));
                g2.appendChild(card({ key: `album:${k}`, name: it.album || 'Unknown Album', by: it.artist, items: grp }));
                if (seen.size >= 14) break;
            }
        }

        const top = known.filter(i => i.plays > 0).sort((a, b) => b.plays - a.plays).slice(0, 50);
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
                <td>${escapeHtml(musicTitleOf(t))}</td><td class="muted">${artistLinks(t.artist)}</td>
                <td class="muted">${albumLink(t)}</td><td class="num">${t.plays} plays</td></tr>`).join('')}</tbody></table>`;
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
    /** `letterOf(entry, sort key)`: what the A to Z strip goes by; null for a sort it does not fit (it sorts by name then). */
    function gridView(title, entries, { round = false, filterPlaceholder = 'Filter…', sorts = null, letterOf = null } = {}) {
        const view = el('view');
        view.innerHTML = `<div class="row"><h1 class="view-title grow">${escapeHtml(title)}</h1>
            ${sorts ? `<select class="input" id="grid-sort">${sorts.map(s => `<option value="${s.key}">${escapeHtml(s.label)}</option>`).join('')}</select>` : ''}
            <input class="input" id="grid-filter" placeholder="${escapeHtml(filterPlaceholder)}" style="width:220px"></div>
            <div class="az-wrap"><div class="grid${round ? ' grid--round' : ''}" id="grid"></div>${letterOf ? '<nav class="az" id="grid-az" aria-label="Jump to a letter"></nav>' : ''}</div>`;
        const grid = el('grid');
        const CHUNK = 300;
        let list = [];
        let shown = 0;
        const more = (to = shown + CHUNK) => {
            const frag = document.createDocumentFragment();
            for (const e of list.slice(shown, to)) frag.appendChild(card({ ...e, round }));
            shown = Math.max(shown, Math.min(list.length, to));
            grid.appendChild(frag);
        };
        gridMore = () => { if (grid.isConnected && shown < list.length) more(); };
        const LETTERS = ['#', ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'];
        const letter = (text) => { const c = String(text || '').trim().normalize('NFKD').charAt(0).toUpperCase(); return c >= 'A' && c <= 'Z' ? c : '#'; };
        const at = (e) => letterOf(e, sorts ? el('grid-sort').value : 'name');
        const drawLetters = () => {
            if (!letterOf) return;
            const have = new Set(list.map(e => letter(at(e) ?? e.name)));
            el('grid-az').innerHTML = LETTERS.map(l => `<button data-l="${l}"${have.has(l) ? '' : ' disabled'} aria-label="${l === '#' ? 'Numbers and symbols' : l}">${l}</button>`).join('');
        };
        if (letterOf) el('grid-az').addEventListener('click', (e) => {
            const l = e.target.dataset && e.target.dataset.l;
            if (!l || !list.length) return;
            if (at(list[0]) === null) { el('grid-sort').value = 'name'; draw(); }       // sorted by date, say: by name first
            const i = list.findIndex(x => letter(at(x)) === l);
            if (i < 0) return;
            if (i + 60 > shown) more(i + 60);
            grid.children[i].scrollIntoView({ block: 'start' });
        });
        const draw = () => {
            const term = el('grid-filter').value.toLowerCase().trim();
            list = term ? entries.filter(e => `${e.name} ${e.artist || ''} ${e.sub || ''}`.toLowerCase().includes(term)) : entries;
            if (sorts) { const s = sorts.find(x => x.key === el('grid-sort').value); if (s) list = [...list].sort(s.fn); }
            grid.innerHTML = '';
            shown = 0;
            more();
            drawLetters();
            if (!list.length) grid.innerHTML = '<div class="empty">Nothing here.</div>';
        };
        el('grid-filter').addEventListener('input', draw);
        if (sorts) el('grid-sort').addEventListener('change', draw);
        draw();
    }

    let gridMore = null;         // draws the grid's next cards as the page scrolls
    document.addEventListener('DOMContentLoaded', () => {
        const main = el('audio-main');
        main.addEventListener('scroll', () => { if (gridMore && el('grid') && main.scrollTop + main.clientHeight >= main.scrollHeight - 900) gridMore(); });
    });

    V.artists = function () {
        const entries = artistGroups(LIB.items).map(a => ({ key: a.key, name: a.name, sub: `${a.albums.size} album${a.albums.size !== 1 ? 's' : ''} · ${a.items.length} song${a.items.length !== 1 ? 's' : ''}`, items: a.items, count: a.items.length }));
        gridView('Artists', entries, {
            round: true, letterOf: (e, sort) => (sort === 'name' ? e.name : null),
            sorts: [
                { key: 'name', label: 'Name', fn: (a, b) => a.name.localeCompare(b.name) },
                { key: 'songs', label: 'Most songs', fn: (a, b) => b.count - a.count },
            ],
        });
    };

    V.albums = function () {
        const entries = albumGroups(LIB.items).map(a => ({ key: a.key, name: a.name, by: a.by, sub: a.year ? String(a.year) : '', items: a.items, added: a.added, year: a.year || 0, artist: a.artist }));
        gridView('Albums', entries, {
            letterOf: (e, sort) => (sort === 'name' ? e.name : sort === 'artist' ? e.artist : null),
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
            <div class="panel"><div class="row"><div class="section-title grow">Find duplicates <small>same title and artist, or same title and album · nothing is removed by itself</small></div>
                    <button class="btn btn-primary" id="dd-find">Find duplicates</button></div>
                <div id="dd-out" class="muted">Live, clean, remixed and different-length versions are not counted as duplicates.</div></div>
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
        el('dd-find').onclick = findDuplicates;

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

    /** The library's copies (GET /library/duplicates): each has its own Remove, which asks, then uses the recycle bin. */
    async function findDuplicates() {
        const out = el('dd-out');
        const btn = el('dd-find');
        btn.disabled = true;
        out.textContent = 'Comparing the songs…';
        let d;
        try { d = await api('/api/v1/library/duplicates', { timeout: 120000 }); }
        catch (e) { out.textContent = `Not done: ${e.message}`; btn.disabled = false; return; }
        btn.disabled = false;
        if (!out.isConnected) return;
        if (!d.groups.length) { out.textContent = 'No duplicates.'; return; }
        const canDelete = !window.vm.offline;
        out.classList.remove('muted');
        const SHOWN = 200;
        out.innerHTML = `<p class="muted">${d.groups.length} song${d.groups.length === 1 ? '' : 's'} with ${d.songs} extra cop${d.songs === 1 ? 'y' : 'ies'}${d.groups.length > SHOWN ? `, the first ${SHOWN} shown` : ''}. The first of each is the one I would keep.</p>
            ${d.groups.slice(0, SHOWN).map((g, i) => `<div class="dd-group"><div class="dd-group__name">${escapeHtml(g.title)} <span class="muted">${escapeHtml(artistText(g.artist))}</span></div>
                ${g.songs.map((s, k) => `<div class="dd-row" data-g="${i}" data-k="${k}"><button class="icon-btn" data-do="play" title="Play" aria-label="Play">${icon('play', 14)}</button>
                    <span class="dd-row__text"><span>${escapeHtml(s.album || '')}${k ? '' : ' <span class="muted">(keep)</span>'}</span><span class="muted mono" title="${escapeHtml(s.path)}">${escapeHtml(s.path)}</span></span>
                    <span class="mono muted">${s.duration ? formatDuration(s.duration) : ''} · ${formatBytes(s.size)}</span>
                    ${canDelete ? '<button class="btn btn-sm btn-danger" data-do="remove">Remove…</button>' : ''}</div>`).join('')}</div>`).join('')}`;
        out.onclick = async (e) => {
            const b = e.target.closest('[data-do]');
            if (!b) return;
            const r = b.closest('.dd-row');
            const s = d.groups[+r.dataset.g].songs[+r.dataset.k];
            const it = LIB.byId.get(s.id);
            if (!it) { showToast('This song is not in the library any more'); return; }
            if (b.dataset.do === 'play') { window.playAudio(it, [it], 0); return; }
            await Tracks.deleteFromLibrary([it]);
            if (!LIB.byId.get(s.id)) { r.classList.add('is-gone'); r.querySelectorAll('button').forEach(x => { x.disabled = true; }); }
        };
    }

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
            <details class="panel" id="cm-lyrics-panel" hidden><summary class="section-title">Lyrics files <small id="cm-lyrics-sub"></small></summary><div id="cm-lyrics" class="muted"></div></details>
            <details class="panel" id="cm-finished-panel"><summary class="section-title">Finished downloads <small>imported from qBittorrent: compressed, tagged, embedded</small></summary><div id="cm-finished" class="muted">…</div></details>`;
        // lyrics files: the watched folder and what was imported (hidden while vault-raggae has no such list)
        api('/api/v1/lyrics-imports').then(d => {
            if (!el('cm-lyrics-panel')) return;
            const f = d.folder || {};
            const left = f.left || [];
            const items = d.items || [];
            el('cm-lyrics-panel').hidden = false;
            el('cm-lyrics-sub').textContent = `${items.length} imported${left.length ? ` · ${left.length} not matched` : ''}`;
            const table = (rows) => `<table class="table"><tbody>${rows.join('')}</tbody></table>`;
            el('cm-lyrics').innerHTML = `<p>Put .lrc files in <span class="mono">${escapeHtml(f.path || 'the watched folder')}</span>: they are matched once a day${f.checked_at ? ` (last on ${escapeHtml(new Date(f.checked_at).toLocaleString())})` : ''}. For one song, use Import lyrics in its Song Info.</p>
                ${left.length ? table(left.slice(0, 200).map(x => `<tr class="cm-warn"><td class="clip">${escapeHtml(x.name)}</td><td class="muted">${escapeHtml(x.reason || '')}</td></tr>`)) : ''}
                ${items.length ? table(items.slice(0, 200).map(x => `<tr><td class="clip">${escapeHtml(x.title || '')}</td><td class="muted">${escapeHtml(artistText(x.artist))}</td><td class="muted clip">${escapeHtml(x.name || '')}</td><td class="mono muted">${x.at ? escapeHtml(new Date(x.at).toLocaleDateString()) : ''}</td></tr>`)) : ''}`;
        }).catch(() => {});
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
            stream.addEventListener('end', (e) => { job = JSON.parse(e.data); totals(job.totals); busy(false); el('cm-active').textContent = ''; showToast(`${job.label}: ${job.totals.done} done, ${job.totals.failed} failed${job.error ? `. Stopped: ${job.error}` : ''}`, job.totals.failed || job.error ? 'error' : 'success'); });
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
        for_you: { name: 'For You' },
        discover: { name: 'Discover' },
        new_releases: { name: 'New Releases' },
    };
    const TASTE_KEEP_MS = 10 * 60 * 1000;        // one draw kept 10 min, so Back shows the same rows
    const tasteViews = new Map();
    const tasteBuilds = new Map();

    async function tasteGet(cache, page, part, fresh) {
        const hit = cache.get(page);
        if (hit && !fresh && Date.now() - hit.at < TASTE_KEEP_MS) return hit.data;
        const data = await api(`/api/v1/taste/pages/${page}/${part}?songs=true`, { timeout: 60000 });
        cache.set(page, { at: Date.now(), data });
        return data;
    }

    /** A library song turned down since the row was drawn (the server leaves these out of a new draw). */
    const turnedDown = (song) => Boolean(song && window.NotForMe && ['song', 'album', 'artist'].some(t => NotForMe.has(song, t)));
    window.addEventListener('vault-music-notforme', () => { tasteViews.clear(); tasteBuilds.clear(); });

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
        view.innerHTML = `<div class="row taste-head" data-taste-page="${page}"><h1 class="view-title">${escapeHtml(T.name)}</h1>
            ${secs.length ? `<button class="btn" id="taste-shuffle" title="Draw other rows and songs">${icon('shuffle', 15)} Shuffle</button>` : ''}</div>`;
        if (el('taste-shuffle')) el('taste-shuffle').onclick = () => tastePageView(page, true);
        if (!secs.length) {
            const why = error ? `The taste pages did not answer: ${escapeHtml(error.message)}`
                : (data && data.remote ? 'The taste pages are built on the PC that holds the library.' : 'Nothing built for this page yet.');
            view.insertAdjacentHTML('beforeend', `<div class="empty">${why}<br><small class="muted">vault-raggae's Taste Pages Build makes them from the listening history.</small></div>`);
            return;
        }
        // rows of squares: albums (singles and EPs are albums) and made-up playlists, mixed (operator, Tue 15 Dec 2026)
        const albums = new Map(albumGroups(LIB.known()).map(a => [a.key, a]));
        for (const s of secs) {
            const seen = new Set();
            const cards = [];
            if (s.kind === 'songs') { songRow(view, page, s); continue; }
            for (const it of s.items) {
                const c = tasteSquare(ownTitle(it, s.title), page, albums, seen);
                if (c) cards.push(c);
            }
            if (!cards.length) continue;
            rowTitle(view, page, s);
            const g = document.createElement('div');
            g.className = 'grid grid--row';
            cards.forEach(c => g.appendChild(c));
            view.appendChild(g);
            edgeRow(g);
        }
    }

    function rowTitle(view, page, s) {
        const h = document.createElement('h2');
        h.className = 'section-title section-title--link';
        h.title = `Open "${s.title}" whole (${s.total || s.items.length})`;
        h.tabIndex = 0;
        h.setAttribute('role', 'button');
        h.innerHTML = `${escapeHtml(s.title)} <span class="section-title__more">${icon('chevron-right', 14)}</span>`;
        h.addEventListener('click', () => openSection(page, s));
        h.addEventListener('keydown', (e) => { if (e.key === 'Enter') openSection(page, s); });
        view.appendChild(h);
    }

    // ── Rows of songs (michael, 24 Dec 2026: as Apple Music's, never one big square a song) ──
    // Three columns of four, filled down each column; the arrows slide a whole page. A click plays the song and the rest
    // of the row's songs here follow; one that is not here opens its menu (Request).
    const sectionKey = (page, s) => `taste:${page}:${normKey(s.title)}`;
    const listSection = (page, s) => {
        const key = sectionKey(page, s);
        LIB.dynamic.set(key, { name: s.title, kind: `${TASTE[page].name} · ${(s.items || []).length} songs`, nav: page,
            raw: (s.items || []).map(it => ({ ...it, key: it.recording_mbid || it.vw_id })) });
        return key;
    };
    function songRow(view, page, s) {
        const rows = (s.items || []).map(it => ({ it, song: libSong(it) })).filter(r => !turnedDown(r.song)).map(({ it, song }) => ({ it,
            item: song || { title: it.title, artist: it.artist, album: it.album, duration: it.duration, request_body: it.request_body, missing: true, path: `missing:${it.recording_mbid || it.vw_id || it.title}` } }));
        if (!rows.length) return;
        const key = listSection(page, s);
        const playable = rows.map(r => r.item).filter(i => !i.missing);
        rowTitle(view, page, s);
        const g = document.createElement('div');
        g.className = 'song-row';
        g.innerHTML = rows.map(({ it, item }, i) => {
            const art = item.missing ? caa(it.release_mbid) : Tracks.artOf(item);
            const title = item.missing ? it.title : musicTitleOf(item);
            const credit = item.missing && Array.isArray(it.artists) && it.artists.length ? it.artists : [item.artist];
            const artists = credit.map(artistText).join(', ');
            return `<div class="sr${item.missing ? ' is-missing' : ''}" data-i="${i}" data-path="${escapeHtml(pathKey(item))}" tabindex="0" role="button" aria-label="${item.missing ? '' : 'Play '}${escapeHtml(`${title}, ${artists}`)}"
                title="${item.missing ? 'Not in your library: click to request it' : escapeHtml(`${title} · ${artists}`)}">
                <span class="sr__art">${art ? `<img src="${escapeHtml(art)}" alt="" loading="lazy" draggable="false" data-fail="remove">` : ''}<span class="sr__play">${icon(item.missing ? 'download' : 'play', 16)}</span></span>
                <span class="sr__text"><span class="sr__title"><span>${escapeHtml(title)}</span>${it.explicit === true ? '<b class="sr__e" title="Explicit" aria-label="Explicit">E</b>' : ''}</span><span class="sr__artist">${artistLinks(credit)}</span></span>
                <button class="icon-btn sr__more" title="More" aria-label="More about ${escapeHtml(title)}">${icon('more-h', 16)}</button></div>`;
        }).join('');
        const menu = (r, e) => Tracks.showSongMenu(rows[+r.dataset.i].item, playable, e);
        const act = (r, e) => { const { item } = rows[+r.dataset.i]; if (item.missing) menu(r, e); else window.playAudio(item, playable, playable.indexOf(item), key); };
        g.addEventListener('click', (e) => { const r = e.target.closest('.sr'); if (r) (e.target.closest('.sr__more') ? menu : act)(r, e); });
        g.addEventListener('contextmenu', (e) => { const r = e.target.closest('.sr'); if (r) menu(r, e); });
        g.addEventListener('keydown', (e) => {
            if (e.key !== 'Enter' || !e.target.classList.contains('sr')) return;
            const b = e.target.getBoundingClientRect();
            act(e.target, { clientX: b.left + 60, clientY: b.bottom, preventDefault() { e.preventDefault(); }, stopPropagation() { e.stopPropagation(); } });
        });
        view.appendChild(g);
        edgeRow(g, { plain: true });
        markSongs();
    }
    const pathKey = (item) => String(item.path || '').replace(/\//g, '\\').toLowerCase();
    function markSongs() {
        const now = window.getCurrentAudioItem && getCurrentAudioItem();
        const p = now ? pathKey(now) : null;
        document.querySelectorAll('.sr').forEach(r => r.classList.toggle('is-current', r.dataset.path === p));
    }
    window.addEventListener('vault-music-track', markSongs);

    const caa = (mbid) => (mbid ? `https://coverartarchive.org/release/${mbid}/front-250` : null);

    const titled = (s) => String(s).replace(/(^|[\s-])\p{L}/gu, c => c.toUpperCase());
    /** A row's playlist carrying the row's own title ("Fans Of Singer Songwriter Also Like" twice) gets a name of its
     *  own: the genres it holds, else "… Mix". */
    function ownTitle(it, rowTitle) {
        if (it.kind !== 'playlist' || normKey(it.title) !== normKey(rowTitle)) return it;
        const also = (it.anchor && Array.isArray(it.anchor.also) && it.anchor.also) || [];
        if (!also.length) return { ...it, title: `${it.title} Mix` };
        return { ...it, title: also.map(titled).join(', '), description: `What ${it.anchor.value} fans play too` };
    }

    /** One square of a taste row: a playlist, a library album, or a release (album, EP, single) that may not be here
     *  yet. A song alone (a build from before albums and playlists) shows as its album. `seen` drops repeats. */
    function tasteSquare(it, page, albums, seen = new Set()) {
        if (it.kind === 'playlist') {
            if (seen.has(`pl:${it.id}`)) return null;
            seen.add(`pl:${it.id}`);
            return playlistCard(it, page);
        }
        const song = it.kind === 'album' ? (it.vw_ids || []).map(v => LIB.byVw.get(v)).find(Boolean) : libSong(it);
        if (song && window.NotForMe && ['album', 'artist'].some(t => NotForMe.has(song, t))) return null;
        const a = song && albums.get(`album:${albumKeyOf(song)}`);
        const title = it.kind === 'album' || it.kind === 'release' ? it.title : it.album;
        const key = a ? a.key : `rel:${normKey(it.artist)}|${normKey(title)}`;
        if (!title || seen.has(key)) return null;
        seen.add(key);
        if (a) return card({ key: a.key, name: a.name, by: a.by, items: a.items });
        return V.releaseCard({ ...it, title, cover: it.cover || caa(it.release_mbid) }, { context: page });
    }

    /** A made-up playlist (vault-raggae: 30 songs around one idea) as a song list: songs not here are greyed out. */
    function openTastePlaylist(page, pl) {
        const key = `taste:${page}:${normKey(pl.id || pl.title)}`;
        LIB.dynamic.set(key, { name: pl.title, kind: [TASTE[page].name, pl.description, `${(pl.songs || []).length} songs`].filter(Boolean).join(' · '),
            nav: page, raw: (pl.songs || []).filter(it => !turnedDown(libSong(it))).map(it => ({ ...it, key: it.recording_mbid || it.vw_id })) });
        return key;
    }

    /** A playlist square: an album's look, its cover a collage of its songs or the abstract art. A click opens it (a
     *  mouse click never plays); a double click plays it; right-click: Play, Shuffle, Play Next / Later, Save. */
    function playlistCard(pl, page) {
        const songs = (pl.songs || []).map(libSong).filter(x => x && !turnedDown(x));
        const key = `taste:${page}:${normKey(pl.id || pl.title)}`;
        const c = document.createElement('div');
        c.className = 'card card--playlist';
        const n = (pl.songs || []).length;
        c.innerHTML = `<div class="card__art">${Tracks.coverHtml(key, songs, pl.title, false)}${overlay(pl.title, `Playlist · ${n} song${n === 1 ? '' : 's'}`)}</div>`;
        c.title = pl.description || pl.title;
        const open = () => App.open(openTastePlaylist(page, pl));
        const play = (shuffle = false) => {
            if (!songs.length) { showToast('None of these songs is in the library yet'); return; }
            const list = shuffle ? songs.slice().sort(() => Math.random() - 0.5) : songs;
            window.playAudio(list[0], list, 0);
        };
        c.addEventListener('click', open);
        c.addEventListener('dblclick', (e) => { e.preventDefault(); play(); });
        c.addEventListener('contextmenu', (e) => {
            e.preventDefault();
            const has = songs.length > 0;
            showMenu(e, [{ heading: pl.title },
                { label: 'Play', icon: 'play', disabled: !has, onClick: () => play() },
                { label: 'Shuffle', icon: 'shuffle', disabled: !has, onClick: () => play(true) },
                { label: 'Play Next', icon: 'skip-forward', disabled: !has, onClick: () => { Player.playNext(songs); showToast(`"${pl.title}" plays next`); } },
                { label: 'Play Later', icon: 'list', disabled: !has, onClick: () => { Player.playLater(songs); showToast(`"${pl.title}" added to the queue`); } },
                'sep',
                { label: `Open (${n} songs)`, icon: 'chevron-right', onClick: open },
                { label: 'Save as Playlist…', icon: 'plus', disabled: !has, onClick: () => Tracks.createPlaylist(pl.title, songs) },
                Covers.menuEntry({ key, name: pl.title, items: songs })]);
        });
        return c;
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
    function edgeRow(g, { plain = false } = {}) {
        const wrap = document.createElement('div');
        wrap.className = `row-edges${plain ? ' row-edges--plain' : ''}`;        // plain: arrows beside the row, no fade
        g.parentNode.insertBefore(wrap, g);
        wrap.appendChild(g);
        // slid here, not with `behavior: 'smooth'`: Windows' animation setting turns that one into a jump
        let sliding = 0;
        let goal = null;
        const stop = () => { cancelAnimationFrame(sliding); goal = null; g.classList.remove('is-sliding'); };
        for (const ev of ['wheel', 'touchstart']) g.addEventListener(ev, stop, { passive: true });
        const step = (dir) => {
            const width = plain ? g.clientWidth + (parseFloat(getComputedStyle(g).columnGap) || 0) : Math.max(200, g.clientWidth * 0.8);
            const from = g.scrollLeft;
            const to = Math.max(0, Math.min(g.scrollWidth - g.clientWidth, (goal === null ? from : goal) + dir * width));
            cancelAnimationFrame(sliding);
            goal = to;
            g.classList.add('is-sliding');
            const t0 = performance.now();
            const frame = (t) => {
                const k = Math.min(1, Math.max(0, t - t0) / 420);
                g.scrollLeft = from + (to - from) * (1 - Math.pow(1 - k, 3));
                if (k < 1) sliding = requestAnimationFrame(frame); else stop();
            };
            sliding = requestAnimationFrame(frame);
        };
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
            if (plain) return;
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

    V.for_you = () => tastePageView('for_you');
    V.discover = () => tastePageView('discover');
    V.new_releases = () => tastePageView('new_releases');

    /** A row whole (all its squares from the latest build) as a grid; a section of songs (a build from before albums
     *  and playlists) as a track list. */
    async function openSection(page, s) {
        let full = s;
        try {
            const b = await tasteGet(tasteBuilds, page, 'sections', false);
            full = (b.sections || []).find(x => x.type === s.type && x.title === s.title) || s;
        } catch (_) { /* the drawn 8 then */ }
        const items = full.items || [];
        if (items.length && items.every(it => it.kind === 'library' || it.kind === 'catalog' || it.kind === 'extra')) {
            App.open(listSection(page, full));
            return;
        }
        App.go('taste_section', { nav: page, type: s.type, title: s.title });
    }

    /** A taste row opened whole, a page of its own in the back / forward history (24 Dec 2026: it had none). */
    V.taste_section = async function ({ nav: page, type, title }) {
        const view = el('view');
        view.innerHTML = `<h1 class="view-title" data-taste-section="1">${escapeHtml(title)}</h1><div class="empty">Loading…</div>`;
        const marker = view.firstElementChild;
        const find = (d) => ((d && d.sections) || []).find(x => x.type === type && x.title === title);
        const drawn = tasteViews.get(page);
        let s = null;
        try { s = find(await tasteGet(tasteBuilds, page, 'sections', false)); } catch (_) { /* the drawn 8 then */ }
        if (!marker.isConnected) return;                 // navigated away meanwhile
        squaresGrid(page, s || find(drawn && drawn.data) || { title, items: [] });
    };

    function squaresGrid(page, s) {
        const view = el('view');
        const n = (s.items || []).length;
        view.innerHTML = `<div class="row"><button class="btn btn-sm" id="taste-back">${icon('chevron-left', 12)} ${escapeHtml(TASTE[page].name)}</button>
            <h1 class="view-title grow">${escapeHtml(s.title)}</h1><span class="muted">${n} albums and playlists · right-click an album to request it</span></div>
            <div class="grid" id="taste-grid"></div>`;
        el('taste-back').onclick = () => App.go(page);
        const grid = el('taste-grid');
        const albums = new Map(albumGroups(LIB.known()).map(a => [a.key, a]));
        const seen = new Set();
        for (const it of s.items || []) { const c = tasteSquare(ownTitle(it, s.title), page, albums, seen); if (c) grid.appendChild(c); }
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

    /** A card's text over its picture, on two lines: the title, then what it is. */
    const overlay = (title, sub, by) => `<div class="card__overlay"><div class="card__title">${escapeHtml(title)}</div><div class="card__sub">${[by ? artistLinks(by) : '', escapeHtml(sub || '')].filter(Boolean).join(' · ')}</div></div>`;

    /** A release as a card, its text over the art: opens the album when it is in the library; Request, Not for me
     *  in the right-click menu (a click opens a release that is not here too: js/albums.js). New Releases and
     *  the catalog search; `r`: { title, artist, type, date, cover, cover_file, rg_mbid?, mbUrl?, genres, known_artist? }. */
    V.releaseCard = function (r, { context = 'new_releases' } = {}) {
        // the same album by the same (album) artist, compared whole: "The Beatles" must not match "The Who"
        const inLib = LIB.known().filter(i => normKey(i.album) === normKey(r.title)
            && [i.album_artist, i.artist].some(a => a && normKey(a) === normKey(r.artist)));
        const c = document.createElement('div');
        c.className = 'card card--release' + (inLib.length ? '' : ' is-missing');
        c.innerHTML = `<div class="card__art">${overlay(r.title, r.date, r.artist)}</div>`;
        c.title = [[artistText(r.artist), r.title].filter(Boolean).join(' · '), (r.genres || []).join(', ')].filter(Boolean).join('\n');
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
            const mark = (on) => {
                if (window.logListeningEvent) window.logListeningEvent(on ? 'not_for_me' : 'not_for_me_clear', { release_mbid: r.rg_mbid }, { target: 'album', context });
                window.dispatchEvent(new CustomEvent('vault-music-notforme'));
                c.classList.toggle('is-dimmed', on);
            };
            const nfm = r.rg_mbid ? { label: 'Not for me', icon: 'eye-off', onClick: () => {
                mark(true);
                showToast(`Not for me: "${r.title}" stays out of your generated pages`);
            } } : null;
            const mb = (r.mbUrl || r.rg_mbid) ? { label: 'Open on musicbrainz.org', icon: 'external-link', onClick: () => window.open(r.mbUrl || `https://musicbrainz.org/release-group/${r.rg_mbid}`) } : null;
            // (no MusicBrainz entry for an album that is not here: michael, 18 Dec 2026)
            // in the library: the album's full menu (Tue 15 Dec 2026); its one Not for me (under Add to Favorites) marks
            // the album's songs and the release, which used to be a second entry at the end
            if (inLib.length) {
                Tracks.showGroupMenu(e, { kind: 'album', key: `album:${albumKeyOf(inLib[0])}`, name: r.title, songs: inLib, extra: [mb].filter(Boolean), onNotForMe: nfm && mark });
                return;
            }
            const items = [{ heading: r.title },
                { label: 'Open the album', icon: 'layers', onClick: () => Albums.open(r) },
                { label: c.classList.contains('is-requested') ? 'Requested' : 'Request this album', icon: 'download', onClick: request }];
            if (nfm) items.push('sep', nfm);
            items.push(Covers.menuEntry({ name: r.title, src: r.cover }));
            showMenu(e, items);
        };
        c.addEventListener('contextmenu', menu);
        c.addEventListener('click', (e) => {
            if (inLib.length) App.open(`album:${albumKeyOf(inLib[0])}`);
            else Albums.open(r);
        });
        return c;
    };

    window.Views = V;
})();
