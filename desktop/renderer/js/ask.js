/* The Ask bar and the radio (vault-raggae docs/PLAN-20261122-SEMANTIC-FEATURES.md section 6).

   Ask: a sentence instead of a query. js/ask-query.js says what it is after; two parts answer, each shown when it is
   ready (the lyrics in under a second; the sound model takes ~40 s the first time it starts):
     By lyrics  GET /api/v1/search/goes    library songs that hold the line, and songs of the whole lyrics reference
                                           (those not here are greyed out, with Request)
     By sound   GET /api/v1/search/songs   library songs whose sound is nearest the words (CLaMP 3)
   The sidebar's search keeps its own language (filters, like:, l:); this is the plain-words way in.

   Radio: GET /api/v1/radio/<vw_id>, a queue of songs like one. The list's key is `gen:radio:<vw_id>`: the history
   counts it as generated content, so a skip in it counts in the taste profile. Near its end it goes on from the
   song playing. */
(function () {
    const EXAMPLES = ['sad piano with rain', 'a song about leaving home', 'the song that goes hello darkness my old friend', 'upbeat 80s synth, female voice'];
    const SHOWN = 25;
    let last = null;             // { q, ask, parts: { sound, lyrics } }: Back shows the same answers
    let seq = 0;
    let asking = null;           // the question on its way (an AbortController): leaving the page drops it
    function cancel() { if (asking) asking.abort(); asking = null; }

    /** The bar itself: on Listen Now and at the top of the Ask view. */
    function bar(value = '') {
        const f = document.createElement('form');
        f.className = 'ask-bar';
        f.innerHTML = `<span class="ask-bar__icon">${icon('wand', 18)}</span>
            <input class="ask-bar__input" type="search" enterkeyhint="search" autocomplete="off" aria-label="Ask for a song"
                placeholder="Describe a song, or a line of it: “sad piano with rain”, “the song that goes…”" value="${escapeHtml(value)}">
            <button class="btn btn-primary" type="submit">Ask</button>`;
        f.addEventListener('submit', (e) => {
            e.preventDefault();
            const q = f.querySelector('input').value.trim();
            if (q) App.go('ask', { q });
        });
        return f;
    }

    const songOf = (r) => (r.vw_id && LIB.byVw.get(r.vw_id)) || (r.title && LIB.byArtistTitle.get(`${normKey(r.artist)}|${normKey(r.title)}`)) || null;

    /** Rows { item, line } of the library first come first, a song once; those not here as missing songs. */
    function lyricsRows(d) {
        const seen = new Set();
        const rows = [];
        const add = (item, line) => {
            const k = `${normKey(item.artist)}|${normKey(item.missing ? item.title : musicTitleOf(item))}`;
            if (seen.has(k)) return;
            seen.add(k);
            rows.push({ item, line });
        };
        const lib = (d.library || []).map(h => ({ h, item: LIB.byVw.get(h.vw_id) })).filter(x => x.item);
        lib.filter(x => x.h.exact).forEach(x => add(x.item, x.h.line));
        // the reference holds millions of songs, most of them not here: those here come before the others
        const cat = (d.catalog || []).map(h => ({ h, item: songOf(h) }));
        for (const { h, item } of [...cat.filter(x => x.item), ...cat.filter(x => !x.item)]) {
            add(item || { title: h.title, artist: h.artist, album: h.album, duration: h.duration, recording_mbid: h.recording_mbid,
                missing: true, path: `missing:${h.recording_mbid || `${h.artist}|${h.title}`}` }, h.line);
        }
        lib.filter(x => !x.h.exact).forEach(x => add(x.item, x.h.line));      // every word somewhere in the song: a weak match
        return rows;
    }

    function rowsHtml(rows) {
        return rows.map(({ item, line }, i) => {
            const art = item.missing ? null : artOfItem(item);
            return `<div class="ask-row${item.missing ? ' is-missing' : ''}" data-i="${i}">
                <button class="ask-row__art" title="${item.missing ? 'Request this song' : 'Play'}" aria-label="${item.missing ? 'Request' : 'Play'} ${escapeHtml(item.title || '')}">
                    ${art ? `<img src="${escapeHtml(art)}" alt="" loading="lazy">` : ''}<span>${icon(item.missing ? 'download' : 'play', 16)}</span></button>
                <div class="ask-row__text"><div class="ask-row__title">${escapeHtml(item.missing ? item.title : musicTitleOf(item))}</div>
                    <div class="muted">${[artistLinks(item.artist), item.missing ? escapeHtml(item.album || '') : albumLink(item)].filter(Boolean).join(' · ')}</div>
                    ${line ? `<div class="ask-row__line">“${escapeHtml(line)}”</div>` : ''}</div>
                <span class="muted mono">${item.duration ? formatDuration(item.duration) : ''}</span>
                <button class="icon-btn ask-row__more" title="More" aria-label="More">${icon('more-h', 16)}</button></div>`;
        }).join('');
    }

    /** One part of the answer: its title, Play, and its rows; `state`: { rows } | { error } | null (on its way). */
    function section(id, title, hint, state) {
        const box = el(id);
        if (!box) return;
        const rows = (state && state.rows) || [];
        const playable = rows.map(r => r.item).filter(i => !i.missing);
        box.innerHTML = `<h2 class="section-title">${escapeHtml(title)}${playable.length ? ` <button class="btn btn-sm" data-a="play">${icon('play', 12)} Play</button>` : ''}
            <small>${!state ? escapeHtml(hint) : state.error ? '' : rows.length ? `${playable.length} of ${rows.length} in the library` : 'nothing found'}</small></h2>
            ${state && state.error ? `<div class="muted">No answer: ${escapeHtml(state.error)}</div>` : ''}
            <div class="ask-rows">${rowsHtml(rows)}</div>`;
        const play = (item) => window.playAudio(item, playable, Math.max(0, playable.indexOf(item)), 'search');
        const all = box.querySelector('[data-a="play"]');
        if (all) all.onclick = () => play(playable[0]);
        box.querySelectorAll('.ask-row').forEach(r => {
            const { item } = rows[+r.dataset.i];
            const act = () => (item.missing ? Tracks.requestTrack(item) : play(item));
            r.querySelector('.ask-row__art').addEventListener('click', act);
            r.addEventListener('dblclick', (e) => { if (!item.missing && !e.target.closest('button')) act(); });
            r.addEventListener('contextmenu', (e) => { e.preventDefault(); Tracks.showSongMenu(item, playable, e); });
            r.querySelector('.ask-row__more').addEventListener('click', (e) => { e.stopPropagation(); Tracks.showSongMenu(item, playable, e); });
        });
    }

    const PARTS = {
        lyrics: { title: { lyrics: 'It goes like that', about: 'Songs about it', sound: 'In the lyrics' }, hint: 'reading the lyrics…',
            load: (words, signal) => api(`/api/v1/search/goes?${new URLSearchParams({ q: words, k: '50' })}`, { timeout: 45000, signal }), rows: lyricsRows },
        sound: { title: { about: 'Sounds like it', sound: 'Sounds like that' }, hint: 'listening… (the sound model may take ~40 s to start)',
            load: (words, signal) => api(`/api/v1/search/songs?${new URLSearchParams({ q: words, k: String(SHOWN * 2) })}`, { timeout: 130000, signal }),
            rows: (d) => (d.hits || []).map(h => ({ item: LIB.byVw.get(h.vw_id) })).filter(r => r.item) },
    };
    const ORDER = { lyrics: ['lyrics'], about: ['lyrics', 'sound'], sound: ['sound', 'lyrics'] };

    Views.ask = function (params = {}) {
        const view = el('view');
        const q = String(params.q || (last && last.q) || '').trim();
        view.innerHTML = '<h1 class="view-title">Ask</h1>';
        view.appendChild(bar(q));
        if (!q) {
            const chips = document.createElement('div');
            chips.className = 'chips';
            chips.innerHTML = EXAMPLES.map(x => `<button class="chip" type="button">${escapeHtml(x)}</button>`).join('');
            chips.addEventListener('click', (e) => { const b = e.target.closest('.chip'); if (b) App.go('ask', { q: b.textContent }); });
            view.appendChild(chips);
            view.querySelector('input').focus();
            return;
        }
        if (!last || last.q !== q) last = { q, ask: AskQuery.parse(q), parts: {} };
        const now = last;
        for (const [k, p] of Object.entries(now.parts)) if (p.error) delete now.parts[k];       // asked again
        const mine = ++seq;
        cancel();
        const ctl = asking = new AbortController();
        for (const part of ORDER[now.ask.intent] || []) {
            const P = PARTS[part];
            const box = document.createElement('section');
            box.id = `ask-${part}`;
            view.appendChild(box);
            const show = () => {
                const p = now.parts[part];             // the answer is kept as it came: the library may load (or change) after it
                if (mine === seq) section(`ask-${part}`, P.title[now.ask.intent], P.hint, p && p.data ? { rows: P.rows(p.data).slice(0, SHOWN) } : p);
            };
            show();
            if (now.parts[part] && now.parts[part].data) continue;
            P.load(now.ask.words, ctl.signal)
                .then(data => { now.parts[part] = { data }; }, err => { if (!ctl.signal.aborted) now.parts[part] = { error: err.message }; })
                .then(show);
        }
    };

    // ── Radio ──
    const isRadio = (key) => String(key || '').startsWith('gen:radio:');
    const keyOf = (it) => `${normKey(it.artist)}|${normKey(musicTitleOf(it))}`;
    let station = null;          // { key, name, heard: Set of song keys, busy }

    async function more(seed, k = 50) {
        const d = await api(`/api/v1/radio/${encodeURIComponent(seed.vw_id)}?k=${k}`, { timeout: 45000 });
        const out = [];
        for (const t of d.tracks || []) {
            const it = LIB.byVw.get(t.vw_id);
            if (!it || station.heard.has(keyOf(it))) continue;
            if (window.NotForMe && ['song', 'album', 'artist'].some(x => NotForMe.has(it, x))) continue;
            station.heard.add(keyOf(it));
            out.push(it);
        }
        return out;
    }
    /** The radio's list, for the player's title link and Back. */
    function listed(items) {
        LIB.dynamic.set(station.key, { name: station.name, kind: 'Radio · songs that sound like it, by your taste', nav: 'ask', raw: items.map(it => ({ vw_id: it.vw_id, path: it.path })) });
    }

    async function start(item) {
        if (!item || !item.vw_id) { showToast('This song has no sound vector yet', 'error'); return; }
        const mine = { key: `gen:radio:${item.vw_id}`, name: `${musicTitleOf(item)} Radio`, heard: new Set([keyOf(item)]), busy: true };
        const before = station;
        station = mine;
        try {
            const items = await more(item);
            if (station !== mine) return;                    // another radio was started meanwhile
            if (!items.length) throw new Error('nothing close enough in the library');
            mine.items = [item, ...items];
            listed(mine.items);
            const playing = Player.current();
            if (!(playing === item && window.getAudioPlaylist().isPlaying && Player.continueWith(items, mine.key))) window.playAudio(item, mine.items, 0, mine.key);
            showToast(`${mine.name}: ${items.length} songs`);
        } catch (e) {
            if (station === mine) station = before;
            showToast(`Radio: ${e.message}`, 'error');
        } finally { mine.busy = false; }
    }

    // near the end of its list, the radio goes on from the song playing
    window.addEventListener('vault-music-track', async (e) => {
        const item = e.detail && e.detail.item;
        const s = station;
        if (!s || s.busy || !item || !item.vw_id || !isRadio(Player.contextKey()) || Player.contextKey() !== s.key || Player.upcoming(5).length >= 5) return;
        s.busy = true;
        try {
            const items = await more(item, 100);          // many of its neighbours have been heard already
            if (items.length && station === s && Player.contextKey() === s.key) { s.items.push(...items); listed(s.items); Player.append(items); }
        } catch (_) { /* the gateway is away: the list ends as any list does */ }
        s.busy = false;
    });

    window.Ask = { bar, cancel };
    window.Radio = { start };
})();
