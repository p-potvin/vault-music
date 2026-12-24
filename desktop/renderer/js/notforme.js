/* "Not for me" (vault-raggae docs/PLAN-20261201-DYNAMIC-PAGES.md, operator Tue 01 Dec 2026).
   A song, an album or an artist marked so is left out of the generated pages (For You, Discover, New Releases,
   generated playlists) until one of its songs is played again; search, the library and your own playlists are not
   affected. Marks are history events (not_for_me / not_for_me_clear, with a target); vault-raggae keeps them and
   says which library songs they hide (GET /api/v1/taste/not-for-me).

   The skip prompt: a discreet "Not for me?" link beside the Next button, only after a skip inside generated content,
   at most once per 30 min, gone after ~4 s; three ignored in a row turn it off for a week; a setting turns it off. */
(function () {
    const PROMPT_EVERY_MS = 30 * 60 * 1000;
    const PROMPT_SHOWN_MS = 4200;
    const SNOOZE_MS = 7 * 24 * 3600 * 1000;
    const STORE = 'vm-notforme-prompt';          // { lastAt, ignored, snoozeUntil } (a per-machine convenience)
    const GENERATED = new Set(['for_you', 'discover', 'new_releases']);

    /** Whether a list key is content we chose (For You, Discover, New Releases, a radio). */
    const isGenerated = (key) => { const k = String(key || ''); return GENERATED.has(k) || k.startsWith('gen:') || k.startsWith('taste:'); };

    let hidden = new Map();                       // vw_id -> Set of targets ('song' | 'album' | 'artist')
    let songKeys = new Set();                     // marked song keys (vw_id, artist|title): songs not in the library
    let loadedAt = 0;
    // main.js's norm: the artist|title key a song with no vw_id is sent (and marked) by
    const norm = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
    const titleKey = (i) => `${norm(i.artist)}|${norm(i.title)}`;

    async function load(force = false) {
        if (!force && Date.now() - loadedAt < 5 * 60 * 1000) return;
        try {
            const d = await api('/api/v1/taste/not-for-me', { timeout: 30000 });
            hidden = new Map(Object.entries(d.library_hidden || {}).map(([k, v]) => [k, new Set(v)]));
            songKeys = new Set(((d.marks && d.marks.song) || []).map(m => m.key));
            loadedAt = Date.now();
        } catch (_) { /* vault-raggae down: the menus show nothing marked */ }
    }

    const sameAlbum = (a, b) => albumKeyOf(a) === albumKeyOf(b);
    const artistOf = (i) => normKey(String(i.artist || '').split(/,|&| feat\.? | ft\.? | x /i)[0]);
    const sameArtist = (a, b) => artistOf(a) === artistOf(b);

    function has(item, target) {
        if (!item) return false;
        if (!item.vw_id) return target === 'song' && songKeys.has(titleKey(item));   // a recommendation not in the library
        const s = hidden.get(item.vw_id);
        return !!(s && s.has(target));
    }

    /** Marks (on = true) or lifts the mark on the item's song, album or artist. */
    function set(item, target, on, { quiet = false, match = null } = {}) {
        if (!item || !window.logListeningEvent) return;
        window.logListeningEvent(on ? 'not_for_me' : 'not_for_me_clear', item, { target });
        if (!item.vw_id && target === 'song') { if (on) songKeys.add(titleKey(item)); else songKeys.delete(titleKey(item)); }
        // shown at once; the server's answer replaces this guess a few seconds later
        match = match || (target === 'song' ? (i) => i === item : target === 'album' ? (i) => sameAlbum(i, item) : (i) => sameArtist(i, item));
        for (const i of (LIB.items || []).filter(i => i.vw_id && match(i))) {
            const s = hidden.get(i.vw_id) || new Set();
            if (on) s.add(target); else s.delete(target);
            if (s.size) hidden.set(i.vw_id, s); else hidden.delete(i.vw_id);
        }
        window.dispatchEvent(new CustomEvent('vault-music-notforme'));       // the taste rows kept are drawn again
        // a list we made (radio, a taste section) that is playing drops it at once
        if (on && window.Player && Player.dropFromList && isGenerated(Player.contextKey())) {
            Player.dropFromList((i) => match(i) || has(i, target));
        }
        if (!quiet) {
            const what = target === 'song' ? `"${musicTitleOf(item)}"` : target === 'album' ? `the album "${item.album || '?'}"` : `${item.artist || 'this artist'}`;
            showToast(on ? `Not for me: ${what} stays out of your generated pages until you play it again` : `${what} can show up in your generated pages again`);
        }
        setTimeout(() => load(true), 4000);
    }

    /** The song menu's "Not for me" submenu: this song, its album, its artist (ticked when marked). */
    function submenu(item) {
        const entry = (target, label) => {
            const on = has(item, target);
            return { label, check: on, onClick: () => set(item, target, !on) };
        };
        const out = [entry('song', 'This song')];
        if (item.album) out.push(entry('album', `The album "${item.album}"`));
        if (item.artist) out.push(entry('artist', `The artist ${item.artist}`));
        out.push('sep', { none: 'Hidden from For You, Discover and New Releases only; a play lifts it' });
        return out;
    }

    /** One menu entry for an album or artist card. An artist card groups by album artist (views.js): a song whose
     *  own first artist is the card's stands for it (the server marks by that song's artist), and the card's songs are
     *  shown as marked at once. */
    function groupEntry(items, target, groupName) {
        const songs = (items || []).filter(i => i && !i.missing);
        if (!songs.length) return null;
        const g = normKey(groupName || '');
        const rep = (target === 'artist' && g && songs.find(i => artistOf(i) === g)) || songs[0];
        const inGroup = target === 'artist' && g ? (i) => normKey(i.album_artist || i.artist) === g : null;
        const on = songs.some(i => has(i, target));
        return { label: on ? 'Not for me (undo)' : 'Not for me', icon: 'eye-off', check: on,
            onClick: () => set(rep, target, !on, { match: inGroup || undefined }) };
    }

    // ── the skip prompt ──
    function promptState() {
        try { return JSON.parse(localStorage.getItem(STORE) || '{}') || {}; } catch (_) { return {}; }
    }
    function savePrompt(s) {
        try { localStorage.setItem(STORE, JSON.stringify(s)); } catch (_) { /* not kept: fine */ }
    }
    let promptEl = null;
    let promptTimer = null;

    /** After a skip: maybe offer "Not for me?" by the Next button. */
    function maybePrompt(item, contextKey) {
        if (!item || item.missing || !isGenerated(contextKey)) return;
        if (window.SETTINGS && SETTINGS.notForMePrompt === false) return;
        const s = promptState();
        const now = Date.now();
        if ((s.snoozeUntil || 0) > now || now - (s.lastAt || 0) < PROMPT_EVERY_MS) return;
        const next = document.getElementById('audio-bar-next');
        if (!next) return;
        hidePrompt(true);
        s.lastAt = now;
        savePrompt(s);
        promptEl = document.createElement('button');
        promptEl.className = 'nfm-prompt';
        promptEl.type = 'button';
        promptEl.textContent = 'Not for me?';
        promptEl.title = `Keep "${musicTitleOf(item)}" out of your generated pages (a play lifts it)`;
        const r = next.getBoundingClientRect();
        promptEl.style.left = `${Math.round(r.left + r.width / 2)}px`;
        promptEl.style.top = `${Math.round(r.bottom + 2)}px`;
        promptEl.addEventListener('click', () => {
            set(item, 'song', true);
            const st = promptState();
            st.ignored = 0;
            savePrompt(st);
            hidePrompt(false);
        });
        document.body.appendChild(promptEl);
        requestAnimationFrame(() => promptEl && promptEl.classList.add('is-shown'));
        promptTimer = setTimeout(() => hidePrompt(true), PROMPT_SHOWN_MS);
    }
    function hidePrompt(ignored) {
        clearTimeout(promptTimer);
        if (!promptEl) return;
        const el = promptEl;
        promptEl = null;
        if (ignored) {
            const s = promptState();
            s.ignored = (s.ignored || 0) + 1;
            if (s.ignored >= 3) { s.ignored = 0; s.snoozeUntil = Date.now() + SNOOZE_MS; }
            savePrompt(s);
        }
        el.classList.remove('is-shown');
        setTimeout(() => el.remove(), 400);
    }

    window.NotForMe = { isGenerated, load, has, set, submenu, groupEntry, maybePrompt };
    // after app.js has read the settings (the server address); then every 5 min at most, when a menu opens
    window.addEventListener('load', () => setTimeout(() => load(true), 3000));
    document.addEventListener('contextmenu', () => { load(); }, true);
})();
