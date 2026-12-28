/* Manual Reviews (Tools; docs/PLAN-20261206-SONG-VERSIONS.md, to-do 8): what the triage leaves to a person, one kind at a
   time. Each finding shows the file and the MusicBrainz entry it is matched to on lines of their own, and each kind has its
   own answers (michael, Sun 27 Dec 2026), sent by the server with what they mean. The answers are only kept: nothing acts
   on them yet. What is played here counts as no play and no skip (Player's `audition`). GET / POST /api/v1/reviews. */
(function () {
    const PAGE = 25;
    const STATES = [['open', 'To review'], ['change', 'To change'], ['keep', 'Kept']];
    let kind = null;
    let state = 'open';

    const plural = (n, one, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
    const time = (s) => (s == null ? '–' : formatDuration(Math.round(s)));
    const baseName = (p) => String(p).split(/[\\/]/).pop();
    const isPlaying = (id) => { const it = window.getCurrentAudioItem && getCurrentAudioItem(); return Boolean(it && it.id === id && getAudioPlaylist().isPlaying); };

    // ── playing ──
    /** Plays a file; the other copy of the song playing takes over where that one is (`same`: the ids of both). */
    function play(id, same) {
        const it = LIB.byId.get(id);
        if (!it) { showToast('This song is no longer in the library', 'error'); return; }
        const on = getCurrentAudioItem();
        if (on && on.id === id && Player.contextKey() === 'audition') { window.toggleAudioPlay(); return; }
        const a = window.getAudioElement();
        const at = on && same.includes(on.id) && Player.contextKey() === 'audition' ? a.currentTime : 0;
        if (at) a.addEventListener('loadedmetadata', () => { const now = getCurrentAudioItem(); if (now && now.id === id && at < a.duration - 5) a.currentTime = at; }, { once: true });
        window.playAudio(it, [it], 0, 'audition');
    }
    function paintPlaying() {
        const box = el('rv-list');
        if (!box) return;
        box.querySelectorAll('[data-play]').forEach((b) => {
            const on = isPlaying(b.dataset.play);
            if (b.classList.contains('is-on') === on) return;
            b.classList.toggle('is-on', on);
            b.innerHTML = icon(on ? 'pause' : 'play', 16);
            b.setAttribute('aria-label', on ? 'Pause' : 'Play');
        });
    }

    // ── lines ──
    /** A cell, marked when it is one of those that differ. */
    const cell = (cls, html, off) => `<div class="rv-cell rv-cell--${cls}${off ? ' is-off' : ''}"${off ? ' title="Differs"' : ''}>${html}</div>`;
    function cells(x, off = []) {
        return cell('title', escapeHtml(x.title || '–'), off.includes('title')) + cell('artist', escapeHtml(artistText(x.artist) || '–'), off.includes('artist'))
            + cell('album', x.album ? `${escapeHtml(x.album)}${x.year ? ` <span class="rv-dim">${escapeHtml(String(x.year))}</span>` : ''}${x.more ? ` <span class="rv-dim" title="It is also on ${plural(x.more, 'other release')}">+${x.more}</span>` : ''}` : '<span class="rv-dim">No album</span>')
            + cell('time', time(x.duration), off.includes('duration'));
    }
    function fileLine(x, buttons, pair) {
        const facts = [x.favorite && `<span class="rv-fact">${icon('heart', 11)} Favorite</span>`,
            x.playlists.length && `<span class="rv-fact rv-fact--list">${icon('list', 11)} In ${escapeHtml(x.playlists.slice(0, 3).join(', '))}${x.playlists.length > 3 ? ` and ${x.playlists.length - 3} more` : ''}</span>`,
            !x.mine && '<span class="rv-fact">Fetched for your taste pages</span>', pair && x.size && `<span class="rv-fact">${(x.size / 1048576).toFixed(1)} MB</span>`].filter(Boolean).join('');
        return `<div class="rv-line rv-line--file"><button class="icon-btn rv-play" data-play="${escapeHtml(x.id)}" aria-label="Play">${icon('play', 16)}</button>
            <span class="rv-what">File</span>${cells(x, x.off)}
            <div class="rv-side">${buttons}<button class="icon-btn" data-menu="${escapeHtml(x.id)}" title="The song's menu" aria-label="The song's menu">${icon('more-h', 16)}</button></div>
            <div class="rv-under" title="${escapeHtml(x.path)}"><span class="rv-name">${escapeHtml(baseName(x.path))}</span>${facts}</div></div>`;
    }
    function entryLine(x, what) {
        const link = x.mbid ? `<a class="icon-btn" href="https://musicbrainz.org/recording/${escapeHtml(x.mbid)}" target="_blank" rel="noopener" title="Open on musicbrainz.org" aria-label="Open on musicbrainz.org">${icon('external-link', 14)}</a>` : '<span></span>';
        const body = x.title ? cells(x, x.off) : `<div class="rv-cell rv-cell--all">${x.gone ? 'Not in the MusicBrainz copy' : 'The MusicBrainz copy does not answer'}</div>`;
        return `<div class="rv-line rv-line--entry">${link}<span class="rv-what">${what}</span>${body}<div class="rv-side"></div></div>`;
    }

    // ── a finding ──
    const button = (a) => `<button class="btn btn-sm" data-answer="${escapeHtml(a.key)}" title="${escapeHtml(a.says)}">${escapeHtml(a.label)}</button>`;
    function said(f, k) {
        const of = (role) => baseName((f.files.find(x => x.role === role) || {}).path);
        const m = /^(remove|fix)-(path|keep)$/.exec(f.answer);
        return m && f.files ? `${m[1] === 'remove' ? 'Remove' : 'Fix'} ${of(m[2])}` : (k.answers.find(a => a.key === f.answer) || {}).label || f.answer;
    }
    function note(f) {
        if (f.kind === 'live-own') return f.own ? `The studio version of “${escapeHtml(f.wanted)}” is in your Apple Music library.` : `“${escapeHtml(f.wanted)}” is not in your Apple Music library.`;
        if (f.unlink) return 'This song is not on MusicBrainz: Fix takes the wrong match off.';
        return '';
    }
    function folderBody(f) {
        const album = (a, what, now) => `<div class="rv-line rv-line--entry rv-line--album">${a.mbid ? `<a class="icon-btn" href="https://musicbrainz.org/release/${escapeHtml(a.mbid)}" target="_blank" rel="noopener" title="Open on musicbrainz.org" aria-label="Open on musicbrainz.org">${icon('external-link', 14)}</a>` : '<span></span>'}
            <span class="rv-what">${what}</span>${cell('title', escapeHtml(a.title || 'Unknown album'))}${cell('artist', escapeHtml(artistText(a.artist) || '–'))}
            ${cell('album', [a.year, a.tracks && plural(a.tracks, 'track')].filter(Boolean).join(' · ') || '–')}<div class="rv-cell rv-cell--fits${now ? ' is-off' : ''}">fits ${a.fits} of ${f.folder.songs}</div></div>`;
        const songs = f.songs.map(s => `<tr${s.mine ? '' : ' class="rv-dim"'}><td><button class="icon-btn rv-play" data-play="${escapeHtml(s.id)}" aria-label="Play">${icon('play', 16)}</button></td>
            <td title="${escapeHtml(baseName(s.path))}">${escapeHtml(s.title)}</td><td class="num">${time(s.duration)}</td>
            ${[s.match, ...(f.suggestedAlbum ? [s.suggested] : [])].map(m => (m && m.title ? `<td class="rv-entry${m.off.includes('title') ? ' is-off' : ''}">${escapeHtml(m.title)}${m.shared ? ' <span class="rv-dim" title="Another song of this folder has the same match">twice</span>' : ''}</td><td class="num rv-entry${m.off.includes('duration') ? ' is-off' : ''}">${time(m.duration)}</td>`
        : '<td class="rv-entry rv-dim">No match</td><td></td>')).join('')}</tr>`).join('');
        return `<div class="rv-line rv-line--file rv-line--album"><span></span><span class="rv-what">Folder</span>${cell('title', escapeHtml(f.folder.title))}${cell('artist', escapeHtml(artistText(f.folder.artist)))}${cell('album', plural(f.folder.songs, 'song'))}<div></div></div>
            ${album(f.album, 'Matched to', true)}${f.suggestedAlbum ? album(f.suggestedAlbum, 'Suggested') : ''}
            <details class="rv-songs"><summary>Show the ${plural(f.songs.length, 'song')}</summary><div class="rv-songs__scroll"><table><thead><tr><th></th><th>File</th><th class="num">Length</th><th>Matched to</th><th class="num">Length</th>${f.suggestedAlbum ? '<th>Suggested</th><th class="num">Length</th>' : ''}</tr></thead><tbody>${songs}</tbody></table></div></details>`;
    }
    function row(f, k, answered) {
        const r = document.createElement('article');
        r.className = 'rv';
        const open = state === 'open';
        const on = (role) => (open ? k.answers.filter(a => a.on === role).map(button).join('') : '');
        const pair = f.files && f.files.length > 1;
        const text = note(f);
        const head = [!kind && `<span class="rv-kind">${escapeHtml(k.label)}</span>`, text && `<span>${text}</span>`, f.was && `<span class="rv-dim">Before, you said “${f.was}”.</span>`].filter(Boolean).join('');
        r.innerHTML = `${head ? `<div class="rv-head">${head}</div>` : ''}
            ${f.songs ? folderBody(f) : `${f.files.map(x => fileLine(x, on(x.role), pair)).join('')}${f.match ? entryLine(f.match, 'Matched to') : ''}${f.suggested ? entryLine(f.suggested, 'Suggested') : ''}`}
            <div class="rv-answers">${open ? k.answers.filter(a => !a.on).map(button).join('') : `<span>Your answer: <b>${escapeHtml(said(f, k))}</b></span><button class="btn btn-sm" data-answer="">Review again</button>`}</div>`;
        const same = f.kind === 'duplicate' ? f.files.map(x => x.id) : [];
        r.addEventListener('click', async (e) => {
            const b = e.target.closest('button');
            if (!b) return;
            if (b.dataset.play) play(b.dataset.play, same);
            else if (b.dataset.menu) { const it = LIB.byId.get(b.dataset.menu); e.stopPropagation(); if (it) Tracks.showSongMenu(it, [it], e); else showToast('This song is no longer in the library', 'error'); }
            else if (b.dataset.answer !== undefined && !r.classList.contains('is-busy')) {
                r.classList.add('is-busy');
                try { await api('/api/v1/reviews', { method: 'POST', body: { ids: [f.id], answer: b.dataset.answer || null } }); }
                catch (err) { r.classList.remove('is-busy'); showToast(`Not saved: ${err.message}`, 'error'); return; }
                answered(r, f, b.dataset.answer);
            }
        });
        return r;
    }

    /** `songs` (ids) and `name`: only what is about these songs, opened from an album or an artist (Albums.copiesCue). */
    Views.reviews = async function ({ kind: asked = null, songs = null, name = '' } = {}) {
        if (songs) { kind = asked; state = 'open'; }
        el('view').innerHTML = `<div class="row"><h1 class="view-title grow">Manual Reviews</h1><div class="chips" id="rv-state"></div></div>
            <p class="muted rv-intro">Your answers are only saved for now: no song is changed or removed. <span id="rv-left"></span></p>
            ${songs ? `<div class="row"><span>Only ${escapeHtml(name)}</span><button class="btn btn-sm" id="rv-every">Show every review</button></div>` : ''}
            <div class="chips" id="rv-kinds"></div><div id="rv-about"></div><div id="rv-list" class="muted">Loading…</div>`;
        const box = el('rv-list');
        let last = null;                       // the last answer: the kinds and their counts
        let shown = 0;
        let asking = 0;
        const here = () => box.isConnected;
        const chips = () => {
            el('rv-state').innerHTML = STATES.map(([k, l]) => `<button class="chip${k === state ? ' active' : ''}" data-s="${k}">${l} · ${last.states[k]}</button>`).join('');
            el('rv-kinds').innerHTML = [{ kind: '', label: 'All', count: last.kinds.reduce((n, k) => n + k.count, 0) }, ...last.kinds]
                .map(k => `<button class="chip${(kind || '') === k.kind ? ' active' : ''}" data-k="${escapeHtml(k.kind)}">${escapeHtml(k.label)} · ${k.count}</button>`).join('');
        };
        const about = () => {
            const k = last.kinds.find(x => x.kind === kind);
            const says = k ? [...new Map(k.answers.map(a => [a.label, a])).values()] : [];
            el('rv-about').innerHTML = k ? `<div class="rv-about"><p>${escapeHtml(k.about)}</p>${state === 'open' ? `<p>${says.map(a => `<b>${escapeHtml(a.label)}</b> ${escapeHtml(a.says)}`).join('<span class="rv-dim"> · </span>')}</p>` : ''}</div>` : '';
        };
        const load = async (first) => {
            const turn = ++asking;
            let d;
            try { d = await api(`/api/v1/reviews?${new URLSearchParams({ state, limit: String(PAGE), offset: String(first ? 0 : shown), ...(kind ? { kind } : {}), ...(songs ? { songs: songs.slice(0, 400).join() } : {}) })}`, { timeout: 90000 }); }
            catch (e) { if (here() && turn === asking) { box.querySelector('.rv-more')?.remove(); box.insertAdjacentHTML(first ? 'afterbegin' : 'beforeend', `<div class="empty">The reviews did not come: ${escapeHtml(e.message)}</div>`); } return; }
            if (!here() || turn !== asking) return;             // another view or list meanwhile
            if (!d.states) { box.textContent = 'The server is older than this app: update it to use Manual Reviews.'; return; }
            last = d;
            if (kind && !d.kinds.some(k => k.kind === kind)) { kind = null; if (d.kinds.length) { load(true); return; } }
            chips();
            about();
            el('rv-left').textContent = d.left ? `${plural(d.left, 'question')} about songs that are not yours (nearly all fetched for your taste pages) ${d.left === 1 ? 'is' : 'are'} left out.` : '';
            if (first) { box.innerHTML = ''; box.classList.remove('muted'); shown = 0; }
            box.querySelector('.rv-more')?.remove();
            if (!d.items.length && first) { box.innerHTML = '<div class="empty">Nothing here.</div>'; return; }
            shown += d.items.length;
            const of = new Map(d.kinds.map(k => [k.kind, k]));
            for (const f of d.items) box.appendChild(row(f, of.get(f.kind), answered));
            if (shown < d.total) {
                const b = document.createElement('button');
                b.className = 'btn rv-more';
                b.textContent = `${shown} of ${d.total} · show more`;
                b.onclick = () => { b.disabled = true; load(false); };
                box.appendChild(b);
            }
            paintPlaying();
        };
        const answered = (r, f, answer) => {
            r.remove();
            if (f.kind === 'duplicate') {                    // the album's cue counts it no more; "Keep both" shows both
                for (const x of f.files) { const it = LIB.byId.get(x.id); if (it) { it.copyReview = Boolean(it.copyOf && !answer); if (answer === 'keep') delete it.copyOf; } }
            }
            if (!here()) return;
            shown -= 1;
            last.states[state] -= 1;
            last.states[!answer ? 'open' : answer === 'keep' ? 'keep' : 'change'] += 1;
            const k = last.kinds.find(x => x.kind === f.kind);
            if (k) k.count -= 1;
            last.total -= 1;
            chips();
            const more = box.querySelector('.rv-more');
            if (more) more.textContent = `${shown} of ${last.total} · show more`;
            if (!box.querySelector('.rv')) load(true);
        };
        const pick = (what) => { what(); box.innerHTML = 'Loading…'; box.classList.add('muted'); load(true); };
        if (songs) el('rv-every').onclick = () => { kind = null; App.go('reviews'); };
        el('rv-state').addEventListener('click', (e) => { const b = e.target.closest('[data-s]'); if (b) pick(() => { state = b.dataset.s; }); });
        el('rv-kinds').addEventListener('click', (e) => { const b = e.target.closest('[data-k]'); if (b) pick(() => { kind = b.dataset.k || null; }); });
        load(true);
    };

    document.addEventListener('DOMContentLoaded', () => { const a = window.getAudioElement(); for (const ev of ['play', 'pause', 'ended']) a.addEventListener(ev, () => setTimeout(paintPlaying, 0)); });
    window.addEventListener('vault-music-track', () => setTimeout(paintPlaying, 0));
})();
