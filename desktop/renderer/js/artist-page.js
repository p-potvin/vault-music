/* An artist's page (`artist:<name>`): what the catalog has of them, with the library laid over it (michael, Mon 28 Dec 2026).
   Every album, EP and single once (src/services/artist-catalog.js), newest first. One that is here shows its songs, its
   plays and when it came; one that is not is greyed out, with Request. An album's editions are buttons on it: those here
   switch its songs, the others open the edition. What the catalog does not know stays on the page too. Until the
   catalog answers, or when it does not, the page is the library's alone. */
(function () {
    const FEW = 12;                      // singles and such not here: shown before "Show all"
    const FRESH_MS = 60 * 60 * 1000;
    const catalogs = new Map();          // name -> { at, data | error }
    const asking = new Set();
    const folded = new Map();            // page key -> Map(entry -> folded or not), for this session
    const editions = new Map();          // entry -> the edition shown, for this session
    const whole = new Set();             // page key|section shown whole

    const count = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
    const total = (items) => {
        const m = Math.round(items.reduce((s, i) => s + (i.duration || 0), 0) / 60);
        return m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`;
    };
    const pathKey = (item) => String(item.path || '').replace(/\//g, '\\').toLowerCase();
    const day = (t) => new Date(t > 1e12 ? t : t * 1000).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
    const isUnknown = (album) => !album || /^unknown album$/i.test(album);
    /** The album an edition is of: "X (Deluxe)", "X - Deluxe" and "X Deluxe Edition" are of "X". */
    const baseOf = (title) => normKey(String(title).replace(/\s+-\s+(?:single|ep)$/i, '').replace(/\s+(?:[-–—:]\s+)?(?:(?:super |the )?(?:deluxe|expanded|extended|bonus|special|anniversary|complete|platinum|collector'?s)\b.*|\d{4} remaster(?:ed)?)$/i, '')) || normKey(title);
    /** Apple Music's "X - Single" and "X - EP". */
    const kindOf = (title) => (/\s-\s+single$/i.test(title) ? 'single' : /\s-\s+ep$/i.test(title) ? 'ep' : null);
    const nameOf = (key) => artistText(key.slice(7));

    /** Is `credit` this artist: 'all' (the credit is them), 'one' (one of several), or null. */
    function matcher(name) {
        const k = normKey(name) || name.toLowerCase();
        const keyOf = (n) => normKey(n) || String(n).toLowerCase();
        const seen = new Map();
        return (credit) => {
            if (!credit) return null;
            if (!seen.has(credit)) {
                const list = artistsOf(credit).map(keyOf);
                seen.set(credit, keyOf(artistText(credit)) === k ? 'all' : list.includes(k) ? (list[0] === k ? 'first' : 'one') : null);
            }
            return seen.get(credit);
        };
    }

    /** The artist's songs, those they are only a guest on included; the user's own, else what is here. */
    function songsOf(name) {
        const is = matcher(artistText(name));
        const of = (list) => list.filter(i => is(i.album_artist) || is(i.artist));
        const own = of(LIB.items);
        return own.length ? own : of([...LIB.here.values()]);
    }

    /** The page's sections, from the library's songs (`items`) and the catalog's `groups`. */
    function sectionsOf(name, items, groups) {
        const is = matcher(name);
        const albums = new Map();
        const loose = [];
        for (const it of items) {
            if (isUnknown(it.album)) { loose.push(it); continue; }
            const k = albumNameKey(it.album) || it.album.toLowerCase();
            if (!albums.has(k)) albums.set(k, { key: k, title: it.album, items: [], year: null, theirs: false });
            const a = albums.get(k);
            a.items.push(it);
            if (it.year && (!a.year || it.year < a.year)) a.year = it.year;
            const by = is(it.album_artist || it.artist);
            if (by === 'all' || by === 'first' || (by && it.album_artist)) a.theirs = true;
        }
        const byTrack = (a, b) => (a.disc || 0) - (b.disc || 0) || (a.track || 0) - (b.track || 0) || musicTitleOf(a).localeCompare(musicTitleOf(b));
        for (const a of albums.values()) a.items.sort(byTrack);

        // the catalog's entry of each album here: by the edition's name, else by the album's, an album before a single
        const RANK = { album: 0, ep: 1, single: 2 };
        const best = (a, b) => (a.guest - b.guest) || RANK[a.kind] - RANK[b.kind] || (a.other - b.other);
        const byEdition = new Map(), byName = new Map();
        const put = (m, k, g) => { if (k && (!m.has(k) || best(g, m.get(k)) < 0)) m.set(k, g); };
        const entries = groups.map(g => ({ ...g, id: g.rg_mbid, here: [] }));
        for (const g of entries) {
            put(byName, baseOf(g.title), g);
            put(byName, `${g.kind}|${baseOf(g.title)}`, g);
            for (const e of [{ title: g.title }, ...g.editions]) put(byEdition, albumNameKey(e.title), g);
        }
        for (const a of albums.values()) {
            const g = byEdition.get(a.key) || byName.get(`${kindOf(a.title)}|${baseOf(a.title)}`) || byName.get(baseOf(a.title));
            if (g) g.here.push(a);
            else entries.push({ id: `here:${a.key}`, title: a.title, kind: kindOf(a.title) || 'album', year: a.year, date: a.year ? String(a.year) : null, guest: !a.theirs, other: false, editions: [], here: [a] });
        }
        const sections = [['album', 'Albums'], ['ep', 'EPs'], ['single', 'Singles'], ['other', 'Live, compilations and remixes'], ['guest', 'Appears on']]
            .map(([id, title]) => ({ id, title, list: [] }));
        const sectionOf = (g) => (g.guest ? 'guest' : g.other ? 'other' : g.kind);
        for (const g of entries) sections.find(s => s.id === sectionOf(g)).list.push(g);
        for (const s of sections) s.list.sort((a, b) => String(b.date || b.year || '').localeCompare(String(a.date || a.year || '')) || a.title.localeCompare(b.title));
        loose.sort((a, b) => musicTitleOf(a).localeCompare(musicTitleOf(b)));
        if (loose.length) sections.push({ id: 'loose', title: '', list: [{ id: 'loose', title: 'Other songs', kind: 'loose', editions: [], here: [{ key: '', title: 'Other songs', items: loose }] }] });
        return sections.filter(s => s.list.length);
    }

    const releaseOf = (g, e = null) => ({ rg_mbid: g.rg_mbid, ...(e ? { release_mbid: e.release_mbid } : {}), title: e ? e.title : g.title, artist: g.artist,
        type: { album: 'Album', ep: 'EP', single: 'Single' }[g.kind], date: String((e && e.date) || g.date || g.year || '').slice(0, 4), cover: `https://coverartarchive.org/release-group/${g.rg_mbid}/front-250` });

    /** The edition whose songs are shown: the one picked, else the one with most of the user's songs. */
    function editionShown(g) {
        const own = (a) => a.items.filter(i => !notMine(i)).length;
        return g.here.find(a => a.key === editions.get(g.id)) || [...g.here].sort((a, b) => own(b) - own(a) || b.items.length - a.items.length)[0];
    }

    function rowHtml(it, i, name) {
        const others = artistsOf(it.artist).filter(a => normKey(a) !== normKey(name));
        return `<div class="aa-row${notMine(it) ? ' is-catalog' : ''}" data-i="${i}" data-path="${escapeHtml(pathKey(it))}">
            <span class="aa-row__n">${it.track || ''}</span><span class="aa-row__title">${escapeHtml(musicTitleOf(it))}${others.length ? ` <span class="muted">${artistLinks(others)}</span>` : ''}</span>
            <span class="aa-row__plays"${it.plays ? ` title="${count(it.plays, 'play')}"` : ''}>${it.plays || ''}</span>
            <span class="aa-row__time">${it.duration ? formatDuration(it.duration) : ''}</span><button class="icon-btn aa-row__more" title="More" aria-label="More about ${escapeHtml(musicTitleOf(it))}">${icon('more-h', 15)}</button></div>`;
    }

    /** What the library adds to an entry: how much of it is here, its plays, when it came. */
    function metaHtml(g, a) {
        const e = g.editions.find(x => albumNameKey(x.title) === (a ? a.key : albumNameKey(g.title))) || (g.editions.length === 1 ? g.editions[0] : null);
        const songs = e && e.songs;
        const bits = [g.year || (a && a.year)];
        if (!a) return [...bits, songs ? count(songs, 'song') : '', 'not in your library'].filter(Boolean).join(' · ');
        const plays = a.items.reduce((n, i) => n + (i.plays || 0), 0);
        const added = Math.max(...a.items.map(i => i.mtime || 0));
        bits.push(songs && songs > a.items.length ? `${a.items.length} of ${count(songs, 'song')}` : count(a.items.length, 'song'), total(a.items),
            plays ? count(plays, 'play') : '', added > 0 ? `added ${day(added)}` : '', a.items.every(notMine) ? 'not in your library yet' : '');
        return bits.filter(Boolean).join(' · ');
    }

    /** An entry's editions as buttons, when there is more than one to choose from. */
    function editionsHtml(g, now) {
        const seen = new Set(g.here.map(a => a.key));
        const more = g.editions.filter(e => { const k = albumNameKey(e.title); return !seen.has(k) && seen.add(k); });
        if (g.here.length + more.length < 2) return '';
        return `<div class="aa-editions">${g.here.map(a => `<button class="aa-edition${a === now ? ' is-on' : ''}" data-here="${escapeHtml(a.key)}" aria-pressed="${a === now}" title="In the library: ${count(a.items.length, 'song')}">${escapeHtml(a.title)}</button>`).join('')}${
            more.map(e => `<button class="aa-edition is-missing" data-release="${escapeHtml(e.release_mbid)}" title="Not in the library: open it">${escapeHtml(e.title)}${e.songs ? ` <span>${e.songs}</span>` : ''}</button>`).join('')}</div>`;
    }

    /** Draws the page. */
    function draw(key) {
        const name = nameOf(key);
        const got = catalogs.get(name) || {};
        const is = matcher(name);
        const all = LIB.known().filter(i => is(i.album_artist) || is(i.artist));
        const items = Albums.shown(all);
        const copies = all.filter(i => !items.includes(i));
        const mine = items.filter(i => !notMine(i));
        const sections = sectionsOf(name, items, (got.data && got.data.groups) || []);
        const entries = [];
        const songs = [];                    // every song on the page, in its order: a row's data-i
        if (!folded.has(key)) folded.set(key, new Map());
        const shut = folded.get(key);
        const isShut = (g) => (shut.has(g.id) ? shut.get(g.id) : g.here.every(a => a.items.every(notMine)));

        const entryHtml = (g) => {
            const n = entries.push(g) - 1;
            if (!g.here.length) {
                const r = releaseOf(g);
                const asked = Albums.isRequested(`rel:${g.rg_mbid}`);
                return `<section class="aa-album is-shut is-missing" data-n="${n}" style="--rows:0">
                    <button class="aa-album__cover" title="Open the album" aria-label="Open ${escapeHtml(g.title)}"><img src="${escapeHtml(r.cover)}" alt="" loading="lazy" data-fail="remove"></button>
                    <div class="aa-album__body"><div class="aa-album__top"><button class="aa-album__title"><span>${escapeHtml(g.title)}</span></button>
                        <button class="btn btn-sm aa-album__request"${asked ? ' disabled' : ''}>${icon('download', 13)} ${asked ? 'Requested' : 'Request'}</button></div>
                        <div class="aa-album__meta">${metaHtml(g, null)}</div>${editionsHtml(g, null)}</div></section>`;
            }
            const a = editionShown(g);
            const from = songs.length;
            songs.push(...a.items);
            const loose = g.kind === 'loose';
            const cover = loose ? Tracks.coverHtml(key, a.items, name, false) : Tracks.coverHtml(null, a.items, a.title, false);
            return `<section class="aa-album${isShut(g) ? ' is-shut' : ''}" data-n="${n}" style="--rows:${a.items.length}">
                <button class="aa-album__cover" title="${loose ? 'Play' : 'Open the album'}" aria-label="${loose ? 'Play' : 'Open'} ${escapeHtml(a.title)}">${cover}</button>
                <div class="aa-album__body"><div class="aa-album__top"><button class="aa-album__title" aria-expanded="${!isShut(g)}"><span>${escapeHtml(a.title)}</span>${icon('chevron-down', 16)}</button>
                    <button class="icon-btn aa-album__play" title="Play" aria-label="Play ${escapeHtml(a.title)}">${icon('play', 16)}</button></div>
                    <div class="aa-album__meta">${metaHtml(g, a)}</div>${editionsHtml(g, a)}
                    <div class="aa-album__songs">${a.items.map((it, i) => rowHtml(it, from + i, name)).join('')}</div></div></section>`;
        };
        const cards = [];
        const sectionHtml = (s) => {
            const long = s.id !== 'album' && s.id !== 'ep' && s.id !== 'loose';
            const here = long ? s.list.filter(g => g.here.length) : s.list;
            const not = long ? s.list.filter(g => !g.here.length) : [];
            const open = whole.has(`${key}|${s.id}`);
            const some = open ? not : not.slice(0, FEW);
            if (some.length) cards.push([s.id, some]);
            return `${s.title ? `<h3 class="aa-section">${s.title} <small>${s.list.length}</small></h3>` : ''}${here.map(entryHtml).join('')}
                ${some.length ? `<div class="grid aa-cards" data-cards="${s.id}"></div>` : ''}
                ${not.length > some.length ? `<div><button class="btn btn-sm" data-all="${s.id}">Show all ${not.length} not in your library</button></div>` : ''}`;
        };
        const body = sections.map(sectionHtml).join('');
        const here = entries.filter(g => g.here.length && g.kind !== 'loose' && !g.guest).length;
        const known = got.data ? sections.filter(s => s.id !== 'guest' && s.id !== 'loose').reduce((n, s) => n + s.list.length, 0) : 0;
        const note = got.data ? (known || songs.length ? '' : `Nothing by ${name} here or in the catalog.`)
            : got.error ? 'The catalog does not answer: this is what your library has.' : 'Looking for the rest in the catalog…';

        const view = el('view');
        view.innerHTML = `<div class="aa-page"><div class="aa-head"><div class="aa-head__pic">${Tracks.coverHtml(key, items, name, false)}</div>
                <div class="hdr-text"><span class="hdr-kind">Artist</span><div class="row"><h2 class="aa-head__name">${escapeHtml(name)}</h2>${Albums.copiesCue(copies)}</div>
                    <p class="muted">${[known ? `${here} of ${count(known, 'release')} here` : '', mine.length ? count(mine.length, 'song') : '', mine.length ? total(mine) : ''].filter(Boolean).join(' · ')}</p>
                    ${note ? `<p class="muted" role="status">${escapeHtml(note)}</p>` : ''}
                    ${songs.length ? `<div class="hdr-buttons"><button class="btn btn-primary" data-a="play">${icon('play', 14)} Play All</button>
                        <button class="btn" data-a="shuffle">${icon('shuffle', 14)} Shuffle</button>
                        <button class="btn" data-a="fold"></button>
                        <button class="btn" data-a="list" title="All the songs in one list, with columns to sort">${icon('list', 14)} Song list</button></div>` : ''}</div></div>
            ${body}</div>`;
        const page = view.firstElementChild;
        for (const [id, list] of cards) {
            const box = page.querySelector(`[data-cards="${id}"]`);
            for (const g of list) box.appendChild(Views.releaseCard(releaseOf(g), { context: 'artist' }));
        }
        mark(window.getCurrentAudioItem && getCurrentAudioItem());
        Albums.wireCue(view, copies, name);

        const list = mine.length ? songs.filter(i => !notMine(i)) : songs;           // Play All: the user's own, when there are some
        const sec = (n) => page.querySelector(`.aa-album[data-n="${n}"]`);
        const withSongs = entries.map((g, n) => [g, n]).filter(([g]) => g.here.length);
        const foldBtn = page.querySelector('[data-a="fold"]');
        const allShut = () => withSongs.every(([g]) => isShut(g));
        const foldText = () => { if (foldBtn) foldBtn.textContent = allShut() ? 'Open all' : 'Fold all'; };
        foldText();
        const fold = (g, n, on) => {
            shut.set(g.id, on);
            sec(n).classList.toggle('is-shut', on);
            sec(n).querySelector('.aa-album__title').setAttribute('aria-expanded', String(!on));
        };
        const play = (it, from = songs) => window.playAudio(it, from, from.indexOf(it));
        const actions = {
            play: () => play(list[0], list),
            shuffle: () => { if (!window.getAudioPlaylist().isShuffle) el('audio-bar-shuffle').click(); play(list[Math.floor(Math.random() * list.length)], list); },
            fold: () => { const on = !allShut(); withSongs.forEach(([g, n]) => fold(g, n, on)); foldText(); },
            list: () => App.open(`artist-songs:${name}`),
        };
        const openEntry = (g) => { if (g.here.length) App.open(`album:${albumKeyOf(editionShown(g).items[0])}`); else Albums.open(releaseOf(g)); };

        // one listener for the whole page: an artist can have hundreds of songs
        page.addEventListener('click', async (e) => {
            const act = e.target.closest('[data-a]');
            if (act) { actions[act.dataset.a](); return; }
            const more = e.target.closest('[data-all]');
            if (more) { whole.add(`${key}|${more.dataset.all}`); redraw(key); return; }
            const box = e.target.closest('.aa-album');
            if (!box) return;
            const n = +box.dataset.n;
            const g = entries[n];
            const edition = e.target.closest('.aa-edition');
            const dots = e.target.closest('.aa-row__more');
            if (dots) { e.stopPropagation(); Tracks.showSongMenu(songs[+dots.parentNode.dataset.i], songs, e); }
            else if (edition && edition.dataset.here !== undefined) { editions.set(g.id, edition.dataset.here); shut.set(g.id, false); redraw(key); }
            else if (edition) Albums.open(releaseOf(g, g.editions.find(x => x.release_mbid === edition.dataset.release)));
            else if (e.target.closest('.aa-album__request')) {
                const b = e.target.closest('button');
                b.disabled = true;
                const done = await Albums.request(`rel:${g.rg_mbid}`, { artist: g.artist, album: g.title, mbid: g.rg_mbid });
                if (done) b.innerHTML = `${icon('download', 13)} Requested`; else b.disabled = false;
            }
            else if (e.target.closest('.aa-album__play')) play(editionShown(g).items[0]);
            else if (e.target.closest('.aa-album__cover')) { if (g.kind === 'loose') play(g.here[0].items[0]); else openEntry(g); }
            else if (e.target.closest('.aa-album__top, .aa-album__meta')) { if (g.here.length) { fold(g, n, !isShut(g)); foldText(); } else openEntry(g); }
        });
        page.addEventListener('dblclick', (e) => {
            const row = e.target.closest('.aa-row');
            if (row && !e.target.closest('button')) play(songs[+row.dataset.i]);
        });
        page.addEventListener('contextmenu', (e) => {
            const row = e.target.closest('.aa-row');
            if (row) { Tracks.showSongMenu(songs[+row.dataset.i], songs, e); return; }
            const box = e.target.closest('.aa-album');
            const g = box && entries[+box.dataset.n];
            if (!g || !g.here.length || g.kind === 'loose') return;
            const a = editionShown(g);
            Tracks.showGroupMenu(e, { kind: 'album', key: `album:${albumKeyOf(a.items[0])}`, name: a.title, songs: a.items });
        });
    }

    /** Draws it again with what is on top of the screen where it was. */
    function redraw(key) {
        const main = el('audio-main');
        const top = main.getBoundingClientRect().top;
        const seen = main.scrollTop > 0 && [...document.querySelectorAll('.aa-album')].find(s => s.getBoundingClientRect().bottom > top + 40);
        const row = seen && seen.querySelector('.aa-row');
        const mark = seen && { path: row && row.dataset.path, title: seen.querySelector('.aa-album__title span').textContent, y: seen.getBoundingClientRect().top };
        const at = main.scrollTop;
        draw(key);
        main.scrollTop = at;
        if (!mark) return;
        const again = [...document.querySelectorAll('.aa-album')].find(s => (mark.path ? s.querySelector(`.aa-row[data-path="${CSS.escape(mark.path)}"]`) : s.querySelector('.aa-album__title span').textContent === mark.title));
        if (again) main.scrollTop += again.getBoundingClientRect().top - mark.y;
    }

    /** Opens the page of `artist:<name>` and asks the catalog for the rest of it. */
    async function open(key) {
        draw(key);
        const name = nameOf(key);
        const had = catalogs.get(name);
        if (asking.has(name) || (had && Date.now() - had.at < (had.data ? FRESH_MS : 30 * 1000))) return;
        asking.add(name);
        let got;
        try { got = { data: await api(`/api/v1/artist-catalog?name=${encodeURIComponent(name)}`, { timeout: 60000 }) }; }
        catch (e) { got = had && had.data ? { data: had.data } : { error: e.message }; }
        asking.delete(name);
        catalogs.set(name, { ...got, at: Date.now() });
        if (App.currentKey() === key) redraw(key);
    }

    /** The song playing is lit here too. */
    function mark(item) {
        const p = item && pathKey(item);
        document.querySelectorAll('.aa-row').forEach(r => r.classList.toggle('is-current', r.dataset.path === p));
    }
    /** Shows a song on the page: its album opened, scrolled to. */
    function reveal(item) {
        const row = document.querySelector(`.aa-row[data-path="${CSS.escape(pathKey(item))}"]`);
        if (!row) return false;
        const box = row.closest('.aa-album');
        if (box.classList.contains('is-shut')) box.querySelector('.aa-album__title').click();
        row.scrollIntoView({ block: 'center' });
        return true;
    }
    window.addEventListener('vault-music-track', (e) => mark(e.detail && e.detail.item));

    window.ArtistPage = { open, songsOf, reveal, sectionsOf };
})();
