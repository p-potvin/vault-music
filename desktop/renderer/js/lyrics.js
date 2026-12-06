/* The lyrics panel (operator, Wed 02 Dec 2026): the playing song's lyrics in a right sidebar like Up Next, opened by the
   lyrics button of the player. Timestamped lyrics (LRC) follow the song: the line being sung is lit and kept in view,
   a click on a line seeks to it. Sources, best first: vault-raggae's synced lyrics (LRCLIB, by vw_id), lyrics in the
   file's tags (timestamped when they carry LRC stamps), vault-raggae's plain lyrics. */
(function () {
    const panel = () => el('lyrics-panel');
    const norm = (p) => String(p || '').replace(/\\/g, '/').toLowerCase();
    const STAMP = /\[(\d{1,3}):(\d{1,2}(?:[.:]\d{1,3})?)\]/g;
    let st = { path: null, lines: [], synced: false, source: '', loading: false, active: -1, userScrollUntil: 0 };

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

    async function load(item) {
        st = { path: item ? item.path : null, lines: [], synced: false, source: '', loading: Boolean(item), active: -1, userScrollUntil: 0 };
        paint();
        if (!item) return;
        const mine = st.path;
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
    }

    function paint() {
        const p = panel();
        if (!p || p.hidden) return;
        const now = window.getCurrentAudioItem ? getCurrentAudioItem() : null;
        p.innerHTML = `<div class="queue-panel__head"><h3>Lyrics</h3>
            <button class="icon-btn" id="ly-close" title="Close">${icon('close', 15)}</button></div>
            ${now ? `<div class="lyrics-panel__song"><span>${escapeHtml(window.musicTitleOf ? musicTitleOf(now) : now.title)}</span>
                <span class="muted">${escapeHtml(now.artist || '')}</span></div>` : ''}
            <div class="lyrics-panel__body${st.synced ? ' is-synced' : ''}" id="ly-body"></div>
            ${st.source ? `<div class="lyrics-panel__source">${escapeHtml(st.source)}</div>` : ''}`;
        el('ly-close').onclick = () => LyricsPanel.toggle(false);
        const body = el('ly-body');
        if (!now) body.innerHTML = '<div class="empty">Nothing is playing.</div>';
        else if (st.loading) body.innerHTML = '<div class="empty">Looking for lyrics…</div>';
        else if (!st.lines.length) body.innerHTML = now.instrumental ? '<div class="empty">Instrumental: no lyrics to show.</div>' : '<div class="empty">No lyrics for this song.</div>';
        else {
            body.innerHTML = st.lines.map((l, i) => `<p class="ly-line${l.text ? '' : ' is-gap'}" data-i="${i}">${escapeHtml(l.text || (st.synced ? '♪' : ''))}</p>`).join('');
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
        parseLrc,
    };
    window.LyricsPanel = LyricsPanel;
    window.addEventListener('vault-music-track', (e) => { if (!panel().hidden) load(e.detail && e.detail.item); });
    window.addEventListener('keydown', (e) => { if (e.code === 'Escape' && !panel().hidden && !el('dialog-root').childElementCount) LyricsPanel.toggle(false); });
    document.addEventListener('DOMContentLoaded', () => {
        const a = window.getAudioElement && getAudioElement();
        if (a) { a.addEventListener('timeupdate', follow); a.addEventListener('seeked', () => { st.userScrollUntil = 0; follow(); }); }
    });
})();
