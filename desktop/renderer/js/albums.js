/* Albums opened whole, and the artist page (michael, Thu 24 Dec 2026).

   An album: one not in the library (key `rel:<MusicBrainz id>`, from a release card) or one of the library's
   (`album:<artist|album>`). It opens at once with what is known (cover, title, the songs here); its whole song list
   comes from POST /api/v1/album-tracks and takes its place when it arrives: owned songs play, the others are greyed out
   with Request. Drawn by the track list (js/tracks.js).

   An artist (`artist:<name>`): every album with its cover on the left, its title in large, its songs below. The title
   row folds it. Songs with no album come last, with the artist's picture. */
(function () {
    const FRESH_MS = 60 * 60 * 1000;
    const releases = new Map();          // rel: key -> the card's release
    const lists = new Map();             // key -> { data | error, at, stale }
    const asking = new Set();
    const requested = new Set();
    const isUnknown = (album) => !album || /^unknown album$/i.test(album);

    // ── Copies (michael, Mon 28 Dec 2026): hidden on album and artist pages, with a cue that opens them in Manual Reviews ──
    /** Without the second copies of a song that is in one album twice (the server's `copyOf`). */
    const shown = (items) => items.filter(i => !(i.copyOf && LIB.byId.has(i.copyOf)));
    const toReview = (copies) => (copies || []).filter(i => i.copyReview);
    function copiesCue(copies) {
        const n = toReview(copies).length;
        return n ? `<button class="btn btn-sm" data-copies title="Hidden here: a second file of a song of this album. Open them in Manual Reviews">${icon('copy', 13)} ${n === 1 ? '1 copy' : `${n} copies`} to review</button>` : '';
    }
    function wireCue(box, copies, name) {
        const b = box.querySelector('[data-copies]');
        if (b) b.onclick = (e) => { e.stopPropagation(); App.go('reviews', { kind: 'duplicate', songs: toReview(copies).map(i => i.id), name }); };
    }

    const releaseKey = (r) => `rel:${r.rg_mbid || r.release_mbid || `${normKey(r.artist)}|${normKey(r.title)}`}`;
    /** Opens a release that is not in the library. */
    function open(r) {
        const key = releaseKey(r);
        releases.set(key, r);
        App.open(key);
    }

    /** What the server is asked for `key`; null: nothing to look up. `items`: the library's songs of it. */
    function question(key, items) {
        const r = releases.get(key);
        if (r) return { rg_mbid: r.rg_mbid, release_mbid: r.release_mbid, title: r.title, artist: r.artist, ids: [] };
        const first = items[0];
        if (!first || isUnknown(first.album)) return null;
        return { title: first.album, artist: first.album_artist || first.artist, ids: items.map(i => i.id) };
    }

    /** The list with every song of the album in its place; `spec` as it is while the answer is not here. */
    function complete(spec) {
        const got = lists.get(spec.key);
        const r = releases.get(spec.key);
        const wait = asking.has(spec.key) || !got;
        if (!got || !got.data) {
            if (r) spec.note = wait ? 'Looking for its songs…' : got.error;
            return spec;
        }
        const { album, tracks } = got.data;
        const rows = [];
        const have = new Set();
        for (const t of tracks) {
            const it = t.id && LIB.byId.get(t.id);
            if (it && !have.has(it.id)) { have.add(it.id); rows.push(it); continue; }
            rows.push({ title: t.title, artist: t.artist || album.artist, album: album.title, album_artist: album.artist, duration: t.length, track: t.n, disc: t.disc,
                missing: true, path: `missing:${t.recording_mbid || `${normKey(t.artist)}|${normKey(t.title)}`}:${t.disc}.${t.n}` });
        }
        // here, but not one of the list's songs: another version goes under the song it is a version of, the rest last
        for (const it of spec.items) {
            if (have.has(it.id)) continue;
            have.add(it.id);
            const at = rows.findIndex(x => x.missing && normKey(x.title) === normKey(musicTitleOf(it)));
            if (at < 0) rows.push(it); else rows.splice(at + 1, 0, it);
        }
        const missing = rows.filter(x => x.missing);
        return { ...spec, items: rows.filter(x => !x.missing), missing, all: rows, ordered: true,
            request: missing.length ? () => request(spec.key, { artist: album.artist, album: album.title, mbid: album.rg_mbid, whole: true }) : null };
    }

    /** The track list's spec for an album that is not in the library, or null. */
    function releaseSpec(key) {
        const r = releases.get(key);
        if (!r) return null;
        const kind = [r.type && r.type !== 'Album' ? r.type : 'Album', artistText(r.artist), r.date].filter(Boolean).join(' · ');
        return { key, name: r.title, kind, items: [], missing: [], ordered: true, cover: r.cover_file && !window.vm.isWeb ? fileUrl(r.cover_file) : r.cover,
            request: () => request(key, { artist: r.artist, album: r.title, mbid: r.rg_mbid }) };
    }

    const isRequested = (key) => requested.has(key);
    async function request(key, { artist, album, mbid, whole }) {
        try {
            const out = await api('/api/v1/requests', { method: 'POST', body: { kind: 'album', artist, album, ...(mbid ? { mbid } : {}), ...(whole ? { whole } : {}), source: 'vault-music-desktop' } });
            showToast(out.duplicate ? `"${album}" is already requested` : out.inLibrary ? `"${album}" was already here: it is yours now` : `Requested "${album}"`, 'success');
            requested.add(key);
            return true;
        } catch (e) { showToast(`Request failed: ${e.message}`, 'error'); return false; }
    }

    /** Asks for the album's songs once; the page is drawn again if it is still the one open. */
    async function load(key, items) {
        const had = lists.get(key);
        if (asking.has(key) || (had && !had.stale && Date.now() - had.at < (had.data ? FRESH_MS : 60 * 1000))) return;
        const q = question(key, items);
        if (!q) return;
        asking.add(key);
        let got;
        try { got = { data: await api('/api/v1/album-tracks', { method: 'POST', body: q, timeout: 60000 }) }; }
        catch (e) { got = had && had.data ? { data: had.data } : { error: e.message }; }
        asking.delete(key);
        lists.set(key, { ...got, at: Date.now() });
        if (App.currentKey() === key) Tracks.refresh();
    }
    /** The library changed: the lists shown stay, and are asked for again when next opened. */
    function forget() { for (const l of lists.values()) l.stale = true; }

    // ── The artist page ──
    const folded = new Map();            // artist key -> Set of folded album keys, for this session

    /** The artist's songs: every spelling of the name, and the songs it is the first artist of. */
    function songsOf(name) {
        const k = normKey(artistText(name));
        const seen = new Map();
        const is = (credit) => {
            if (!credit) return false;
            if (!seen.has(credit)) {
                const shown = artistText(credit);
                seen.set(credit, normKey(shown) === k || normKey(shown.split(/, | feat\.? | ft\.? /i)[0]) === k);
            }
            return seen.get(credit);
        };
        const of = (list) => list.filter(i => is(i.album_artist) || is(i.artist));
        const own = of(LIB.items);
        return own.length ? own : of([...LIB.here.values()]);       // none of theirs: what is here, marked as such
    }

    function albumsOf(items) {
        const map = new Map();
        const loose = [];
        for (const it of items) {
            if (isUnknown(it.album)) { loose.push(it); continue; }
            const k = albumNameKey(it.album) || it.album.toLowerCase();
            if (!map.has(k)) map.set(k, { key: k, name: it.album, items: [], year: null });
            const g = map.get(k);
            g.items.push(it);
            if (it.year && (!g.year || it.year < g.year)) g.year = it.year;
        }
        const byTrack = (a, b) => (a.disc || 0) - (b.disc || 0) || (a.track || 0) - (b.track || 0) || musicTitleOf(a).localeCompare(musicTitleOf(b));
        const albums = [...map.values()].sort((a, b) => (b.year || 0) - (a.year || 0) || a.name.localeCompare(b.name));
        albums.forEach(a => a.items.sort(byTrack));
        loose.sort((a, b) => musicTitleOf(a).localeCompare(musicTitleOf(b)));
        return loose.length ? [...albums, { key: '', name: 'Other songs', items: loose, loose: true }] : albums;
    }

    const total = (items) => {
        const m = Math.round(items.reduce((s, i) => s + (i.duration || 0), 0) / 60);
        return m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`;
    };
    const count = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

    function rowHtml(it, i, name) {
        const other = artistText(it.artist);
        return `<div class="aa-row${notMine(it) ? ' is-catalog' : ''}" data-i="${i}" data-path="${escapeHtml(String(it.path).replace(/\//g, '\\').toLowerCase())}">
            <span class="aa-row__n">${it.track || ''}</span><span class="aa-row__title">${escapeHtml(musicTitleOf(it))}${other && normKey(other) !== normKey(name) ? ` <span class="muted">${escapeHtml(other)}</span>` : ''}</span>
            <span class="aa-row__time">${it.duration ? formatDuration(it.duration) : ''}</span><button class="icon-btn aa-row__more" title="More" aria-label="More about ${escapeHtml(musicTitleOf(it))}">${icon('more-h', 15)}</button></div>`;
    }

    /** Draws the page of `artist:<name>`; false when the library has no song of it. */
    function artist(key) {
        const name = artistText(key.slice(7));
        const all = songsOf(name);
        const items = shown(all);
        if (!items.length) return false;
        const copies = all.filter(i => !items.includes(i));
        const albums = albumsOf(items);
        const songs = albums.flatMap(a => a.items);
        if (!folded.has(key)) folded.set(key, new Set());
        const shut = folded.get(key);
        const named = albums.filter(a => !a.loose).length;
        const view = el('view');
        let i = 0;
        view.innerHTML = `<div class="aa-head"><div class="aa-head__pic">${Tracks.coverHtml(key, items, name, false)}</div>
                <div class="hdr-text"><span class="hdr-kind">Artist</span><div class="row"><h2 class="aa-head__name">${escapeHtml(name)}</h2>${copiesCue(copies)}</div>
                    <p class="muted">${[named ? count(named, 'album') : '', count(songs.length, 'song'), total(songs)].filter(Boolean).join(' · ')}</p>
                    <div class="hdr-buttons"><button class="btn btn-primary" data-a="play">${icon('play', 14)} Play All</button>
                        <button class="btn" data-a="shuffle">${icon('shuffle', 14)} Shuffle</button>
                        <button class="btn" data-a="fold"></button>
                        <button class="btn" data-a="list" title="All the songs in one list, with columns to sort">${icon('list', 14)} Song list</button></div></div></div>
            ${albums.map((a, k) => `<section class="aa-album${shut.has(a.key) ? ' is-shut' : ''}" data-k="${k}" style="--rows:${a.items.length}">
                <button class="aa-album__cover" title="${a.loose ? 'Play' : 'Open the album'}" aria-label="${a.loose ? 'Play' : 'Open'} ${escapeHtml(a.name)}">${a.loose ? Tracks.coverHtml(key, items, name, false) : Tracks.coverHtml(null, a.items, a.name, false)}</button>
                <div class="aa-album__body"><div class="aa-album__top"><button class="aa-album__title" aria-expanded="${!shut.has(a.key)}"><span>${escapeHtml(a.name)}</span>${icon('chevron-down', 16)}</button>
                    <button class="icon-btn aa-album__play" title="Play" aria-label="Play ${escapeHtml(a.name)}">${icon('play', 16)}</button></div>
                    <div class="aa-album__meta">${[a.year, count(a.items.length, 'song'), total(a.items)].filter(Boolean).join(' · ')}</div>
                    <div class="aa-album__songs">${a.items.map(it => rowHtml(it, i++, name)).join('')}</div></div></section>`).join('')}`;
        mark(window.getCurrentAudioItem && getCurrentAudioItem());
        wireCue(view, copies, name);

        const foldBtn = view.querySelector('[data-a="fold"]');
        const foldText = () => { foldBtn.textContent = shut.size >= albums.length ? 'Open all' : 'Fold all'; };
        foldText();
        const fold = (sec, on) => {
            const a = albums[+sec.dataset.k];
            sec.classList.toggle('is-shut', on);
            sec.querySelector('.aa-album__title').setAttribute('aria-expanded', String(!on));
            if (on) shut.add(a.key); else shut.delete(a.key);
            foldText();
        };
        const play = (it, list = songs) => window.playAudio(it, list, list.indexOf(it));
        const actions = {
            play: () => play(songs[0]),
            shuffle: () => { if (!window.getAudioPlaylist().isShuffle) el('audio-bar-shuffle').click(); play(songs[Math.floor(Math.random() * songs.length)]); },
            fold: () => { const on = shut.size < albums.length; view.querySelectorAll('.aa-album').forEach(s => fold(s, on)); },
            list: () => App.open(`artist-songs:${name}`),
        };
        // one listener for the whole page: an artist can have hundreds of songs
        const root = view.firstElementChild.parentNode;
        const onClick = (e) => {
            const act = e.target.closest('[data-a]');
            if (act) { actions[act.dataset.a](); return; }
            const sec = e.target.closest('.aa-album');
            if (!sec) return;
            const a = albums[+sec.dataset.k];
            const more = e.target.closest('.aa-row__more');
            if (more) { e.stopPropagation(); Tracks.showSongMenu(songs[+more.parentNode.dataset.i], songs, e); }
            else if (e.target.closest('.aa-album__play')) play(a.items[0]);
            else if (e.target.closest('.aa-album__cover')) { if (a.loose) play(a.items[0]); else App.open(`album:${albumKeyOf(a.items[0])}`); }
            else if (e.target.closest('.aa-album__top, .aa-album__meta')) fold(sec, !sec.classList.contains('is-shut'));
        };
        const onDouble = (e) => {
            const row = e.target.closest('.aa-row');
            if (row && !e.target.closest('button')) play(songs[+row.dataset.i]);
        };
        const onMenu = (e) => {
            const row = e.target.closest('.aa-row');
            if (row) { Tracks.showSongMenu(songs[+row.dataset.i], songs, e); return; }
            const sec = e.target.closest('.aa-album');
            if (!sec) return;
            const a = albums[+sec.dataset.k];
            if (!a.loose) Tracks.showGroupMenu(e, { kind: 'album', key: `album:${albumKeyOf(a.items[0])}`, name: a.name, songs: a.items });
        };
        const box = document.createElement('div');
        box.className = 'aa-page';
        box.append(...root.childNodes);
        root.appendChild(box);
        box.addEventListener('click', onClick);
        box.addEventListener('dblclick', onDouble);
        box.addEventListener('contextmenu', onMenu);
        return true;
    }
    /** The song playing is lit on the artist page too. */
    function mark(item) {
        const p = item && String(item.path).replace(/\//g, '\\').toLowerCase();
        document.querySelectorAll('.aa-row').forEach(r => r.classList.toggle('is-current', r.dataset.path === p));
    }
    /** Shows a song on the artist page: its album opened, scrolled to. */
    function reveal(item) {
        const row = document.querySelector(`.aa-row[data-path="${CSS.escape(String(item.path).replace(/\//g, '\\').toLowerCase())}"]`);
        if (!row) return false;
        const sec = row.closest('.aa-album');
        if (sec.classList.contains('is-shut')) sec.querySelector('.aa-album__title').click();
        row.scrollIntoView({ block: 'center' });
        return true;
    }
    window.addEventListener('vault-music-track', (e) => mark(e.detail && e.detail.item));

    window.Albums = { shown, copiesCue, wireCue, open, complete, releaseSpec, load, forget, isRequested, artist, songsOf, reveal };
})();
