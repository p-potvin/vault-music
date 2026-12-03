/* The queue panel (Up Next; operator, Tue 01 Dec 2026): what is playing, the songs queued with Play Next / Play Later
   (drag to reorder, remove, clear), then what follows from the list the song came from. Opened by the list button
   at the right of the player. The queue itself is the player's (Player.playNext / playLater, js/player.js). */
(function () {
    const panel = () => el('queue-panel');
    const artOf = (it) => (it.artFile ? fileUrl(it.artFile) : (it.coverUrl || null));

    function row(item, { now = false, queued = null, upcoming = false, previous = false } = {}) {
        const r = document.createElement('div');
        r.className = 'q-row' + (now ? ' is-now' : '') + (previous ? ' is-previous' : '');
        const art = artOf(item);
        r.innerHTML = `<div class="q-row__art">${art ? `<img src="${escapeHtml(art)}" alt="">` : ''}</div>
            <div class="q-row__text"><span>${escapeHtml(window.musicTitleOf ? musicTitleOf(item) : item.title)}</span>
            <span class="muted">${escapeHtml(item.artist || '')}</span></div>
            ${queued !== null ? `<button class="icon-btn" title="Remove from the queue">${icon('close', 13)}</button>` : ''}`;
        if (queued !== null) {
            r.querySelector('button').addEventListener('click', () => Player.removeFromQueue(queued));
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
            r.addEventListener('dblclick', () => Player.playQueuedNow(queued));
        }
        if (upcoming) r.addEventListener('dblclick', () => Player.playUpcoming(item));
        if (previous) r.addEventListener('dblclick', () => Player.playPrevious(item));
        r.addEventListener('contextmenu', (e) => window.Tracks && Tracks.showSongMenu(item, [item], e));
        return r;
    }

    function render() {
        const p = panel();
        if (!p || p.hidden) return;
        const now = window.getCurrentAudioItem ? getCurrentAudioItem() : null;
        const queued = Player.queue();
        const upcoming = Player.upcoming(40);
        const previous = Player.previous ? Player.previous(50) : [];
        p.innerHTML = `<div class="queue-panel__head"><h3>Up Next</h3>
            ${queued.length ? '<button class="btn btn-sm" id="q-clear">Clear</button>' : ''}
            <button class="icon-btn" id="q-close" title="Close">${icon('close', 15)}</button></div>
            <div class="queue-panel__list" id="q-list"></div>`;
        const list = el('q-list');
        const label = (t) => { const d = document.createElement('div'); d.className = 'queue-panel__label'; d.textContent = t; list.appendChild(d); };
        if (previous.length) { label('Played'); previous.forEach(it => list.appendChild(row(it, { previous: true }))); }
        let nowLabel = null;
        if (now) { label('Playing'); nowLabel = list.lastElementChild; list.appendChild(row(now, { now: true })); }
        if (queued.length) { label(`Queued · ${queued.length}`); queued.forEach((it, i) => list.appendChild(row(it, { queued: i }))); }
        if (upcoming.length) { label('Then, from the list'); upcoming.forEach(it => list.appendChild(row(it, { upcoming: true }))); }
        if (!now && !queued.length) list.innerHTML = '<div class="empty">Nothing is playing. Right-click a song: Play Next or Play Later.</div>';
        // the song playing sits at the top; the ones played before it are there when scrolling up
        if (nowLabel) list.scrollTop = nowLabel.offsetTop - list.offsetTop;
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
            if (open) render();
        },
        render,
    };
    window.QueuePanel = QueuePanel;
    window.addEventListener('vault-music-queue', render);
    window.addEventListener('vault-music-track', render);
    window.addEventListener('keydown', (e) => { if (e.code === 'Escape' && !panel().hidden && !el('dialog-root').childElementCount) QueuePanel.toggle(false); });
})();
