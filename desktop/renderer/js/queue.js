/* The queue panel (Up Next; operator, Tue 01 Dec 2026): what was played, what is playing, the songs gone back over
   with Previous, the songs queued with Play Next / Play Later (drag to reorder, remove, clear), then what follows from
   the list the song came from. Opened by the list button at the right of the player. The queue itself is the
   player's (Player.playNext / playLater, js/player.js).
   Operator, Tue 08 Dec 2026: a click on a song plays it and the queue moves back or forward to it; the playing song
   stands out (lines above and below, tinted) and the list snaps to it when scrolled near it. */
(function () {
    const panel = () => el('queue-panel');
    const artOf = (it) => (it.artFile ? fileUrl(it.artFile) : (it.coverUrl || null));

    function row(item, { now = false, queued = null, onPlay = null, past = false } = {}) {
        const r = document.createElement('div');
        r.className = 'q-row' + (now ? ' is-now' : '') + (past ? ' is-previous' : '') + (onPlay ? ' is-playable' : '');
        const art = artOf(item);
        r.innerHTML = `<div class="q-row__art">${art ? `<img src="${escapeHtml(art)}" alt="">` : ''}</div>
            <div class="q-row__text"><span>${escapeHtml(window.musicTitleOf ? musicTitleOf(item) : item.title)}</span>
            <span class="muted">${escapeHtml(artistText(item.artist))}</span></div>
            ${queued !== null ? `<button class="icon-btn" title="Remove from the queue">${icon('close', 13)}</button>` : ''}`;
        if (onPlay) {
            r.title = 'Play';
            r.addEventListener('click', (e) => { if (!e.target.closest('button')) onPlay(); });
        }
        if (queued !== null) {
            r.querySelector('button').addEventListener('click', (e) => { e.stopPropagation(); Player.removeFromQueue(queued); });
            r.draggable = true;
            r.addEventListener('dragstart', (e) => { e.dataTransfer.setData('text/vault-queue', String(queued)); r.classList.add('is-dragging'); });
            r.addEventListener('dragend', () => r.classList.remove('is-dragging'));
            r.addEventListener('dragover', (e) => { e.preventDefault(); r.classList.add('is-drop'); });
            r.addEventListener('dragleave', () => r.classList.remove('is-drop'));
            r.addEventListener('drop', (e) => {
                e.preventDefault();
                r.classList.remove('is-drop');
                const from = parseInt(e.dataTransfer.getData('text/vault-queue'), 10);
                if (Number.isFinite(from)) Player.moveInQueue(from, queued);
            });
        }
        r.addEventListener('contextmenu', (e) => window.Tracks && Tracks.showSongMenu(item, [item], e));
        return r;
    }

    function render() {
        const p = panel();
        if (!p || p.hidden) return;
        const now = window.getCurrentAudioItem ? getCurrentAudioItem() : null;
        const queued = Player.queue();
        const upcoming = Player.upcomingAt(40);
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
        if (ahead.length) { label('Back to'); ahead.forEach(h => list.appendChild(row(h.item, { onPlay: () => Player.playAt(h.at) }))); }
        if (queued.length) { label(`Queued · ${queued.length}`); queued.forEach((it, i) => list.appendChild(row(it, { queued: i, onPlay: () => Player.playQueuedNow(i) }))); }
        if (upcoming.length) { label('Then, from the list'); upcoming.forEach(u => list.appendChild(row(u.item, { onPlay: () => Player.playUpcoming(u.item, u.i) }))); }
        if (!now && !queued.length) list.innerHTML = '<div class="empty">Nothing is playing. Right-click a song: Play Next or Play Later.</div>';
        // a new song: it goes to the top (its label just above), the songs played before it above when scrolling up;
        // a change to the queue keeps the place
        const song = now ? now.path || now.id : null;
        if (nowRow && (song !== render.song || scrolled === null)) list.scrollTop = nowRow.offsetTop - list.offsetTop - nowRow.previousElementSibling.offsetHeight;
        else if (scrolled !== null) list.scrollTop = scrolled;
        render.song = song;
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
            if (open) { render.song = undefined; p.innerHTML = ''; render(); }
        },
        render,
    };
    window.QueuePanel = QueuePanel;
    window.addEventListener('vault-music-queue', render);
    window.addEventListener('vault-music-track', render);
    window.addEventListener('keydown', (e) => { if (e.code === 'Escape' && !panel().hidden && !el('dialog-root').childElementCount) QueuePanel.toggle(false); });
})();
