/* The lyrics panel (operator, Wed 02 Dec 2026): the playing song's lyrics in a right sidebar like Up Next, opened by the
   lyrics button of the player. Timestamped lyrics (LRC) follow the song: the line being sung is lit and kept in view,
   a click on a line seeks to it. Sources, best first: vault-raggae's synced lyrics (LRCLIB, by vw_id), lyrics in the
   file's tags (timestamped when they carry LRC stamps), vault-raggae's plain lyrics.

   Full screen (operator, Tue 08 Dec 2026: "more immersive, credits at the end"): the panel's expand button opens the
   lyrics over the whole window on the song's own cover, blurred and drifting, tinted with its colours. The line being
   sung fills from left to right as it goes, the lines around it fade and blur with their distance, an instrumental
   break shows three dots that fill until the voice comes back, and when the last line is sung the song's credits
   roll (GET /api/v1/tracks/:id/credits: performers, writers, producers, musicians, with their real names).
   Unsynced lyrics scroll with the song. Esc or the button closes it.

   The sidebar (operator, Tue 08 Dec 2026: "replicate it in the sidebar as well") is the same view, compact: the
   blurred cover behind, the line filling as it is sung, the others fading with their distance, the break dots and the
   credits at the end, in the 340 px panel. One renderer (makeStage) draws both. */
(function () {
    const panel = () => el('lyrics-panel');
    const norm = (p) => String(p || '').replace(/\\/g, '/').toLowerCase();
    const STAMP = /\[(\d{1,3}):(\d{1,2}(?:[.:]\d{1,3})?)\]/g;
    const GAP_S = 6;                 // a pause this long between lines shows the dots
    const LAST_LINE_S = 5;           // how long the last line is sung when nothing follows it
    // how early a line is lit and filled: 0, 50 or 100 ms (settings menu, "Lyrics timing"; 50 by default, operator
    // Tue 08 Dec 2026: "50ms is the right spot")
    const LEADS_MS = [0, 50, 100];
    const LEAD_DEFAULT_MS = 50;
    const leadS = () => {
        const ms = window.SETTINGS && SETTINGS.lyricsLeadMs;
        return (LEADS_MS.includes(ms) ? ms : LEAD_DEFAULT_MS) / 1000;
    };

    /* The move to the next line (operator, Tue 08 Dec 2026: "too instant, you lose track"): the list is put where it
       goes at once, then every line glides there from where it was (translate, not transform, which carries the
       scale), the lines below the sung one a little later each, so the eye follows the next line in. A long jump (a
       seek) just goes there. Windows' "reduce motion" is not followed here (operator, Wed 09 Dec 2026: this PC has
       animation effects off, so the lines jumped although the glide was asked for). */
    const GLIDE_MS = 700;
    const GLIDE_LAG_MS = 45;
    function glide(body, top, center) {
        top = Math.max(0, Math.min(top, body.scrollHeight - body.clientHeight));
        const delta = top - body.scrollTop;
        if (Math.abs(delta) < 1) return;
        if (Math.abs(delta) > body.clientHeight * 1.2 || !Element.prototype.animate) { body.scrollTop = top; return; }
        body.scrollTop = top;
        const view = body.getBoundingClientRect();
        for (const n of body.querySelectorAll('.lys-line')) {
            const r = n.getBoundingClientRect();
            // only what can be seen, before the move (where it is drawn from) or after it
            const seen = (off) => r.bottom + off >= view.top && r.top + off <= view.bottom;
            if (!seen(0) && !seen(delta)) continue;
            const k = +n.dataset.i;
            const lag = Number.isFinite(k) ? Math.min(8, Math.max(0, k - center)) * GLIDE_LAG_MS : 0;
            if (n._glide) n._glide.cancel();
            n._glide = n.animate([{ translate: `0 ${delta}px` }, { translate: '0 0' }],
                { duration: GLIDE_MS, delay: lag, easing: 'cubic-bezier(.25,.75,.25,1)', fill: 'backwards' });
        }
    }
    let st = { path: null, lines: [], synced: false, source: '', loading: false };
    let credits = { path: null, data: null, loading: false };

    /** LRC text -> [{ t: seconds, text }] sorted (a line may carry several stamps); [] when it has none. */
    function parseLrc(text) {
        const out = [];
        for (const raw of String(text || '').split(/\r?\n/)) {
            const stamps = [...raw.matchAll(STAMP)];
            if (!stamps.length) continue;
            const words = raw.replace(STAMP, '').trim();
            for (const m of stamps) out.push({ t: parseInt(m[1], 10) * 60 + parseFloat(m[2].replace(':', '.')), text: words });
        }
        return out.sort((a, b) => a.t - b.t);
    }
    const plainLines = (text) => String(text || '').split(/\r?\n/).map(s => s.trim()).map(text => ({ t: null, text }));

    /**
     * The lines the full screen shows: the synced ones with a break line (the dots) wherever the voice stops for
     * GAP_S or more, including before the first line. Each line knows when it ends (`end`: the next one's start, it
     * stays lit until then) and when its words end (`fillEnd`, which the fill follows): vault-raggae's aligned end
     * when it sent one (`sungEnd`, app/music/line_ends.py), otherwise the same as `end`.
     */
    function stageLines(lines, duration) {
        if (!lines.length || lines[0].t === null) return lines.map(l => ({ ...l, end: null, fillEnd: null }));
        const out = [];
        if (lines[0].t >= GAP_S) out.push({ t: 0, end: lines[0].t, text: '', gap: true });
        lines.forEach((l, i) => {
            const next = lines[i + 1];
            const end = next ? next.t : Math.min(l.t + LAST_LINE_S, duration || l.t + LAST_LINE_S);
            if (!l.text) { out.push({ t: l.t, end, text: '', gap: end - l.t >= 2 }); return; }
            // the aligned end: the fill stops where the voice does, the line stays lit until the next one
            const sung = Number.isFinite(l.sungEnd) && l.sungEnd > l.t && l.sungEnd <= end + 0.05 ? Math.min(l.sungEnd, end) : null;
            if (sung !== null) {
                if (next && next.t - sung >= GAP_S) {
                    out.push({ t: l.t, end: sung, fillEnd: sung, text: l.text, words: l.words });
                    out.push({ t: sung, end: next.t, text: '', gap: true });
                } else {
                    out.push({ t: l.t, end, fillEnd: sung, text: l.text, words: l.words });
                }
                return;
            }
            // no aligned end: it is sung for about as long as its words take (LRC gives no end), and when the voice
            // then stops for GAP_S or more before the next line, the rest is a break
            const guess = Math.min(8, Math.max(2.5, l.text.length * 0.09));
            if (next && next.t - l.t - guess >= GAP_S) {
                out.push({ t: l.t, end: l.t + guess, fillEnd: l.t + guess, text: l.text, words: l.words });
                out.push({ t: l.t + guess, end: next.t, text: '', gap: true });
            } else {
                out.push({ t: l.t, end, fillEnd: end, text: l.text, words: l.words });
            }
        });
        return out;
    }

    /**
     * vault-raggae's `line_ends` ([[start, end], ...] in the LRC's line order, end null when not aligned) onto the
     * parsed lines as `sungEnd`: by position when the starts agree, else by the nearest start (within 20 ms).
     */
    function withLineEnds(lines, ends) {
        if (!Array.isArray(ends) || !ends.length) return lines;
        const same = ends.length === lines.length && ends.every((e, i) => Array.isArray(e) && Math.abs(e[0] - lines[i].t) < 0.02);
        return lines.map((l, i) => {
            let e = same ? ends[i] : null;
            if (!same) {
                for (const x of ends) if (Array.isArray(x) && Math.abs(x[0] - l.t) < 0.02) { e = x; break; }
            }
            return e && Number.isFinite(e[1]) ? { ...l, sungEnd: e[1] } : l;
        });
    }

    /**
     * vault-raggae's `words` ([[start, end | null, text], ...] for each line of `synced`, of an imported word-by-word file)
     * onto the parsed lines: by position when the starts agree, else by the nearest start.
     */
    function withWords(lines, words) {
        if (!Array.isArray(words) || !words.length) return lines;
        const ok = (w) => Array.isArray(w) && w.length > 0 && w.every(x => Array.isArray(x) && Number.isFinite(x[0]));
        const same = words.length === lines.length;
        return lines.map((l, i) => {
            const mine = same ? words[i] : words.find(w => ok(w) && Math.abs(w[0][0] - l.t) < 0.05);
            if (!ok(mine) || mine[0][0] < l.t - 0.5) return l;
            const last = mine[mine.length - 1][1];
            return { ...l, words: mine, ...(l.sungEnd === undefined && Number.isFinite(last) ? { sungEnd: last } : {}) };
        });
    }
    /** How much of a line is sung at `t`, by its letters: whole words done, and the one being sung in part. */
    function wordFill(words, t, end) {
        const size = (w) => String(w[2] || '').trim().length + 1;
        const total = words.reduce((n, w) => n + size(w), 0);
        let done = 0;
        for (let k = 0; k < words.length; k++) {
            const w = words[k];
            const next = words[k + 1];
            const stop = Number.isFinite(w[1]) ? w[1] : next ? next[0] : end;
            if (t >= stop) { done += size(w); continue; }
            if (t > w[0]) done += size(w) * (t - w[0]) / Math.max(0.05, stop - w[0]);
            break;
        }
        return Math.max(0, Math.min(1, done / total));
    }

    async function load(item) {
        st = { path: item ? item.path : null, lines: [], synced: false, source: '', loading: Boolean(item) };
        each(v => v.reset());
        paint();
        if (!item) return;
        const mine = st.path;
        loadCredits(item);
        let raggae = null, fileLyrics = null;
        if (item.vw_id) {
            try { raggae = await api(`/api/v1/lyrics/${encodeURIComponent(item.vw_id)}`, { timeout: 15000 }); } catch (_) { raggae = null; }
        }
        if (st.path !== mine) return;
        let lines = withWords(withLineEnds(parseLrc(raggae && raggae.synced), raggae && raggae.line_ends), raggae && raggae.words);
        const imported = Boolean(raggae && raggae.source === 'import');          // a file you imported wins over the song's own tags
        let source = lines.some(l => l.sungEnd !== undefined) ? 'LRCLIB, timestamped, line ends aligned' : 'LRCLIB, timestamped';
        if (!lines.length && item.id && !(imported && raggae.plain)) {
            try { fileLyrics = (await api(`/api/v1/tracks/${encodeURIComponent(item.id)}/tags`, { timeout: 30000 })).lyrics; } catch (_) { fileLyrics = null; }
            if (st.path !== mine) return;
            lines = parseLrc(fileLyrics);
            source = 'from the file, timestamped';
        }
        const synced = lines.length > 0;
        if (!synced) {
            const plain = (fileLyrics && fileLyrics.trim()) ? fileLyrics : (raggae && raggae.plain);
            lines = plain ? plainLines(plain) : [];
            source = plain ? (plain === fileLyrics ? 'from the file' : 'LRCLIB') + ', not timestamped' : '';
        }
        st = { ...st, lines, synced, source, loading: false };
        paint();
    }

    async function loadCredits(item) {
        if (!item || !item.id) { credits = { path: item ? item.path : null, data: null, loading: false }; return; }
        if (credits.path === item.path && (credits.data || credits.loading)) return;
        credits = { path: item.path, data: null, loading: true };
        let data = null;
        try { data = await api(`/api/v1/tracks/${encodeURIComponent(item.id)}/credits`, { timeout: 60000 }); } catch (_) { data = null; }
        if (credits.path !== item.path) return;
        credits = { path: item.path, data, loading: false };
        paintCredits();
    }

    /** The credits block (the panel's foot, the full screen's roll); '' when there are none. */
    function creditsHtml(now) {
        const c = credits.data;
        if (!c || !c.sections || !c.sections.length) return '';
        const foot = [c.year || c.label ? `℗ ${[c.year, c.label].filter(Boolean).join(' ')}` : '', c.copyright ? `© ${c.copyright.replace(/^©\s*/, '')}` : '']
            .filter(Boolean).map(escapeHtml).join(' · ');
        return `<div class="ly-credits">
            <div class="ly-credits__head">Credits</div>
            ${now ? `<div class="ly-credits__song">${escapeHtml(window.musicTitleOf ? musicTitleOf(now) : now.title || '')}</div>` : ''}
            ${c.sections.map(s => `<div class="ly-cr-sec"><div class="ly-cr-role">${escapeHtml(s.role)}</div>
                ${s.people.map(p => `<div class="ly-cr-p"><span class="ly-cr-name">${escapeHtml(p.name)}</span>${p.legal ? `<span class="ly-cr-legal">${escapeHtml(p.legal)}</span>` : ''}${p.detail ? `<span class="ly-cr-detail">${escapeHtml(p.detail)}</span>` : ''}</div>`).join('')}
            </div>`).join('')}
            ${foot ? `<div class="ly-credits__foot">${foot}</div>` : ''}
            <div class="ly-credits__src">${c.source === 'musicbrainz' ? 'With the help of MusicBrainz &amp; LRCLIB' : 'Credits from the file\'s tags'}</div>
            <div class="ly-credits__brand">A <b>VaultWares</b> Presentation</div>
        </div>`;
    }
    const hasCredits = () => Boolean(credits.data && credits.data.sections && credits.data.sections.length);
    /** Every view of the lyrics: the sidebar and the full screen paint the same song. */
    const each = (fn) => [Side, Full].forEach(fn);
    function paint() { each(s => s.paint()); }
    function paintCredits() { each(s => s.paintCredits()); }

    /**
     * One view of the lyrics on the song's blurred cover. `compact`: the sidebar (in #lyrics-panel, beside the app);
     * otherwise the full screen over the whole window.
     */
    function makeStage({ compact }) {
        let root = null, lines = [], active = -2, raf = 0, userScrollUntil = 0, inCredits = false, hand = null, wants = false, coverFor = null, rolled = false, playShown = null;
        const audio = () => window.getAudioElement && getAudioElement();
        const q = (name) => root.querySelector(`[data-lys="${name}"]`);
        const isOpen = () => Boolean(root) && (compact ? root.isConnected && !panel().hidden : !root.hidden);
        // the sidebar sits under the full screen while it is open: only the one in view is animated
        const covered = () => compact && document.body.classList.contains('ly-stage-open');

        function build() {
            if (!root) {
                root = document.createElement('div');
                root.className = compact ? 'ly-stage is-compact' : 'ly-stage';
                if (!compact) { root.id = 'lyrics-stage'; root.hidden = true; }
                const buttons = compact
                    ? `<button class="icon-btn ly-stage__btn" data-lys="credits" title="Credits">${icon('info', 15)}</button>
                       <button class="icon-btn ly-stage__btn" data-lys="full" title="Full screen">${icon('expand', 15)}</button>
                       <button class="icon-btn ly-stage__btn" data-lys="close" title="Close (Esc)">${icon('close', 15)}</button>`
                    : `<button class="icon-btn ly-stage__btn" data-lys="play" title="Play / pause (Space)">${icon('pause', 18)}</button>
                       <button class="icon-btn ly-stage__btn" data-lys="credits" title="Credits">${icon('info', 18)}</button>
                       <button class="icon-btn ly-stage__btn" data-lys="close" title="Leave full screen (Esc)">${icon('compress', 18)}</button>`;
                root.innerHTML = `<div class="ly-stage__bg"><div class="ly-stage__art" data-lys="art"></div><div class="ly-stage__tint"></div></div>
                    <div class="ly-stage__head">
                        <div class="ly-stage__cover" data-lys="cover"></div>
                        <div class="ly-stage__song"><div class="ly-stage__title" data-lys="title"></div><div class="ly-stage__artist" data-lys="artist"></div></div>
                        ${buttons}
                    </div>
                    <div class="ly-stage__body" data-lys="body"></div>
                    <div class="ly-stage__credits" data-lys="credits-box"><div class="ly-stage__roll" data-lys="roll"></div></div>`;
                q('close').onclick = close;
                if (q('play')) q('play').onclick = () => { const b = el('audio-bar-play'); if (b) b.click(); };
                if (q('full')) q('full').onclick = () => Full.open();
                // the ! button: credits or lyrics, and it holds: with the lyrics over well before the song, the lyrics asked
                // for used to give way to the credits at the next frame (michael, 18 Dec 2026)
                q('credits').onclick = () => { const on = !inCredits; hand = on ? true : (wants ? false : null); showCredits(on, true); };
                const body = q('body');
                for (const ev of ['wheel', 'touchmove']) body.addEventListener(ev, () => { userScrollUntil = Date.now() + 5000; }, { passive: true });
                body.addEventListener('click', (e) => {
                    const n = e.target.closest('.lys-line');
                    const a = audio();
                    if (!n || !a || !st.synced) return;
                    const l = lines[+n.dataset.i];
                    if (l && l.t !== null) { a.currentTime = Math.max(0, l.t - 0.1); userScrollUntil = 0; }
                });
            }
            if (compact && root.parentNode !== panel()) { panel().replaceChildren(root); coverFor = null; }
            if (!compact && !root.isConnected) document.body.appendChild(root);
        }

        function open() {
            const now = window.getCurrentAudioItem ? getCurrentAudioItem() : null;
            if (!compact && !now) return;
            build();
            if (!compact) { root.hidden = false; document.body.classList.add('ly-stage-open'); }
            if (!now) { st = { path: null, lines: [], synced: false, source: '', loading: false }; paint(); }
            else if (!st.path || norm(now.path) !== norm(st.path)) load(now);
            else { loadCredits(now); paint(); }
            loop();
        }
        function close() {
            if (compact) { LyricsPanel.toggle(false); return; }
            if (!root) return;
            root.hidden = true;
            document.body.classList.remove('ly-stage-open');
            cancelAnimationFrame(raf);
            raf = 0;
            if (Side.isOpen()) { Side.seeked(); Side.loop(); }
        }
        function reset() { active = -2; inCredits = false; hand = null; wants = false; rolled = false; if (root) root.classList.remove('is-credits'); }

        /** The cover, blurred behind everything, and its colours for the tint. */
        function paintCover(now) {
            const art = now && window.artOfItem ? artOfItem(now) : null;
            if (coverFor === (art || '')) return;
            coverFor = art || '';
            q('art').style.backgroundImage = art ? `url("${art.replace(/"/g, '%22')}")` : '';
            q('cover').innerHTML = art ? `<img src="${escapeHtml(art)}" alt="">` : icon('music', compact ? 18 : 26);
            root.style.removeProperty('--lys-c1');
            root.style.removeProperty('--lys-c2');
            if (!art) return;
            const img = new Image();
            img.crossOrigin = 'anonymous';
            img.onload = () => {
                try {
                    const c = document.createElement('canvas');
                    c.width = c.height = 2;
                    const g = c.getContext('2d');
                    g.drawImage(img, 0, 0, 2, 2);
                    const d = g.getImageData(0, 0, 2, 2).data;
                    const col = (o, k = 0.55) => `rgb(${Math.round(d[o] * k)}, ${Math.round(d[o + 1] * k)}, ${Math.round(d[o + 2] * k)})`;
                    root.style.setProperty('--lys-c1', col(0));
                    root.style.setProperty('--lys-c2', col(12));
                } catch (_) { /* a picture the canvas may not read: the default tint */ }
            };
            img.src = art;
        }

        function paint() {
            if (!isOpen()) return;
            const now = window.getCurrentAudioItem ? getCurrentAudioItem() : null;
            paintCover(now);
            q('title').textContent = now ? (window.musicTitleOf ? musicTitleOf(now) : now.title || '') : (compact ? 'Lyrics' : '');
            q('artist').textContent = now ? artistText(now.artist) : '';
            if (q('full')) q('full').disabled = !now;
            const body = q('body');
            const a = audio();
            lines = stageLines(st.lines, a && isFinite(a.duration) ? a.duration : 0);
            root.classList.toggle('is-synced', st.synced);
            root.classList.toggle('is-plain', !st.synced && lines.length > 0);
            if (!now) body.innerHTML = '<div class="lys-empty">Nothing is playing.</div>';
            else if (st.loading) body.innerHTML = '<div class="lys-empty">Looking for lyrics…</div>';
            else if (!lines.length) body.innerHTML = `<div class="lys-empty">${now.instrumental ? 'Instrumental' : 'No lyrics for this song'}</div>`;
            else {
                body.innerHTML = '<div class="lys-pad"></div>' + lines.map((l, i) => l.gap
                    ? `<div class="lys-line lys-gap" data-i="${i}"><span></span><span></span><span></span></div>`
                    : `<p class="lys-line${l.text ? '' : ' is-blank'}" data-i="${i}"><span class="lys-text">${escapeHtml(l.text)}</span></p>`).join('') + '<div class="lys-pad"></div>';
            }
            reset();
            paintCredits();
            frame(true);
        }

        function paintCredits() {
            if (!root) return;
            const now = window.getCurrentAudioItem ? getCurrentAudioItem() : null;
            const html = creditsHtml(now);
            q('roll').innerHTML = html || (credits.loading ? '<div class="lys-empty">Looking for the credits…</div>' : '<div class="lys-empty">No credits for this song.</div>');
            q('credits').hidden = !html && !credits.loading;
            rolled = false;
            if (inCredits) roll();
            // nothing to sing: the credits are the page
            if (!st.loading && !st.lines.length && html) showCredits(true);
        }

        /** Credits over the lyrics (`byHand`: the button, so no roll timing from the song). */
        function showCredits(on, byHand = false) {
            if (!root || inCredits === on) return;
            inCredits = on;
            root.classList.toggle('is-credits', on);
            if (on) { rolled = false; roll(byHand); }
        }
        /**
         * The roll, from the bottom up (michael, 18 Dec 2026): credits that fit stop when they reach the top; longer ones
         * go on until their last line is at 80 % of the screen. Done before the song ends when it opens them.
         */
        function roll(byHand = false) {
            const box = q('credits-box');
            const r = q('roll');
            const block = r.querySelector('.ly-credits');
            r.style.animation = 'none';
            r.classList.toggle('is-rolling', Boolean(block));
            if (!block) return;
            void r.offsetHeight;
            const high = box.clientHeight;
            const top = high * 0.13;                                  // clear of the fade at the top
            const from = high * (byHand ? 0.6 : 0.95);
            const bottom = root.clientHeight * 0.8 - box.offsetTop;
            const to = block.offsetHeight <= high - top ? top : Math.min(top, bottom - block.offsetHeight);
            const a = audio();
            const left = a && isFinite(a.duration) ? a.duration - a.currentTime - 1 : 20;
            const secs = byHand ? Math.max(3, (from - to) / 60) : Math.max(5, Math.min(left, (from - to) / 28));
            r.style.setProperty('--lys-from', `${Math.round(from)}px`);
            r.style.setProperty('--lys-roll', `${Math.round(to)}px`);
            r.style.animation = `lys-roll ${secs.toFixed(1)}s linear forwards`;
            r.style.animationPlayState = !byHand && a && a.paused ? 'paused' : 'running';
            rolled = !byHand;                                          // opened by hand, it rolls while paused too
        }

        function frame(force = false) {
            if (!isOpen() || (covered() && !force)) return;
            const a = audio();
            const body = q('body');
            const r = q('roll');
            if (r && rolled) r.style.animationPlayState = a && a.paused ? 'paused' : 'running';
            const paused = !a || a.paused;
            if (q('play') && paused !== playShown) { playShown = paused; q('play').innerHTML = icon(paused ? 'play' : 'pause', 18); }
            if (!a || !lines.length) return;
            // the sung line is lit a little early (operator, Tue 08 Dec 2026: exactly on time reads as late)
            const t = a.currentTime + (st.synced ? leadS() : 0);
            if (!st.synced) {
                // plain lyrics scroll with the song
                if (Date.now() > userScrollUntil && isFinite(a.duration) && a.duration > 0) {
                    const max = body.scrollHeight - body.clientHeight;
                    const want = max * Math.min(1, t / (a.duration * 0.92));
                    body.scrollTop += (want - body.scrollTop) * 0.08;
                }
                wants = isFinite(a.duration) && a.duration > 30 && t >= a.duration - 20 && hasCredits();
                if (hand === null) showCredits(wants);
                return;
            }
            let i = -1;
            for (let k = 0; k < lines.length && lines[k].t <= t + 0.15; k++) i = k;
            const last = lines[lines.length - 1];
            const over = t >= (last.end || last.t + LAST_LINE_S) + 0.6;
            if (i !== active) {
                active = i;
                body.querySelectorAll('.lys-line').forEach(n => {
                    const k = +n.dataset.i;
                    n.style.setProperty('--d', String(Math.min(6, Math.abs(k - Math.max(i, 0)))));
                    n.classList.toggle('is-active', k === i);
                    n.classList.toggle('is-past', k < i);
                    if (k !== i) n.style.removeProperty('--fill');
                });
                const cur = body.querySelector(`.lys-line[data-i="${Math.max(i, 0)}"]`);
                if (cur && Date.now() > userScrollUntil) {
                    const top = cur.offsetTop - body.clientHeight * 0.38 + cur.offsetHeight / 2;
                    glide(body, top, Math.max(i, 0));
                }
            }
            if (i >= 0) {
                const l = lines[i];
                const cur = body.querySelector(`.lys-line[data-i="${i}"]`);
                // to where the words end: the aligned end when vault-raggae has one, else the next line's start (LRC
                // stamps are line starts only; operator, Wed 09 Dec 2026: progressive still looks better than lit whole)
                const end = l.fillEnd || l.end || l.t + LAST_LINE_S;
                const fill = l.words ? wordFill(l.words, t, end) : Math.max(0, Math.min(1, (t - l.t) / Math.max(0.3, end - l.t)));
                if (cur) cur.style.setProperty('--fill', fill.toFixed(3));
            }
            wants = over && hasCredits();
            if (hand === null) showCredits(wants);
        }

        function loop() {
            cancelAnimationFrame(raf);
            const step = () => {
                if (!isOpen() || covered()) { raf = 0; return; }
                frame();
                raf = requestAnimationFrame(step);
            };
            raf = requestAnimationFrame(step);
        }

        return { open, close, paint, paintCredits, reset, isOpen, loop, seeked() { userScrollUntil = 0; active = -2; if (hand === false) hand = null; } };
    }
    const Side = makeStage({ compact: true });
    const Full = makeStage({ compact: false });

    const LyricsPanel = {
        toggle(force) {
            const p = panel();
            const open = typeof force === 'boolean' ? force : p.hidden;
            if (open && window.QueuePanel) QueuePanel.toggle(false);       // one sidebar at a time
            p.hidden = !open;
            el('audio-bar-lyrics').classList.toggle('is-on', open);
            if (open) Side.open();
        },
        fullScreen: () => Full.open(),
        LEADS_MS,
        LEAD_DEFAULT_MS,
        /** The open panel reads the song's lyrics again (Song Info imported or removed some). */
        reload(item) { if (item && st.path && norm(st.path) === norm(item.path)) load(item); },
        parseLrc,
        wordFill,
        withWords,
        stageLines,
        withLineEnds,
    };
    window.LyricsPanel = LyricsPanel;
    window.addEventListener('vault-music-track', (e) => { if (Side.isOpen() || Full.isOpen()) load(e.detail && e.detail.item); });
    window.addEventListener('keydown', (e) => {
        if (e.code !== 'Escape' || el('dialog-root').childElementCount) return;
        if (Full.isOpen()) { Full.close(); e.stopPropagation(); return; }
        if (!panel().hidden) LyricsPanel.toggle(false);
    }, true);
    document.addEventListener('DOMContentLoaded', () => {
        const a = window.getAudioElement && getAudioElement();
        if (a) {
            a.addEventListener('seeked', () => each(s => s.seeked()));
            a.addEventListener('loadedmetadata', () => { if (st.lines.length) paint(); });
            // a song started while the sidebar was open and paused: its loop starts again
            a.addEventListener('play', () => each(s => { if (s.isOpen()) s.loop(); }));
        }
    });
})();
