/* Tag Trial (Tools; michael, Thu 24 Dec 2026): about 100 songs with the tags vault-raggae proposes for them, one song at a
   time. A click on a tag: right, again: wrong, again: no mark. "+ Missing" adds one it should have had. Each mark is saved
   at once; one that could not be saved says so and can be sent again. GET / PUT /api/v1/tag-trial.

   Keys: Left / Right the song before / after (after marks this one done), 1-9 and 0 the first ten tags, with Shift the next
   ten, Space play or pause, M a missing tag. What is played here counts as no play and no skip (Player's `audition`). */
(function () {
    const PLACE = 'vm-tag-trial-song';       // where it was left (this device)
    const NEXT = { null: 'right', right: 'wrong', wrong: null };
    const SAY = { right: 'right', wrong: 'wrong', null: 'not marked' };
    let trial = null;
    let vocabulary = null;
    let at = 0;
    const unsaved = new Map();               // "vw_id|tag" -> { song, body, error, busy }

    const touch = () => window.vm.isWeb && window.matchMedia('(pointer: coarse)').matches;
    const shown = () => Boolean(el('tt-page'));
    const song = () => trial.songs[at];
    const chipsOf = (s) => trial.groups.flatMap(g => s.tags.filter(t => t.group === g.id));

    async function read() {
        const d = await api('/api/v1/tag-trial', { timeout: 25000 });
        trial = d && d.trial && (d.songs || []).length ? d : null;
        return trial;
    }
    /** The entry in Tools: only while there is a trial, and not on a phone. */
    async function reveal() {
        const b = document.querySelector('.nav-item[data-view="tag_trial"]');
        if (!b || !window.SERVER || touch()) return;
        if (!shown()) { try { await read(); } catch (_) { return; } }
        b.hidden = !trial;
    }

    // ── saving ──
    function take(fresh) {
        const i = trial.songs.findIndex(s => s.vw_id === fresh.vw_id);
        if (i < 0) return;
        // marks still on their way are not undone by an older answer
        const mine = [...unsaved.values()].filter(u => u.song === fresh.vw_id);
        for (const t of fresh.tags) { const u = mine.find(x => x.body.tag === t.tag && x.body.verdict !== 'missing'); if (u) t.verdict = u.body.verdict; }
        trial.songs[i] = fresh;
    }
    /** Sends one mark; the last wish for a tag wins when it is clicked again meanwhile. */
    async function send(key) {
        const u = unsaved.get(key);
        if (!u || u.busy) return;
        u.busy = true;
        u.error = null;
        const body = u.body;
        try {
            const fresh = await api(`/api/v1/tag-trial/${encodeURIComponent(u.song)}`, { method: 'PUT', body, timeout: 25000 });
            u.busy = false;
            if (u.body !== body) { send(key); return; }
            unsaved.delete(key);
            if (fresh && fresh.vw_id) take(fresh);
        } catch (e) {
            u.busy = false;
            u.error = e.message;
            if (u.body !== body) { send(key); return; }
        }
        paint();
    }
    function mark(s, body) {
        const key = `${s.vw_id}|${body.tag || body.text || 'done'}`;
        const had = unsaved.get(key);
        if (had) had.body = body; else unsaved.set(key, { song: s.vw_id, body });
        send(key);
        paint();
    }
    const retry = () => { for (const [k, u] of unsaved) if (u.error) send(k); };
    window.addEventListener('beforeunload', (e) => { if (unsaved.size) e.preventDefault(); });

    function press(t) { const s = song(); t.verdict = NEXT[t.verdict]; mark(s, { tag: t.tag, verdict: t.verdict }); }
    function addMissing(entry) {
        const s = song();
        if (entry.tag && s.tags.some(t => t.tag === entry.tag)) { showToast(`"${entry.label}" is already proposed for this song: mark it right`); return; }
        if (s.missing.some(m => (m.tag || m.label.toLowerCase()) === (entry.tag || entry.label.toLowerCase()))) return;
        s.missing.push({ tag: entry.tag || null, label: entry.label, group: entry.group || null });
        mark(s, entry.tag ? { tag: entry.tag, verdict: 'missing' } : { text: entry.label, verdict: 'missing' });
    }
    function dropMissing(m) {
        const s = song();
        s.missing = s.missing.filter(x => x !== m);
        mark(s, m.tag ? { tag: m.tag, verdict: null } : { text: m.label, verdict: null });
    }

    // ── playing ──
    const item = () => LIB.byVw.get(song().vw_id) || null;
    const isMine = () => { const it = item(); return Boolean(it && window.getCurrentAudioItem && getCurrentAudioItem() === it && Player.contextKey() === 'audition'); };
    function play() {
        const it = item();
        if (!it) { showToast('This song is no longer in the library'); return; }
        if (isMine()) { window.toggleAudioPlay(); return; }
        const a = window.getAudioElement();
        const middle = () => { if (getCurrentAudioItem() === it && a.duration > 60) a.currentTime = a.duration / 2; };
        a.addEventListener('loadedmetadata', middle, { once: true });
        window.playAudio(it, [it], 0, 'audition');
    }
    function go(step) {
        if (step > 0 && !song().done) { song().done = true; mark(song(), { done: true }); }
        const to = at + step;
        if (to >= trial.songs.length) { showToast('That was the last song', 'success'); paint(); return; }
        if (to < 0) return;
        const playing = isMine() && window.getAudioPlaylist().isPlaying;
        at = to;
        localStorage.setItem(PLACE, song().vw_id);
        paint();
        el('audio-main').scrollTop = 0;
        if (playing) play();                    // listening through the list goes on by itself
    }

    // ── the page ──
    function paint() {
        if (!shown()) return;
        const s = song();
        const chips = chipsOf(s);
        const all = trial.songs;
        const count = (v) => all.reduce((n, x) => n + x.tags.filter(t => t.verdict === v).length, 0);
        const done = all.filter(x => x.done).length;
        const failed = [...unsaved.values()].filter(u => u.error);
        const it = item();
        const art = it ? Tracks.artOf(it) : null;
        const key = (i) => (i < 10 ? String((i + 1) % 10) : i < 20 ? `⇧${(i - 9) % 10}` : '');
        const chip = (t) => {
            const i = chips.indexOf(t);
            const u = unsaved.get(`${s.vw_id}|${t.tag}`);
            const v = t.verdict || null;
            return `<button class="tt-chip${v ? ` is-${v}` : ''}${u && u.error ? ' is-unsaved' : ''}" data-i="${i}" aria-label="${escapeHtml(`${t.label}: ${SAY[v]}`)}" title="${escapeHtml(SAY[v])}">
                <span class="tt-chip__mark">${v === 'right' ? icon('check', 13) : v === 'wrong' ? icon('close', 13) : ''}</span><span class="tt-chip__label">${escapeHtml(t.label)}</span>${key(i) ? `<kbd>${key(i)}</kbd>` : ''}</button>`;
        };
        const focus = document.activeElement && document.activeElement.dataset ? { i: document.activeElement.dataset.i, a: document.activeElement.dataset.a } : {};
        el('tt-page').innerHTML = `
            <div class="tt-progress"><div class="bar grow"><div style="width:${(done / all.length * 100).toFixed(1)}%"></div></div>
                <span class="mono">${done} of ${all.length} songs done · ${count('right')} right · ${count('wrong')} wrong · ${all.reduce((n, x) => n + x.missing.length, 0)} missing</span></div>
            ${failed.length ? `<div class="tt-failed" role="alert">${icon('alert-triangle', 15)} <span class="grow">${failed.length} mark${failed.length === 1 ? '' : 's'} not saved: ${escapeHtml(failed[0].error)}</span><button class="btn btn-sm" data-a="retry">Try again</button></div>` : ''}
            <div class="tt-song"><button class="tt-song__art" data-a="play" aria-label="Play or pause" ${it ? '' : 'disabled'}>${art ? `<img src="${escapeHtml(art)}" alt="" data-fail="remove">` : ''}<span>${icon(isMine() && getAudioPlaylist().isPlaying ? 'pause' : 'play', 26)}</span></button>
                <div class="tt-song__text"><div class="muted mono">Song ${at + 1} of ${all.length}${s.done ? ' · done' : ''}</div><h2>${escapeHtml(s.title)}</h2>
                    <div>${escapeHtml(artistText(s.artist))}</div><div class="muted">${escapeHtml([s.album, s.year].filter(Boolean).join(' · '))}</div></div></div>
            ${trial.groups.map(g => { const list = s.tags.filter(t => t.group === g.id); return `<section class="tt-group"><h3>${escapeHtml(g.label)}</h3><div class="tt-chips">${list.length ? list.map(chip).join('') : '<span class="muted">Nothing stood out</span>'}</div></section>`; }).join('')}
            <section class="tt-group"><h3>Missing</h3><div class="tt-chips">${s.missing.map((m, i) => `<button class="tt-chip is-missing-tag" data-m="${i}" title="Take it back" aria-label="Missing: ${escapeHtml(m.label)}. Take it back"><span class="tt-chip__label">${escapeHtml(m.label)}</span>${icon('close', 12)}</button>`).join('')}
                <button class="tt-chip tt-chip--add" data-a="missing">${icon('plus', 13)} Missing</button></div></section>
            <div class="row tt-foot"><button class="btn" data-a="prev" ${at ? '' : 'disabled'}>${icon('chevron-left', 14)} Previous</button><span class="grow muted">One click: right. Two: wrong. Three: no mark.</span>
                <button class="btn btn-primary" data-a="next">${at === all.length - 1 ? 'Done' : 'Next'} ${icon('chevron-right', 14)}</button></div>`;
        const back = focus.i !== undefined ? el('tt-page').querySelector(`[data-i="${focus.i}"]`) : focus.a ? el('tt-page').querySelector(`[data-a="${focus.a}"]`) : null;
        if (back) back.focus({ preventScroll: true });
    }

    /** "+ Missing": the vocabulary as you type, or your own words. */
    async function pickMissing() {
        if (!vocabulary) { try { vocabulary = await api('/api/v1/tag-trial/vocabulary', { timeout: 25000 }); } catch (e) { showToast(`The list of tags did not come: ${e.message}`, 'error'); vocabulary = null; } }
        const v = vocabulary || { tags: [], groups: [] };
        const groups = new Map((v.groups || []).map(g => [g.id, g.label]));
        const back = showHtmlDialog(`<h3>A tag this song should have</h3><input class="input" id="tt-find" maxlength="80" placeholder="Type a tag, or your own words" autocomplete="off">
            <div class="tt-list" id="tt-list" role="listbox"></div><div class="row"><span class="grow"></span><button class="btn" data-a="close">Cancel</button></div>`, 'dialog--wide', { closeButton: false });
        const box = back.querySelector('#tt-find');
        const listEl = back.querySelector('#tt-list');
        let list = [];
        let on = 0;
        const draw = () => {
            const words = normKey(box.value);
            const hits = (v.tags || []).filter(t => !words || normKey(`${t.label} ${groups.get(t.group) || ''}`).includes(words))
                .sort((a, b) => (words ? normKey(b.label).startsWith(words) - normKey(a.label).startsWith(words) : 0)).slice(0, 60);
            const typed = box.value.trim();
            list = typed && !hits.some(t => normKey(t.label) === words) ? [...hits, { label: typed, own: true }] : hits;
            on = Math.min(on, Math.max(0, list.length - 1));
            listEl.innerHTML = list.map((t, i) => `<button class="tt-pick${i === on ? ' is-on' : ''}" role="option" aria-selected="${i === on}" data-n="${i}"><b>${t.own ? `Add “${escapeHtml(t.label)}” in your own words` : escapeHtml(t.label)}</b>
                <span class="muted">${escapeHtml([groups.get(t.group), t.description].filter(Boolean).join(' · '))}</span></button>`).join('') || '<div class="muted">No such tag.</div>';
            const cur = listEl.querySelector('.is-on');
            if (cur) cur.scrollIntoView({ block: 'nearest' });
        };
        const choose = (t) => { back.remove(); if (t) addMissing(t); };
        box.addEventListener('input', () => { on = 0; draw(); });
        box.addEventListener('keydown', (e) => {
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); on = Math.max(0, Math.min(list.length - 1, on + (e.key === 'ArrowDown' ? 1 : -1))); draw(); }
            else if (e.key === 'Enter') { e.preventDefault(); choose(list[on]); }
        });
        listEl.addEventListener('click', (e) => { const b = e.target.closest('[data-n]'); if (b) choose(list[+b.dataset.n]); });
        draw();
        box.focus();
    }

    Views.tag_trial = async function () {
        el('view').innerHTML = '<h1 class="view-title">Tag Trial</h1><div id="tt-page" class="tt-page"><div class="empty">Loading…</div></div>';
        const page = el('tt-page');
        page.addEventListener('click', (e) => {
            const b = e.target.closest('button');
            if (!b || !trial) return;
            if (b.dataset.i !== undefined) press(chipsOf(song())[+b.dataset.i]);
            else if (b.dataset.m !== undefined) dropMissing(song().missing[+b.dataset.m]);
            else ({ play, prev: () => go(-1), next: () => go(1), missing: pickMissing, retry })[b.dataset.a]?.();
        });
        // marks not saved yet are kept: the list is not read over them
        if (!trial || !unsaved.size) { try { await read(); } catch (e) { if (page.isConnected) page.innerHTML = `<div class="empty">The trial did not come: ${escapeHtml(e.message)}</div>`; return; } }
        if (!page.isConnected) return;
        if (!trial) { page.innerHTML = '<div class="empty">There is no tag trial at the moment.</div>'; return; }
        const left = trial.songs.findIndex(s => s.vw_id === localStorage.getItem(PLACE));
        at = left >= 0 ? left : Math.max(0, trial.songs.findIndex(s => !s.done));
        paint();
    };

    // before the player's own keys (Space would play what was on before)
    window.addEventListener('keydown', (e) => {
        if (!shown() || !trial || e.ctrlKey || e.altKey || e.metaKey || el('dialog-root').childElementCount || document.querySelector('.mt-menu, #lyrics-stage:not([hidden])')) return;
        const a = document.activeElement;
        if (a && ['INPUT', 'TEXTAREA', 'SELECT'].includes(a.tagName)) return;
        const digit = /^(?:Digit|Numpad)(\d)$/.exec(e.code);
        const act = e.code === 'ArrowRight' ? () => go(1) : e.code === 'ArrowLeft' ? () => go(-1) : e.code === 'Space' ? play : e.code === 'KeyM' ? pickMissing
            : digit ? () => { const t = chipsOf(song())[(+digit[1] || 10) - 1 + (e.shiftKey ? 10 : 0)]; if (t) press(t); } : null;
        if (!act) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        if (!e.repeat) act();
    }, true);
    document.addEventListener('DOMContentLoaded', () => { const a = window.getAudioElement(); for (const ev of ['play', 'pause']) a.addEventListener(ev, () => setTimeout(paint, 0)); });
    window.addEventListener('load', () => { setTimeout(reveal, 4000); setInterval(reveal, 10 * 60 * 1000); });
})();
