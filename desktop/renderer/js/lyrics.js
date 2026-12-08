/* The lyrics panel (operator, Wed 02 Dec 2026): the playing song's lyrics in a right sidebar like Up Next, opened by the
   lyrics button of the player. Timestamped lyrics (LRC) follow the song: the line being sung is lit and kept in view,
   a click on a line seeks to it. Sources, best first: vault-raggae's synced lyrics (LRCLIB, by vw_id), lyrics in the
   file's tags (timestamped when they carry LRC stamps), vault-raggae's plain lyrics.

   Full screen (operator, Tue 08 Dec 2026: "more immersive, credits at the end"): the panel's expand button opens the
   lyrics over the whole window on the song's own cover, blurred and drifting, tinted with its colours. The line being
   sung fills from left to right as it goes, the lines around it fade and blur with their distance, an instrumental
   break shows three dots that fill until the voice comes back, and when the last line is sung the song's credits
   roll (GET /api/v1/tracks/:id/credits: performers, writers, producers, musicians, with their real names).
   Unsynced lyrics scroll with the song. Esc or the button closes it. */
(function () {
    const panel = () => el('lyrics-panel');
    const norm = (p) => String(p || '').replace(/\\/g, '/').toLowerCase();
    const STAMP = /\[(\d{1,3}):(\d{1,2}(?:[.:]\d{1,3})?)\]/g;
    const GAP_S = 6;                 // a pause this long between lines shows the dots
    const LAST_LINE_S = 5;           // how long the last line is sung when nothing follows it
    let st = { path: null, lines: [], synced: false, source: '', loading: false, active: -1, userScrollUntil: 0 };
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
     * GAP_S or more, including before the first line; each line knows when it ends (the next one's start).
     */
    function stageLines(lines, duration) {
        if (!lines.length || lines[0].t === null) return lines.map(l => ({ ...l, end: null }));
        const out = [];
        if (lines[0].t >= GAP_S) out.push({ t: 0, end: lines[0].t, text: '', gap: true });
        lines.forEach((l, i) => {
            const next = lines[i + 1];
            const end = next ? next.t : Math.min(l.t + LAST_LINE_S, duration || l.t + LAST_LINE_S);
            if (!l.text) { out.push({ t: l.t, end, text: '', gap: end - l.t >= 2 }); return; }
            // a line followed by silence: it is sung for about as long as its words take (LRC gives no end), and
            // when the voice then stops for GAP_S or more before the next line, the rest is a break
            const sung = Math.min(8, Math.max(2.5, l.text.length * 0.09));
            if (next && next.t - l.t - sung >= GAP_S) {
                out.push({ t: l.t, end: l.t + sung, text: l.text });
                out.push({ t: l.t + sung, end: next.t, text: '', gap: true });
            } else {
                out.push({ t: l.t, end, text: l.text });
            }
        });
        return out;
    }

    async function load(item) {
        st = { path: item ? item.path : null, lines: [], synced: false, source: '', loading: Boolean(item), active: -1, userScrollUntil: 0 };
        paint();
        Stage.reset();
        if (!item) return;
        const mine = st.path;
        loadCredits(item);
        let raggae = null, fileLyrics = null;
        if (item.vw_id) {
            try { raggae = await api(`/api/v1/lyrics/${encodeURIComponent(item.vw_id)}`, { timeout: 15000 }); } catch (_) { raggae = null; }
        }
        if (st.path !== mine) return;
        let lines = parseLrc(raggae && raggae.synced);
        let source = 'LRCLIB, timestamped';
        if (!lines.length && item.id) {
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
        Stage.paint();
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
            <div class="ly-credits__src">${c.source === 'musicbrainz' ? 'Credits: MusicBrainz' : 'Credits: the file\'s tags'}</div>
        </div>`;
    }
    function paintCredits() {
        const slot = el('ly-credits-slot');
        if (slot) slot.innerHTML = creditsHtml(null);
        Stage.paintCredits();
    }

    function paint() {
        const p = panel();
        if (!p || p.hidden) return;
        const now = window.getCurrentAudioItem ? getCurrentAudioItem() : null;
        p.innerHTML = `<div class="queue-panel__head"><h3>Lyrics</h3>
            <button class="icon-btn" id="ly-full" title="Full screen">${icon('expand', 15)}</button>
            <button class="icon-btn" id="ly-close" title="Close">${icon('close', 15)}</button></div>
            ${now ? `<div class="lyrics-panel__song"><span>${escapeHtml(window.musicTitleOf ? musicTitleOf(now) : now.title)}</span>
                <span class="muted">${escapeHtml(now.artist || '')}</span></div>` : ''}
            <div class="lyrics-panel__body${st.synced ? ' is-synced' : ''}" id="ly-body"></div>
            ${st.source ? `<div class="lyrics-panel__source">${escapeHtml(st.source)}</div>` : ''}`;
        el('ly-close').onclick = () => LyricsPanel.toggle(false);
        el('ly-full').onclick = () => Stage.open();
        el('ly-full').disabled = !now;
        const body = el('ly-body');
        if (!now) body.innerHTML = '<div class="empty">Nothing is playing.</div>';
        else if (st.loading) body.innerHTML = '<div class="empty">Looking for lyrics…</div>';
        else if (!st.lines.length) body.innerHTML = (now.instrumental ? '<div class="empty">Instrumental: no lyrics to show.</div>' : '<div class="empty">No lyrics for this song.</div>') + '<div id="ly-credits-slot"></div>';
        else {
            body.innerHTML = st.lines.map((l, i) => `<p class="ly-line${l.text ? '' : ' is-gap'}" data-i="${i}">${escapeHtml(l.text || (st.synced ? '♪' : ''))}</p>`).join('')
                + '<div id="ly-credits-slot"></div>';
            if (st.synced) {
                body.querySelectorAll('.ly-line').forEach(n => n.addEventListener('click', () => {
                    const l = st.lines[+n.dataset.i];
                    const a = window.getAudioElement && getAudioElement();
                    if (a && l && l.t !== null) a.currentTime = Math.max(0, l.t - 0.15);
                }));
            }
            body.addEventListener('wheel', () => { st.userScrollUntil = Date.now() + 4000; }, { passive: true });
            st.active = -1;
            follow();
        }
        const slot = el('ly-credits-slot');
        if (slot) slot.innerHTML = creditsHtml(null);
    }

    /** Lights the line being sung and keeps it in view (unless the user scrolled in the last few seconds). */
    function follow() {
        if (!st.synced || !st.lines.length) return;
        const p = panel();
        if (!p || p.hidden) return;
        const a = window.getAudioElement && getAudioElement();
        if (!a) return;
        const t = a.currentTime + 0.2;
        let i = -1;
        for (let k = 0; k < st.lines.length && st.lines[k].t <= t; k++) i = k;
        if (i === st.active) return;
        const body = el('ly-body');
        if (!body) return;
        const prev = body.querySelector('.ly-line.is-active');
        if (prev) prev.classList.remove('is-active');
        st.active = i;
        const cur = i >= 0 ? body.querySelector(`.ly-line[data-i="${i}"]`) : null;
        if (cur) {
            cur.classList.add('is-active');
            if (Date.now() > st.userScrollUntil) cur.scrollIntoView({ block: 'center', behavior: 'smooth' });
        }
    }

    // ── full screen ──
    const Stage = (() => {
        let root = null, lines = [], active = -2, raf = 0, userScrollUntil = 0, inCredits = false, manual = false, coverFor = null, rolled = false, playShown = null;
        const audio = () => window.getAudioElement && getAudioElement();
        const isOpen = () => root && !root.hidden;

        function build() {
            if (root) return;
            root = document.createElement('div');
            root.id = 'lyrics-stage';
            root.className = 'ly-stage';
            root.hidden = true;
            root.innerHTML = `<div class="ly-stage__bg"><div class="ly-stage__art" id="lys-art"></div><div class="ly-stage__tint"></div></div>
                <div class="ly-stage__head">
                    <div class="ly-stage__cover" id="lys-cover"></div>
                    <div class="ly-stage__song"><div class="ly-stage__title" id="lys-title"></div><div class="ly-stage__artist" id="lys-artist"></div></div>
                    <button class="icon-btn ly-stage__btn" id="lys-play" title="Play / pause (Space)">${icon('pause', 18)}</button>
                    <button class="icon-btn ly-stage__btn" id="lys-credits" title="Credits">${icon('info', 18)}</button>
                    <button class="icon-btn ly-stage__btn" id="lys-close" title="Leave full screen (Esc)">${icon('compress', 18)}</button>
                </div>
                <div class="ly-stage__body" id="lys-body"></div>
                <div class="ly-stage__credits" id="lys-credits-box"><div class="ly-stage__roll" id="lys-roll"></div></div>
                <div class="ly-stage__source" id="lys-source"></div>`;
            document.body.appendChild(root);
            root.querySelector('#lys-close').onclick = close;
            root.querySelector('#lys-play').onclick = () => { const b = el('audio-bar-play'); if (b) b.click(); };
            root.querySelector('#lys-credits').onclick = () => showCredits(!inCredits, true);
            const body = root.querySelector('#lys-body');
            for (const ev of ['wheel', 'touchmove']) body.addEventListener(ev, () => { userScrollUntil = Date.now() + 5000; }, { passive: true });
            body.addEventListener('click', (e) => {
                const n = e.target.closest('.lys-line');
                const a = audio();
                if (!n || !a || !st.synced) return;
                const l = lines[+n.dataset.i];
                if (l && l.t !== null) { a.currentTime = Math.max(0, l.t - 0.1); userScrollUntil = 0; }
            });
        }

        function open() {
            const now = window.getCurrentAudioItem ? getCurrentAudioItem() : null;
            if (!now) return;
            build();
            root.hidden = false;
            document.body.classList.add('ly-stage-open');
            if (!st.path || norm(now.path) !== norm(st.path)) load(now); else { loadCredits(now); paint(); }
            loop();
        }
        function close() {
            if (!root) return;
            root.hidden = true;
            document.body.classList.remove('ly-stage-open');
            cancelAnimationFrame(raf);
            raf = 0;
        }
        function reset() { active = -2; inCredits = false; manual = false; rolled = false; if (root) root.classList.remove('is-credits'); }

        /** The cover, blurred behind everything, and its colours for the tint. */
        function paintCover(now) {
            const art = now && window.artOfItem ? artOfItem(now) : null;
            if (coverFor === (art || '') ) return;
            coverFor = art || '';
            const bg = root.querySelector('#lys-art');
            const thumb = root.querySelector('#lys-cover');
            bg.style.backgroundImage = art ? `url("${art.replace(/"/g, '%22')}")` : '';
            thumb.innerHTML = art ? `<img src="${escapeHtml(art)}" alt="">` : icon('music', 26);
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
            root.querySelector('#lys-title').textContent = now ? (window.musicTitleOf ? musicTitleOf(now) : now.title || '') : '';
            root.querySelector('#lys-artist').textContent = now ? now.artist || '' : '';
            root.querySelector('#lys-source').textContent = st.source || '';
            const body = root.querySelector('#lys-body');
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
            frame();
        }

        function paintCredits() {
            if (!root) return;
            const now = window.getCurrentAudioItem ? getCurrentAudioItem() : null;
            const html = creditsHtml(now);
            root.querySelector('#lys-roll').innerHTML = html || (credits.loading ? '<div class="lys-empty">Looking for the credits…</div>' : '<div class="lys-empty">No credits for this song.</div>');
            root.querySelector('#lys-credits').hidden = !html && !credits.loading;
            rolled = false;
            if (inCredits) roll();
            // nothing to sing: the credits are the page
            if (!st.loading && !st.lines.length && html) showCredits(true);
        }

        /** Credits over the lyrics (`byHand`: the button, so no roll timing from the song). */
        function showCredits(on, byHand = false) {
            if (byHand) manual = on;            // opened by hand: the song does not close them again
            if (!root || inCredits === on) return;
            inCredits = on;
            root.classList.toggle('is-credits', on);
            if (on) { rolled = false; roll(byHand); }
        }
        /** The roll: from the bottom up over what is left of the song (at least 14 s), when it does not fit. */
        function roll(byHand = false) {
            const box = root.querySelector('#lys-credits-box');
            const r = root.querySelector('#lys-roll');
            r.style.animation = 'none';
            void r.offsetHeight;
            const over = r.scrollHeight - box.clientHeight * 0.8;
            if (over <= 0) { r.style.removeProperty('--lys-roll'); r.style.animation = ''; r.classList.remove('is-rolling'); return; }
            const a = audio();
            const left = a && isFinite(a.duration) ? a.duration - a.currentTime : 20;
            const secs = byHand ? Math.max(18, over / 40) : Math.max(14, Math.min(left, over / 25));
            r.style.setProperty('--lys-roll', `-${Math.round(over + box.clientHeight * 0.4)}px`);
            r.style.animation = `lys-roll ${secs.toFixed(1)}s linear forwards`;
            r.style.animationPlayState = a && a.paused ? 'paused' : 'running';
            r.classList.add('is-rolling');
            rolled = true;
        }

        function frame() {
            if (!isOpen()) return;
            const a = audio();
            const body = root.querySelector('#lys-body');
            const r = root.querySelector('#lys-roll');
            if (r && rolled) r.style.animationPlayState = a && a.paused ? 'paused' : 'running';
            const paused = !a || a.paused;
            if (paused !== playShown) { playShown = paused; root.querySelector('#lys-play').innerHTML = icon(paused ? 'play' : 'pause', 18); }
            if (!a || !lines.length) return;
            const t = a.currentTime;
            if (!st.synced) {
                // plain lyrics scroll with the song
                if (Date.now() > userScrollUntil && isFinite(a.duration) && a.duration > 0) {
                    const max = body.scrollHeight - body.clientHeight;
                    const want = max * Math.min(1, t / (a.duration * 0.92));
                    body.scrollTop += (want - body.scrollTop) * 0.08;
                }
                if (!manual && isFinite(a.duration) && a.duration > 30 && t >= a.duration - 20 && credits.data && credits.data.sections && credits.data.sections.length) showCredits(true);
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
                    body.scrollTo({ top, behavior: 'smooth' });
                }
            }
            if (i >= 0) {
                const l = lines[i];
                const cur = body.querySelector(`.lys-line[data-i="${i}"]`);
                const end = l.end || l.t + LAST_LINE_S;
                const fill = Math.max(0, Math.min(1, (t - l.t) / Math.max(0.3, end - l.t)));
                if (cur) cur.style.setProperty('--fill', fill.toFixed(3));
            }
            if (!manual) showCredits(over && Boolean(credits.data && credits.data.sections && credits.data.sections.length));
        }

        function loop() {
            cancelAnimationFrame(raf);
            const step = () => {
                if (!isOpen()) { raf = 0; return; }
                frame();
                raf = requestAnimationFrame(step);
            };
            raf = requestAnimationFrame(step);
        }

        return { open, close, paint, paintCredits, reset, isOpen, seeked() { userScrollUntil = 0; active = -2; } };
    })();

    const LyricsPanel = {
        toggle(force) {
            const p = panel();
            const open = typeof force === 'boolean' ? force : p.hidden;
            if (open && window.QueuePanel) QueuePanel.toggle(false);       // one sidebar at a time
            p.hidden = !open;
            el('audio-bar-lyrics').classList.toggle('is-on', open);
            if (!open) return;
            const now = window.getCurrentAudioItem ? getCurrentAudioItem() : null;
            if (!now || !st.path || norm(now.path) !== norm(st.path)) load(now); else paint();
        },
        fullScreen: () => Stage.open(),
        parseLrc,
        stageLines,
    };
    window.LyricsPanel = LyricsPanel;
    window.addEventListener('vault-music-track', (e) => { if (!panel().hidden || Stage.isOpen()) load(e.detail && e.detail.item); });
    window.addEventListener('keydown', (e) => {
        if (e.code !== 'Escape' || el('dialog-root').childElementCount) return;
        if (Stage.isOpen()) { Stage.close(); e.stopPropagation(); return; }
        if (!panel().hidden) LyricsPanel.toggle(false);
    }, true);
    document.addEventListener('DOMContentLoaded', () => {
        const a = window.getAudioElement && getAudioElement();
        if (a) {
            a.addEventListener('timeupdate', follow);
            a.addEventListener('seeked', () => { st.userScrollUntil = 0; follow(); Stage.seeked(); });
            a.addEventListener('loadedmetadata', () => { if (Stage.isOpen() && st.lines.length) Stage.paint(); });
        }
    });
})();
