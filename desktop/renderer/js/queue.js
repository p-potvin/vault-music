/* The queue panel (Up Next; operator, Tue 01 Dec 2026): what was played, what is playing, the songs gone back over
   with Previous, the songs queued with Play Next / Play Later, then what follows from the list the song came from. All
   that is next can be dragged and removed (michael, 18 Dec 2026), for this listening session: Alt+Up / Alt+Down and
   Delete do it from the keyboard, the row's menu by touch. Opened by the list button at the right of the player. The queue itself is the
   player's (Player.playNext / playLater, js/player.js).
   Operator, Tue 08 Dec 2026: a click on a song plays it and the queue moves back or forward to it; the playing song
   stands out (lines above and below, tinted) and the list snaps to it when scrolled near it. */
(function () {
    const panel = () => el('queue-panel');
    const artOf = (it) => (it.artFile ? fileUrl(it.artFile) : (it.coverUrl || null));

    let dragging = null;             // the place of the row being dragged
    /** `place`: { part: 'queue' | 'list', i } for a song that is next (removed, dragged); `drop` takes it out. */
    function row(item, { now = false, place = null, drop = null, onPlay = null, past = false } = {}) {
        const r = document.createElement('div');
        r.className = 'q-row' + (now ? ' is-now' : '') + (past ? ' is-previous' : '') + (onPlay ? ' is-playable' : '');
        const art = artOf(item);
        const title = window.musicTitleOf ? musicTitleOf(item) : item.title;
        r.innerHTML = `<div class="q-row__art">${art ? `<img src="${escapeHtml(art)}" alt="" loading="lazy">` : ''}</div>
            <div class="q-row__text"><span>${escapeHtml(title)}</span>
            <span class="muted">${escapeHtml(artistText(item.artist))}</span></div>
            ${drop ? `<button class="icon-btn q-row__x" title="Remove from what is next" aria-label="Remove ${escapeHtml(title)}">${icon('close', 13)}</button>` : ''}`;
        if (onPlay) {
            r.title = place ? 'Play (drag to move)' : 'Play';
            r.tabIndex = 0;
            r.addEventListener('click', (e) => { if (!e.target.closest('button')) onPlay(); });
        }
        if (drop) r.querySelector('button').addEventListener('click', (e) => { e.stopPropagation(); drop(); });
        const step = (dir) => {                    // one place up or down, across the queue and the list
            const rows = [...panel().querySelectorAll('.q-row')].filter(x => x._place);
            const other = rows[rows.indexOf(r) + dir];
            if (!other) return;
            focusAt = rows.indexOf(r) + dir;
            Player.moveNext(place, other._place, dir > 0);
        };
        const toTop = () => { const first = [...panel().querySelectorAll('.q-row')].find(x => x._place); if (first && first !== r) Player.moveNext(place, first._place); };
        if (place) {
            r._place = place;
            r.draggable = true;
            r.addEventListener('dragstart', (e) => { dragging = place; e.dataTransfer.setData('text/vault-queue', '1'); e.dataTransfer.effectAllowed = 'move'; r.classList.add('is-dragging'); });
            r.addEventListener('dragend', () => { dragging = null; r.classList.remove('is-dragging'); });
            const below = (e) => { const b = r.getBoundingClientRect(); return e.clientY > b.top + b.height / 2; };
            const clear = () => r.classList.remove('is-drop', 'is-drop-after');
            r.addEventListener('dragover', (e) => {
                if (!dragging) return;
                e.preventDefault();
                clear();
                r.classList.add(below(e) ? 'is-drop-after' : 'is-drop');
            });
            r.addEventListener('dragleave', clear);
            r.addEventListener('drop', (e) => {
                if (!dragging) return;
                e.preventDefault();
                clear();
                const from = dragging;
                dragging = null;
                Player.moveNext(from, place, below(e));
            });
        }
        r.addEventListener('keydown', (e) => {
            if (e.target !== r) return;
            if (e.key === 'Enter' && onPlay) { e.preventDefault(); onPlay(); }
            else if (e.key === 'Delete' && drop) { e.preventDefault(); e.stopPropagation(); focusAt = [...panel().querySelectorAll('.q-row')].filter(x => x._place).indexOf(r); drop(); }
            else if (e.altKey && place && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) { e.preventDefault(); e.stopPropagation(); step(e.key === 'ArrowUp' ? -1 : 1); }
        });
        // by touch and by keyboard: the same moves in the menu
        const before = [];
        if (place) before.push({ label: 'Play it next', icon: 'arrow-up', onClick: toTop }, { label: 'Move up', icon: 'chevron-up', onClick: () => step(-1) }, { label: 'Move down', icon: 'chevron-down', onClick: () => step(1) });
        if (drop) before.push({ label: 'Remove from what is next', icon: 'close', onClick: drop }, 'sep');
        r.addEventListener('contextmenu', (e) => window.Tracks && Tracks.showSongMenu(item, [item], e, before));
        return r;
    }
    let focusAt = null;              // the row (among those that move) that gets the focus back after a move by keyboard
    const PAGE = 60;
    let shown = PAGE;                // how many songs of the list are shown; more as the panel scrolls

    function render() {
        const p = panel();
        if (!p || p.hidden) return;
        const now = window.getCurrentAudioItem ? getCurrentAudioItem() : null;
        const queued = Player.queue();
        const upcoming = Player.upcomingAt(shown);
        const previous = Player.previous ? Player.previous(50) : [];
        const ahead = Player.ahead ? Player.ahead() : [];
        const keep = p.querySelector('#q-list');
        const scrolled = keep ? keep.scrollTop : null;
        p.innerHTML = `<div class="queue-panel__head"><h3>Up Next</h3>
            ${queued.length ? '<button class="btn btn-sm" id="q-clear">Clear</button>' : ''}
            <button class="icon-btn" id="q-close" title="Close">${icon('close', 15)}</button></div>
            <div class="queue-panel__list" id="q-list"></div>`;
        const list = el('q-list');
        const label = (t) => { const d = document.createElement('div'); d.className = 'queue-panel__label'; d.textContent = t; list.appendChild(d); };
        if (previous.length) { label('Played'); previous.forEach(h => list.appendChild(row(h.item, { past: true, onPlay: () => Player.playAt(h.at) }))); }
        let nowRow = null;
        if (now) { label('Playing'); nowRow = row(now, { now: true }); list.appendChild(nowRow); }
        if (ahead.length) { label('Back to'); ahead.forEach(h => list.appendChild(row(h.item, { onPlay: () => Player.playAt(h.at), drop: () => Player.removeAhead(h.at) }))); }
        if (queued.length) { label(`Queued · ${queued.length}`); queued.forEach((it, i) => list.appendChild(row(it, { place: { part: 'queue', i }, drop: () => Player.removeFromQueue(i), onPlay: () => Player.playQueuedNow(i) }))); }
        if (upcoming.length) { label('Next, from the list'); upcoming.forEach(u => list.appendChild(row(u.item, { place: { part: 'list', i: u.i }, drop: () => Player.removeUpcoming(u.i), onPlay: () => Player.playUpcoming(u.item, u.i) }))); }
        if (!now && !queued.length) list.innerHTML = '<div class="empty">Nothing is playing. Right-click a song: Play Next or Play Later.</div>';
        // a new song: it goes to the top (its label just above), the songs played before it above when scrolling up;
        // a change to the queue keeps the place
        const song = now ? now.path || now.id : null;
        if (nowRow && (song !== render.song || scrolled === null)) list.scrollTop = nowRow.offsetTop - list.offsetTop - nowRow.previousElementSibling.offsetHeight;
        else if (scrolled !== null) list.scrollTop = scrolled;
        render.song = song;
        if (focusAt !== null) {
            const rows = [...list.querySelectorAll('.q-row')].filter(x => x._place);
            const at = rows[Math.min(focusAt, rows.length - 1)];
            focusAt = null;
            if (at) at.focus();
        }
        list.onscroll = () => {
            if (upcoming.length < shown || list.scrollTop + list.clientHeight < list.scrollHeight - 200) return;
            shown += PAGE;
            render();
        };
        el('q-close').onclick = () => QueuePanel.toggle(false);
        if (el('q-clear')) el('q-clear').onclick = () => Player.clearQueue();
    }

    const QueuePanel = {
        toggle(force) {
            const p = panel();
            const open = typeof force === 'boolean' ? force : p.hidden;
            if (open && window.LyricsPanel) LyricsPanel.toggle(false);       // one sidebar at a time
            p.hidden = !open;
            el('audio-bar-queue').classList.toggle('is-on', open);
            shown = PAGE;
            if (open) { render.song = undefined; p.innerHTML = ''; render(); }
        },
        render,
    };
    window.QueuePanel = QueuePanel;
    window.addEventListener('vault-music-queue', render);
    window.addEventListener('vault-music-track', render);
    window.addEventListener('keydown', (e) => { if (e.code === 'Escape' && !panel().hidden && !el('dialog-root').childElementCount) QueuePanel.toggle(false); });
})();
