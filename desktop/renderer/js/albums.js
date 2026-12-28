/* Albums opened whole (michael, Thu 24 Dec 2026). The artist page is js/artist-page.js.

   An album: one not in the library (key `rel:<MusicBrainz id>`, from a release card) or one of the library's
   (`album:<artist|album>`). It opens at once with what is known (cover, title, the songs here); its whole song list
   comes from POST /api/v1/album-tracks and takes its place when it arrives: owned songs play, the others are greyed out
   with Request. Drawn by the track list (js/tracks.js). */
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
        return { key, name: r.title, kind: r.type || 'Album', by: r.artist, year: r.date, items: [], missing: [], ordered: true, cover: r.cover_file && !window.vm.isWeb ? fileUrl(r.cover_file) : r.cover,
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

    window.Albums = { shown, copiesCue, wireCue, open, complete, releaseSpec, load, forget, isRequested, request };
})();
