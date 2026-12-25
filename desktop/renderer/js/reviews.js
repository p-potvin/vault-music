/* Manual Reviews (Tools; docs/PLAN-20261206-SONG-VERSIONS.md, to-do 8): what the triage leaves to a person, one kind at
   a time. Right = nothing to fix; Wrong = the match or file is wrong (kept on the Wrong list to work from). Fixing is
   the song's own menu: Song Info, Match with MusicBrainz, Delete. GET / POST /api/v1/reviews. */
(function () {
    const PAGE = 50;
    let kind = null;
    let state = 'open';

    const songOf = (f) => LIB.byPath.get(String(f.path).replace(/\//g, '\\').toLowerCase()) || null;
    const nameOf = (p) => String(p).split(/[\\/]/).slice(-3).join(' › ');

    Views.reviews = async function () {
        const view = el('view');
        view.innerHTML = `<div class="row"><h1 class="view-title grow">Manual Reviews</h1>
            <div class="chips" id="rv-state">${[['open', 'To review'], ['wrong', 'Wrong'], ['done', 'Right']].map(([k, l]) => `<button class="chip${k === state ? ' active' : ''}" data-s="${k}">${l}</button>`).join('')}</div></div>
            <div class="chips" id="rv-kinds"></div><div id="rv-list" class="muted">Loading…</div>`;
        const here = () => el('rv-list');
        el('rv-state').addEventListener('click', (e) => { if (e.target.dataset.s) { state = e.target.dataset.s; Views.reviews(); } });
        let shown = 0;
        const load = async (first) => {
            const box = here();
            let d;
            try { d = await api(`/api/v1/reviews?${new URLSearchParams({ state, limit: String(PAGE), offset: String(first ? 0 : shown), ...(kind ? { kind } : {}) })}`); }
            catch (e) { if (box === here()) box.textContent = `Reviews unavailable: ${e.message}`; return; }
            if (!box || box !== here()) return;                 // another view meanwhile
            if (kind && !d.kinds.some(k => k.kind === kind)) { kind = null; if (d.kinds.length) { load(true); return; } }
            el('rv-kinds').innerHTML = [{ kind: '', label: 'All', count: d.kinds.reduce((n, k) => n + k.count, 0) }, ...d.kinds]
                .map(k => `<button class="chip${(kind || '') === k.kind ? ' active' : ''}" data-k="${escapeHtml(k.kind)}">${escapeHtml(k.label)} · ${k.count}</button>`).join('');
            if (first) { box.innerHTML = ''; box.classList.remove('muted'); shown = 0; }
            box.querySelector('.rv-more')?.remove();
            if (!d.items.length && first) { box.innerHTML = '<div class="empty">Nothing here.</div>'; return; }
            shown += d.items.length;
            d.items.forEach(f => box.appendChild(row(f)));
            if (shown < d.total) {
                const b = document.createElement('button');
                b.className = 'btn rv-more';
                b.textContent = `${shown} of ${d.total} · show more`;
                b.onclick = () => load(false);
                box.appendChild(b);
            }
        };
        const row = (f) => {
            const song = songOf(f);
            const r = document.createElement('div');
            r.className = 'rv-row';
            r.innerHTML = `<button class="icon-btn" data-a="play" title="Play" ${song ? '' : 'disabled'}>${icon('play', 16)}</button>
                <div class="rv-row__text"><div class="rv-row__name" title="${escapeHtml(f.path)}">${song ? `${escapeHtml(musicTitleOf(song))} <span class="muted">${escapeHtml(artistText(song.artist))}</span>` : escapeHtml(nameOf(f.path))}</div>
                <div class="muted">${escapeHtml(f.reason)}</div></div>
                ${f.recordingMbid ? `<a class="icon-btn" href="https://musicbrainz.org/recording/${escapeHtml(f.recordingMbid)}" target="_blank" rel="noopener" title="The match on musicbrainz.org">${icon('external-link', 15)}</a>` : ''}
                <button class="icon-btn" data-a="menu" title="The song's menu" ${song ? '' : 'disabled'}>${icon('more-h', 16)}</button>
                ${state === 'open' ? '<button class="btn btn-sm" data-m="done">Right</button><button class="btn btn-sm btn-danger" data-m="wrong">Wrong</button>' : '<button class="btn btn-sm" data-m="open">Review again</button>'}`;
            r.querySelector('[data-a="play"]').onclick = () => window.playAudio(song, [song], 0, 'reviews');
            r.querySelector('[data-a="menu"]').onclick = (e) => { e.stopPropagation(); Tracks.showSongMenu(song, [song], e); };
            r.addEventListener('contextmenu', (e) => { if (song) { e.preventDefault(); Tracks.showSongMenu(song, [song], e); } });
            r.querySelectorAll('[data-m]').forEach(b => b.addEventListener('click', async () => {
                try { await api('/api/v1/reviews', { method: 'POST', body: { ids: [f.id], state: b.dataset.m } }); r.remove(); shown -= 1; if (!here().querySelector('.rv-row')) load(true); }
                catch (e) { showToast(`Not saved: ${e.message}`, 'error'); }
            }));
            return r;
        };
        el('rv-kinds').addEventListener('click', (e) => { const b = e.target.closest('[data-k]'); if (b) { kind = b.dataset.k || null; load(true); } });
        load(true);
    };
})();
