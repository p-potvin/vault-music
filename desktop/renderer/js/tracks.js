/* ==========================================================================
   Track lists and the playlists sidebar — vault-explorer's js/audio.js (its Music tab), on vault-music's library.

   Kept from the Music tab: columns chosen with a right-click on the header (settings.musicColumns), long text that
   slides on hover, sorting (disc / track inside an album), covers (the user's picture, else one song picture or a
   2x2 collage of four albums, else an abstract cover in a hue from the name), the spectrum visualizer, Play All /
   Shuffle / filter, favorites, add-to-playlist, drag and drop onto a playlist, chunked rendering.

   Playlists come from vault-music: its shared playlists (the web UI's, editable here) and the Apple Music
   playlists of the library snapshot, matched to the files here by artist + title; songs not in the library are
   listed greyed out with a Request button (POST /api/v1/requests).
   ========================================================================== */
(function () {
    const CHUNK_SIZE = 100;
    const TRACK_PREFIX = /^(\d{1,2})\.? (.*)$/;
    const norm = (p) => String(p || '').replace(/\//g, '\\').toLowerCase();

    let sortBy = 'title';
    let sortDir = 1;
    let activeSortedTracks = [];
    let renderedCount = 0;
    let trackFilterTerm = '';
    let isVisualizerActive = false;
    let visualizerAnimId = null;
    let current = null;            // { key, title, kind, items, missing, pl }

    /** vault-raggae's clean_title for a file name: "05 05 X", "07. X", "19 X" -> X (a title from tags is kept). */
    function cleanTitle(stem) {
        let t = (stem || '').trim();
        let n = null;
        let m;
        while ((m = TRACK_PREFIX.exec(t))) {
            const k = parseInt(m[1], 10);
            const prefix = t.slice(0, t.length - m[2].length).trim();
            const doubled = (() => { const d = TRACK_PREFIX.exec(m[2]); return !!d && parseInt(d[1], 10) === k; })();
            if (n !== null) { if (k !== n) break; }
            else if (!(prefix.startsWith('0') || prefix.endsWith('.') || prefix.length === 2 || doubled)) break;
            n = k;
            t = m[2].trim();
        }
        return { title: t || stem, track: n };
    }
    function musicTitleOf(item) {
        if (!item) return '';
        if (item.title && !/^\?+$/.test(item.title)) return item.title;
        return cleanTitle((item.name || '').replace(/\.[^.]+$/, '')).title;
    }
    window.musicTitleOf = musicTitleOf;

    // ── Plays (the song's sidecar, counted by the player) ──
    window.addEventListener('vault-music-listening', (e) => {
        const { path, listening: l } = e.detail || {};
        const item = LIB.byPath.get(norm(path));
        if (!item || !l) return;
        Object.assign(item, { plays: l.plays || 0, skips: l.skips || 0, last_played: l.last_played || null });
        const row = document.querySelector(`.audio-track-row[data-path="${CSS.escape(norm(path))}"]`);
        if (row) for (const key of ['plays', 'skips', 'last_played']) {
            const cell = row.querySelector(`[data-col="${key}"] .mt-text`);
            if (cell) cell.textContent = cellText(key, item, 0);
        }
    });
    window.addEventListener('vault-music-track', (e) => {
        const p = e.detail && e.detail.item && norm(e.detail.item.path);
        document.querySelectorAll('.audio-track-row.is-current').forEach(r => r.classList.remove('is-current'));
        if (p) {
            const row = document.querySelector(`.audio-track-row[data-path="${CSS.escape(p)}"]`);
            if (row) row.classList.add('is-current');
        }
    });

    // ── Covers ──
    function hashOf(text) {
        let h = 2166136261;
        for (const ch of text || '') { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619); }
        return h >>> 0;
    }
    function artOf(it) { return it.artFile ? fileUrl(it.artFile) : (it.coverUrl || null); }
    function coverParts(key, items) {
        const assigned = SETTINGS.playlistCovers || {};
        if (key && assigned[key]) return { kind: 'image', srcs: [fileUrl(assigned[key])] };
        const byAlbum = new Map();
        for (const it of items || []) {
            const art = artOf(it);
            if (!art) continue;
            const album = (it.album || art).toLowerCase();
            if (!byAlbum.has(album)) byAlbum.set(album, art);
            if (byAlbum.size >= 4) break;
        }
        const arts = [...byAlbum.values()];
        if (arts.length >= 4) return { kind: 'collage', srcs: arts.slice(0, 4) };
        if (arts.length) return { kind: 'image', srcs: [arts[0]] };
        return { kind: 'abstract' };
    }
    function abstractStyle(name) {
        const h = hashOf(name);
        const hue = h % 360;
        const top = `hsl(${hue}, 45%, 22%)`, mid = `hsl(${(hue + 25) % 360}, 55%, 62%)`, low = `hsl(${(hue + 50) % 360}, 60%, 86%)`;
        const bars = [];
        for (let i = 0; i < 8; i++) {
            const stop = 25 + (((h >>> (i * 3)) & 31) * 1.5);
            bars.push(`linear-gradient(180deg, transparent ${stop}%, ${mid} ${Math.min(stop + 22, 96)}%, ${low} 100%) ${(i * 100 / 7).toFixed(1)}% 0 / 12.5% 100% no-repeat`);
        }
        return `background: ${bars.join(', ')}, linear-gradient(180deg, ${top} 0%, ${top} 35%, ${mid} 80%, ${low} 100%);`;
    }
    /** The cover as HTML for a box of any size; `withName` writes the name in the top-left corner. */
    function coverHtml(key, items, name, withName) {
        const c = coverParts(key, items);
        const img = (src) => `<img src="${escapeHtml(src)}" alt="" draggable="false" loading="lazy" onerror="this.style.visibility='hidden'">`;
        if (c.kind === 'collage') return `<div class="mt-cover mt-cover--collage">${c.srcs.map(img).join('')}</div>`;
        if (c.kind === 'image') return `<div class="mt-cover">${img(c.srcs[0])}</div>`;
        return `<div class="mt-cover mt-cover--abstract" style="${abstractStyle(name)}">${withName ? `<span class="mt-cover__name">${escapeHtml(name)}</span>` : ''}</div>`;
    }
    async function assignCover(key) {
        const file = await window.vm.pickImage();
        if (!file) return;
        SETTINGS.playlistCovers = { ...(SETTINGS.playlistCovers || {}), [key]: file };
        await saveSettings();
        showToast('Playlist cover updated', 'success');
        refresh();
    }
    async function removeCover(key) {
        if (!(SETTINGS.playlistCovers || {})[key]) return;
        delete SETTINGS.playlistCovers[key];
        await saveSettings();
        showToast('Playlist cover reset to default');
        refresh();
    }

    // ── Playlists ──
    function matchApple(pl) {
        const items = [];
        const missing = [];
        const seen = new Set();
        for (const t of pl.tracks || []) {
            const k = `${normKey(t.artist)}|${normKey(t.title)}`;
            let it = LIB.byArtistTitle.get(k);
            if (!it) {
                const same = LIB.byTitle.get(normKey(t.title)) || [];
                if (same.length === 1 && normKey(same[0].artist).split(' ').some(w => w.length > 2 && normKey(t.artist).includes(w))) it = same[0];
            }
            if (it && !seen.has(it.id)) { seen.add(it.id); items.push(it); }
            else if (!it) missing.push({ title: t.title, artist: t.artist, album: t.album, missing: true, path: `missing:${k}` });
        }
        return { items, missing };
    }

    /** Every playlist the sidebar and the Playlists view show, by key. */
    function getPlaylists() {
        const lists = new Map();
        lists.set('all', { key: 'all', name: 'All Music', kind: 'Library', items: LIB.items });
        // every song marked ★, kept up to date (operator, Tue 01 Dec 2026)
        const favs = (SETTINGS.favorites || []).map(p => LIB.byPath.get(norm(p))).filter(Boolean);
        lists.set('favorites', { key: 'favorites', name: 'Favorites', kind: 'Library', items: favs, favorites: true });
        for (const p of LIB.shared) {
            const items = (p.trackIds || []).map(id => LIB.byId.get(id)).filter(Boolean);
            lists.set(`pl:${p.id}`, { key: `pl:${p.id}`, name: p.name, kind: 'Playlist', items, user: true, plId: p.id });
        }
        // For You / Discover (views.js loads them from the taste profile): library songs by vw_id, the others as missing
        for (const [key, d] of LIB.dynamic) {
            const items = [];
            const missing = [];
            const all = [];                  // the ranked order, songs not in the library in their place
            for (const r of d.raw || []) {
                const it = r.vw_id && LIB.byVw.get(r.vw_id);
                const row = it || (r.title ? { title: r.title, artist: r.artist, album: r.album, missing: true, path: `missing:${r.key || r.vw_id || r.title}` } : null);
                if (!row) continue;
                (it ? items : missing).push(row);
                all.push(row);
            }
            lists.set(key, { key, name: d.name, kind: d.kind, items, missing, all, ordered: true, nav: key, dynamic: true });
        }
        for (const p of LIB.apple) {
            const key = `apple:${p.id}`;
            if (!p._match) p._match = matchApple(p);
            lists.set(key, { key, name: p.name, kind: 'Apple Music Playlist', items: p._match.items, missing: p._match.missing, apple: p, total: p.trackCount });
        }
        return lists;
    }
    window.getPlaylists = getPlaylists;

    async function reloadShared() {
        try { LIB.shared = await api('/api/v1/profiles/playlists/all'); } catch (e) { showToast(`Playlists: ${e.message}`, 'error'); }
    }

    async function createPlaylist(initialName, initialItems = []) {
        const name = (typeof initialName === 'string' && initialName.trim()) ? initialName.trim() : await showPromptDialog('New playlist name:', '');
        if (!name || !name.trim()) return null;
        try {
            const pl = await api('/api/v1/profiles/playlists', { method: 'POST', body: { name: name.trim(), trackIds: initialItems.map(i => i.id) } });
            await reloadShared();
            showToast(`Playlist "${name.trim()}" created`, 'success');
            App.open(`pl:${pl.id}`);
            return pl;
        } catch (e) {
            showToast(`Could not create playlist: ${e.message}`, 'error');
            return null;
        }
    }
    async function renamePlaylist(plId, oldName) {
        const name = await showPromptDialog('Rename playlist:', oldName);
        if (!name || !name.trim() || name.trim() === oldName) return;
        await api(`/api/v1/profiles/playlists/${plId}`, { method: 'PUT', body: { name: name.trim() } });
        await reloadShared();
        showToast(`Playlist renamed to "${name.trim()}"`, 'success');
        refresh();
    }
    async function deletePlaylist(plId, name) {
        const ok = await showConfirmDialog(`Delete the playlist "${name}"? Its songs stay in the library.`, 'Delete Playlist', 'Delete', true);
        if (!ok) return;
        await api(`/api/v1/profiles/playlists/${plId}`, { method: 'DELETE' });
        await reloadShared();
        showToast(`Playlist "${name}" deleted`);
        if (current && current.key === `pl:${plId}`) App.open('all'); else refresh();
    }
    async function addToPlaylist(plId, items) {
        for (const it of items) {
            await api(`/api/v1/profiles/playlists/${plId}/tracks`, { method: 'POST', body: { trackId: it.id } });
            if (window.logListeningEvent) window.logListeningEvent('playlist_add', it);
        }
        await reloadShared();
    }
    async function removeFromPlaylist(plId, item) {
        await api(`/api/v1/profiles/playlists/${plId}/tracks/${item.id}`, { method: 'DELETE' });
        if (window.logListeningEvent) window.logListeningEvent('playlist_remove', item);
        await reloadShared();
        showToast(`Removed "${musicTitleOf(item)}" from the playlist`);
        refresh();
    }

    /**
     * The song menu's "Add to Playlist" (operator, Tue 01 Dec 2026): a new one, the 3 playlists changed last, then
     * every other one by name. A playlist that already has the song is ticked.
     */
    function playlistSubmenu(item) {
        const entry = (p) => {
            const has = (p.trackIds || []).includes(item.id);
            return {
                label: p.name,
                check: has,
                onClick: async () => {
                    if (has) { showToast(`Already in "${p.name}"`); return; }
                    try {
                        await addToPlaylist(p.id, [item]);
                    } catch (e) {
                        showToast(`Could not add to "${p.name}": ${e.message}`, 'error');
                        return;
                    }
                    showToast(`Added to "${p.name}"`, 'success');
                    if (current && current.key === `pl:${p.id}`) refresh(); else renderSidebar();
                },
            };
        };
        const byRecent = [...LIB.shared].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
        const recent = byRecent.slice(0, 3);
        const rest = byRecent.slice(3).sort((a, b) => String(a.name).localeCompare(String(b.name), undefined, { sensitivity: 'base' }));
        // "+ New playlist…" first (operator, Tue 01 Dec 2026)
        const out = [{ label: '+ New playlist…', accent: true, onClick: () => createPlaylist(null, [item]) }, 'sep'];
        if (!recent.length) out.push({ none: 'No playlists yet' });
        else out.push({ heading: 'Recently changed' }, ...recent.map(entry));
        if (rest.length) out.push('sep', ...rest.map(entry));
        return out;
    }

    function showSongMenu(item, playable, ev) {
        const fav = isFavorite(item);
        const items = [
            { label: 'Play', onClick: () => window.playAudio(item, playable, playable.indexOf(item)) },
            { label: 'Add to Playlist', submenu: () => playlistSubmenu(item) },
            { label: fav ? 'Remove from Favorites' : 'Add to Favorites', onClick: () => { toggleFavorite(item); afterFavorite(item); } },
        ];
        if (current && current.user) items.push({ label: 'Remove from this Playlist', onClick: () => removeFromPlaylist(current.plId, item) });
        items.push(
            'sep',
            { label: `Go to Album "${item.album || '?'}"`, onClick: () => App.open(`album:${albumKeyOf(item)}`) },
            { label: `Go to Artist "${item.artist || '?'}"`, onClick: () => App.open(`artist:${item.artist}`) },
            'sep',
            { label: 'Song Info', onClick: () => showSongInfo(item) },
            { label: 'Match with MusicBrainz', onClick: () => App.go('musicbrainz', { trackId: item.id }) },
            { label: 'Show in Explorer', onClick: () => window.vm.showInFolder(item.path) },
        );
        showMenu(ev, items);
    }

    // ── Song Info (operator, Tue 01 Dec 2026): the file, its tags, plays, ids, and the MusicBrainz match ──
    async function showSongInfo(item) {
        const kv = (label, value, { mono = false, href = null } = {}) => {
            if (value === undefined || value === null || value === '' || (Array.isArray(value) && !value.length)) return '';
            const text = escapeHtml(Array.isArray(value) ? value.join(', ') : String(value));
            const inner = href ? `<a href="${escapeHtml(href)}" target="_blank" rel="noreferrer">${text}</a>` : text;
            return `<dt>${escapeHtml(label)}</dt><dd${mono ? ' class="mono"' : ''}>${inner}</dd>`;
        };
        const mb = (kind, id) => (id ? { mono: true, href: `https://musicbrainz.org/${kind}/${id}` } : {});
        const section = (title, rows) => (rows.join('') ? `<div class="info-section">${escapeHtml(title)}</div><dl class="info-grid">${rows.join('')}</dl>` : '');
        const when = (v) => { if (!v) return null; const d = new Date(typeof v === 'number' && v < 1e12 ? v * 1000 : v); return isNaN(d) ? null : d.toLocaleString(); };
        const art = artOf(item);
        const inLists = LIB.shared.filter(p => (p.trackIds || []).includes(item.id)).map(p => p.name);

        const render = (disk, lookup) => {
            const aj = (disk && disk.albumJson) || {};
            const ajm = aj.musicbrainz || {};
            const ajTrack = (aj.tracks || []).find(t => t.file && item.name && t.file.toLowerCase() === item.name.toLowerCase()) || {};
            const an = (disk && disk.albumNfo) || {};
            const arn = (disk && disk.artistNfo) || {};
            const m = lookup && lookup.match;
            const listening = (disk && disk.sidecar && disk.sidecar.listening) || {};
            return `
                <div class="info-head">
                    ${art ? `<img src="${escapeHtml(art)}" alt="">` : '<div class="info-noart"></div>'}
                    <div><h3>${escapeHtml(musicTitleOf(item))}</h3>
                    <p class="muted">${escapeHtml([item.artist, item.album].filter(Boolean).join(' — '))}</p></div>
                </div>
                ${section('File', [
                    kv('Path', item.path, { mono: true }),
                    kv('Kind', cellText('codec', item, 0)),
                    kv('Duration', item.duration ? formatDuration(item.duration) : null),
                    kv('Bit rate', item.bitrate ? `${Math.round(item.bitrate / 1000)} kbps` : null),
                    kv('Sample rate', item.sample_rate ? `${(item.sample_rate / 1000).toFixed(1)} kHz` : null),
                    kv('Channels', item.channels),
                    kv('Size', item.size ? `${formatBytes(item.size)} (${Number(item.size).toLocaleString()} bytes)` : null),
                    kv('Date added', when(item.mtime)),
                    kv('Created', disk && disk.file ? when(disk.file.created) : null),
                    kv('Modified', disk && disk.file ? when(disk.file.modified) : null),
                    kv('Plays from', item.local ? 'This PC (disk)' : `Streamed: ${item.src || ''}`),
                    kv('Sidecar', disk && disk.sidecar ? disk.sidecar.file : null, { mono: true }),
                ])}
                ${section('Tags', [
                    kv('Title', item.title), kv('Artist', item.artist), kv('Album', item.album), kv('Album artist', item.album_artist),
                    kv('Track', item.track), kv('Disc', item.disc), kv('Year', item.year), kv('Genre', item.genre),
                ])}
                ${section('Listening', [
                    kv('Plays', String(item.plays || 0)), kv('Skips', String(item.skips || 0)),
                    kv('Last played', when(item.last_played)), kv('Last skipped', when(listening.last_skipped)),
                    kv('Favorite', isFavorite(item) ? 'Yes' : 'No'), kv('In playlists', inLists),
                ])}
                ${section('Identifiers', [
                    kv('vault-music id', item.id, { mono: true }), kv('Album id', item.albumId, { mono: true }),
                    kv('vault-raggae vw_id', item.vw_id, { mono: true }),
                    kv('Media index id', disk && disk.sidecar && disk.sidecar.vw ? disk.sidecar.vw.id : null, { mono: true }),
                ])}
                ${section('MusicBrainz recording (reference lookup)', lookup === undefined ? [kv('Status', 'Looking it up…')]
                    : !m ? [kv('Status', lookup && lookup.error ? lookup.error : 'No recording matched')]
                    : [
                        kv('Title', m.title), kv('Artist', m.artist), kv('Artist MBID', m.artistMbid, mb('artist', m.artistMbid)),
                        kv('Length', m.length ? formatDuration(m.length > 20000 ? m.length / 1000 : m.length) : null),
                        kv('Recording MBID', m.recordingMbid, mb('recording', m.recordingMbid)),
                        kv('Release', m.album), kv('Release MBID', m.releaseMbid, mb('release', m.releaseMbid)),
                        kv('Release group MBID', m.releaseGroupMbid, mb('release-group', m.releaseGroupMbid)),
                        kv('Type', m.releaseType), kv('Release date', m.releaseDate), kv('Original year', m.originalYear),
                        kv('Country', m.country),
                        kv('Track', m.trackNumber ? `${m.trackNumber}${m.trackCount ? ` of ${m.trackCount}` : ''}` : null),
                        kv('Disc', m.discNumber), kv('Genres', m.genres),
                    ])}
                ${section('MusicBrainz match on disk (album.json / album.nfo / artist.nfo)', [
                    kv('Album', aj.album || an.title), kv('Artist', aj.artist || an.artist),
                    kv('Release date', aj.releaseDate || an.releasedate || an.premiered), kv('Genres', aj.genres || an.genre),
                    kv('Release MBID', ajm.releaseMbid || an.musicbrainzalbumid, mb('release', ajm.releaseMbid || an.musicbrainzalbumid)),
                    kv('Release group MBID', ajm.releaseGroupMbid, mb('release-group', ajm.releaseGroupMbid)),
                    kv('Artist MBID', ajm.artistMbid || an.musicbrainzartistid || arn.musicbrainzartistid,
                        mb('artist', ajm.artistMbid || an.musicbrainzartistid || arn.musicbrainzartistid)),
                    kv('Recording MBID (this file)', ajTrack.recordingMbid, mb('recording', ajTrack.recordingMbid)),
                    kv('Artist country', arn.country),
                ])}`;
        };

        const back = showHtmlDialog(render(null, undefined), 'dialog--info');
        const body = () => back.querySelector('.dialog');
        const paint = (disk, lookup) => {
            if (!back.isConnected) return;
            const buttons = body().querySelector(':scope > .row');
            body().innerHTML = render(disk, lookup);
            body().appendChild(buttons);
        };
        const disk = item.local ? await window.vm.songInfo(item.path).catch(() => null) : null;
        paint(disk, undefined);
        const tags = new URLSearchParams();
        for (const [k, v] of [['title', musicTitleOf(item)], ['artist', item.artist], ['album', item.album], ['track', item.track]]) if (v) tags.set(k, v);
        const lookup = await api(`/api/v1/metadata/lookup/${encodeURIComponent(item.id)}?${tags}`, { timeout: 30000 }).catch(e => ({ error: e.message }));
        paint(disk, lookup);
    }

    /** After ★ changes: the Favorites list re-renders, elsewhere its count in the sidebar. */
    function afterFavorite(item) {
        if (current && current.key === 'favorites') refresh();
        else {
            const row = document.querySelector(`.audio-track-row[data-path="${CSS.escape(norm(item.path))}"] .mt-cell--favorite .mt-icon-btn`);
            if (row) row.classList.toggle('is-on', isFavorite(item));
            renderSidebar();
        }
    }

    function showPlaylistContextMenu(pl, ev) {
        const items = [];
        if (pl.user) items.push({ label: 'Rename Playlist', onClick: () => renamePlaylist(pl.plId, pl.name) });
        items.push({ label: 'Change Cover Image', onClick: () => assignCover(pl.key) });
        if ((SETTINGS.playlistCovers || {})[pl.key]) items.push({ label: 'Reset Cover to Default', onClick: () => removeCover(pl.key) });
        if (pl.apple) items.push({ label: 'Copy to an editable playlist', onClick: () => createPlaylist(pl.name, pl.items) });
        if (pl.user) items.push('sep', { label: 'Delete Playlist', danger: true, onClick: () => deletePlaylist(pl.plId, pl.name) });
        showMenu(ev, items, 'playlist-ctx-menu');
    }

    function toggleFavorite(item) {
        const favs = new Set(SETTINGS.favorites || []);
        if (favs.has(item.path)) favs.delete(item.path); else favs.add(item.path);
        SETTINGS.favorites = [...favs];
        saveSettings();
        if (window.logListeningEvent) window.logListeningEvent(favs.has(item.path) ? 'favorite' : 'unfavorite', item);
        return favs.has(item.path);
    }
    const isFavorite = (item) => (SETTINGS.favorites || []).includes(item.path);
    window.isFavorite = isFavorite;

    async function requestTrack(t) {
        try {
            const r = await api('/api/v1/requests', { method: 'POST', body: { kind: 'track', artist: t.artist, title: t.title, album: t.album || undefined, source: 'vault-music-desktop' } });
            showToast(r.duplicate ? `"${t.title}" is already requested` : `Requested "${t.title}"`, 'success');
        } catch (e) {
            showToast(`Request failed: ${e.message}`, 'error');
        }
    }

    async function requestMissingAlbums(pl) {
        let sugg;
        try {
            sugg = await api('/api/v1/downloads/apple-music-local/suggestions', { method: 'POST', body: { playlist: pl.apple, maxAlbums: 50 } });
        } catch (e) {
            showToast(`Suggestions: ${e.message}`, 'error');
            return;
        }
        const albums = (sugg.albums || []).filter(a => a.artist && a.album);
        if (!albums.length) { showToast('Nothing missing from this playlist'); return; }
        const ok = await showConfirmDialog(
            `${albums.length} album(s) have songs missing from the library:\n\n${albums.slice(0, 12).map(a => `• ${a.artist} — ${a.album} (${a.missingCount} missing)`).join('\n')}${albums.length > 12 ? `\n… and ${albums.length - 12} more` : ''}\n\nEach is searched and grabbed automatically, one at a time.`,
            'Request missing albums', `Request ${albums.length}`);
        if (!ok) return;
        let n = 0;
        for (const a of albums) {
            try {
                await api('/api/v1/requests', { method: 'POST', body: { kind: 'album', artist: a.artist, album: a.album, trackCount: a.totalTracks, source: 'vault-music-desktop' } });
                n++;
            } catch (_) {}
        }
        showToast(`${n} album request(s) queued`, 'success');
    }

    // ── Columns ──
    const COLUMN_DEFS = [
        { key: 'index', label: '#', width: '36px', fixed: true },
        { key: 'art', label: '', width: '40px', fixed: true },
        { key: 'title', label: 'Title', width: 'minmax(180px, 2.2fr)', sortable: true, text: true },
        { key: 'artist', label: 'Artist', width: 'minmax(110px, 1fr)', sortable: true, text: true, link: 'artist' },
        { key: 'album', label: 'Album', width: 'minmax(110px, 1fr)', sortable: true, text: true, link: 'album' },
        { key: 'album_artist', label: 'Album Artist', width: 'minmax(100px, 0.9fr)', sortable: true, text: true, link: 'album_artist' },
        { key: 'track', label: 'Track', width: '50px', sortable: true, num: true },
        { key: 'disc', label: 'Disc', width: '44px', sortable: true, num: true },
        { key: 'year', label: 'Year', width: '52px', sortable: true, num: true },
        { key: 'genre', label: 'Genre', width: 'minmax(80px, 0.6fr)', sortable: true, text: true },
        { key: 'duration', label: 'Time', width: '56px', sortable: true, num: true },
        { key: 'plays', label: 'Plays', width: '50px', sortable: true, num: true },
        { key: 'skips', label: 'Skips', width: '50px', sortable: true, num: true },
        { key: 'last_played', label: 'Last Played', width: '96px', sortable: true },
        { key: 'mtime', label: 'Date Added', width: '96px', sortable: true },
        { key: 'size', label: 'Size', width: '70px', sortable: true, num: true },
        { key: 'bitrate', label: 'Bit Rate', width: '76px', sortable: true, num: true },
        { key: 'codec', label: 'Kind', width: '56px', sortable: true, text: true },
        { key: 'sample_rate', label: 'Sample Rate', width: '84px', sortable: true, num: true },
        { key: 'favorite', label: '★', width: '28px', sortable: false },
        { key: 'actions', label: '', width: '52px', fixed: true },
    ];
    const DEFAULT_COLUMNS = ['index', 'title', 'artist', 'album', 'duration', 'plays', 'mtime', 'favorite', 'actions'];
    const NUMERIC_COLS = new Set(COLUMN_DEFS.filter(c => c.num).map(c => c.key));

    function visibleColumns() {
        const saved = Array.isArray(SETTINGS.musicColumns) && SETTINGS.musicColumns.length ? SETTINGS.musicColumns : DEFAULT_COLUMNS;
        const want = new Set(saved);
        return COLUMN_DEFS.filter(c => c.fixed || want.has(c.key));
    }
    function saveColumns(keys) {
        SETTINGS.musicColumns = keys;
        saveSettings();
        refresh();
    }
    function showColumnMenu(ev) {
        const shown = new Set(visibleColumns().map(c => c.key));
        const items = COLUMN_DEFS.filter(c => !c.fixed).map(c => ({
            label: c.key === 'favorite' ? 'Favorite' : c.label,
            check: shown.has(c.key),
            keepOpen: true,
            onClick: (r) => {
                if (shown.has(c.key)) shown.delete(c.key); else shown.add(c.key);
                r.querySelector('.mt-menu__check').textContent = shown.has(c.key) ? '✓' : '';
                saveColumns(COLUMN_DEFS.filter(d => !d.fixed && shown.has(d.key)).map(d => d.key));
            },
        }));
        items.push('sep', { label: 'Reset to default columns', onClick: () => saveColumns([...DEFAULT_COLUMNS]) });
        showMenu(ev, items, 'audio-col-menu');
    }

    // ── Cells ──
    function shortDate(v) {
        if (!v) return '—';
        const d = typeof v === 'number' ? new Date(v > 1e12 ? v : v * 1000) : new Date(v);
        return isNaN(d) ? '—' : d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: '2-digit' });
    }
    function cellText(key, item, idx) {
        if (item.missing && !['index', 'title', 'artist', 'album'].includes(key)) return '';
        switch (key) {
            case 'index': return String(idx + 1);
            case 'title': return musicTitleOf(item);
            case 'artist': return item.artist || 'Unknown';
            case 'duration': return item.duration ? formatDuration(item.duration) : '--:--';
            case 'plays': return String(item.plays || 0);
            case 'skips': return String(item.skips || 0);
            case 'last_played': return item.last_played ? shortDate(item.last_played) : '—';
            case 'mtime': return shortDate(item.mtime);
            case 'size': return item.size ? formatBytes(item.size) : '—';
            case 'bitrate': return item.bitrate ? `${Math.round(item.bitrate / 1000)} kbps` : '—';
            case 'sample_rate': return item.sample_rate ? `${(item.sample_rate / 1000).toFixed(1)} kHz` : '—';
            case 'codec': return (item.codec || (item.name || '').split('.').pop() || '').toUpperCase();
            default: return item[key] !== undefined && item[key] !== null ? String(item[key]) : '';
        }
    }
    function sortValue(key, it) {
        switch (key) {
            case 'title': return musicTitleOf(it).toLowerCase();
            case 'artist': return (it.artist || '').toLowerCase();
            case 'last_played': return it.last_played || '';
            case 'mtime': return it.mtime || 0;
            default: {
                const v = it[key];
                if (v === undefined || v === null) return NUMERIC_COLS.has(key) ? -1 : '';
                return typeof v === 'string' ? v.toLowerCase() : v;
            }
        }
    }
    function sortItems(items) {
        return [...items].sort((a, b) => {
            const va = sortValue(sortBy, a), vb = sortValue(sortBy, b);
            if (va < vb) return -1 * sortDir;
            if (va > vb) return 1 * sortDir;
            const da = (a.disc || 0) - (b.disc || 0);
            if (da) return da;
            return (a.track || 0) - (b.track || 0);
        });
    }
    function bindSlide(cell) {
        const text = cell.firstElementChild;
        cell.addEventListener('mouseenter', () => {
            const over = text.scrollWidth - cell.clientWidth;
            if (over > 2) {
                text.style.setProperty('--mt-shift', `-${over + 6}px`);
                text.style.setProperty('--mt-time', `${Math.max(2, over / 40).toFixed(1)}s`);
                text.classList.add('mt-slide');
            }
        });
    }

    // ── Rows ──
    function renderTrackRowsChunk(startIndex, count) {
        const tracklist = el('audio-tracklist');
        if (!tracklist) return;
        const cols = visibleColumns();
        const grid = cols.map(c => c.width).join(' ');
        const endIndex = Math.min(startIndex + count, activeSortedTracks.length);
        const fragment = document.createDocumentFragment();
        const playing = window.getCurrentAudioItem ? window.getCurrentAudioItem() : null;
        const playable = activeSortedTracks.filter(t => !t.missing);

        for (let idx = startIndex; idx < endIndex; idx++) {
            const item = activeSortedTracks[idx];
            const row = document.createElement('div');
            row.className = 'audio-track-row' + (item.missing ? ' is-missing' : '') + (playing && norm(playing.path) === norm(item.path) ? ' is-current' : '');
            row.dataset.path = norm(item.path);
            row.style.gridTemplateColumns = grid;
            for (const col of cols) {
                if (col.key === 'actions') { row.appendChild(actionsCell(item)); continue; }
                if (col.key === 'favorite') { row.appendChild(favoriteCell(item)); continue; }
                if (col.key === 'art') { row.appendChild(artCell(item)); continue; }
                const cell = document.createElement('span');
                cell.className = `mt-cell mt-cell--${col.key}${col.num ? ' mt-cell--num' : ''}`;
                cell.dataset.col = col.key;
                const target = col.link && !item.missing ? linkTarget(col.link, item) : null;
                const text = document.createElement(target ? 'a' : 'span');
                text.className = 'mt-text' + (target ? ' mt-link' : '');
                text.textContent = cellText(col.key, item, idx);
                if (target) {
                    text.href = '#';
                    text.title = target.title;
                    text.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); App.open(target.key); });
                    text.addEventListener('dblclick', (e) => e.stopPropagation());
                }
                cell.appendChild(text);
                if (col.text) bindSlide(cell);
                row.appendChild(cell);
            }
            if (!item.missing) {
                row.draggable = true;
                row.addEventListener('dragstart', (e) => e.dataTransfer.setData('text/vault-track', item.id));
                row.addEventListener('dblclick', () => window.playAudio(item, playable, playable.indexOf(item)));
                row.addEventListener('contextmenu', (e) => showSongMenu(item, playable, e));
            }
            fragment.appendChild(row);
        }
        tracklist.appendChild(fragment);
        renderedCount = endIndex;
    }

    /** The artist's or the record's page for a cell (operator, Mon 30 Nov 2026: links in the track lists). */
    function linkTarget(kind, item) {
        if (kind === 'album') {
            return item.album ? { key: `album:${albumKeyOf(item)}`, title: `Go to the record "${item.album}"` } : null;
        }
        const name = kind === 'album_artist' ? (item.album_artist || item.artist) : item.artist;
        return name ? { key: `artist:${name}`, title: `Go to ${name}` } : null;
    }

    /** The song's cover, small, between # and Title. */
    function artCell(item) {
        const cell = document.createElement('span');
        cell.className = 'mt-cell mt-cell--art';
        const src = item.missing ? null : artOf(item);
        if (src) {
            const img = document.createElement('img');
            img.src = src;
            img.alt = '';
            img.loading = 'lazy';
            img.draggable = false;
            img.onerror = () => { img.remove(); cell.classList.add('is-empty'); };
            cell.appendChild(img);
        } else {
            cell.classList.add('is-empty');
        }
        return cell;
    }

    function favoriteCell(item) {
        const wrap = document.createElement('span');
        wrap.className = 'mt-cell mt-cell--favorite';
        if (item.missing) return wrap;
        const btn = document.createElement('button');
        btn.className = 'mt-icon-btn' + (isFavorite(item) ? ' is-on' : '');
        btn.title = 'Favorite';
        btn.textContent = '★';
        btn.addEventListener('click', (e) => { e.stopPropagation(); btn.classList.toggle('is-on', toggleFavorite(item)); afterFavorite(item); });
        wrap.appendChild(btn);
        return wrap;
    }

    function actionsCell(item) {
        const actions = document.createElement('span');
        actions.className = 'mt-cell mt-cell--actions';
        if (item.missing) {
            const req = document.createElement('button');
            req.className = 'btn btn-sm';
            req.textContent = 'Request';
            req.title = 'Search and download this song (POST /api/v1/requests)';
            req.addEventListener('click', (e) => { e.stopPropagation(); requestTrack(item); });
            actions.appendChild(req);
            return actions;
        }
        // no + button any more: Add to Playlist is in the song's right-click menu (operator, Tue 01 Dec 2026)
        if (current && current.user) {
            const rm = document.createElement('button');
            rm.className = 'mt-icon-btn mt-icon-btn--danger';
            rm.title = 'Remove from this Playlist';
            rm.textContent = '✕';
            rm.addEventListener('click', (e) => { e.stopPropagation(); removeFromPlaylist(current.plId, item); });
            actions.appendChild(rm);
        }
        return actions;
    }

    function longDuration(secs) {
        const h = Math.floor(secs / 3600), m = Math.round((secs % 3600) / 60);
        const part = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
        if (h >= 1) return m ? `${part(h, 'hour')}, ${part(m, 'minute')}` : part(h, 'hour');
        return part(Math.max(1, m), 'minute');
    }

    function albumKeyOf(it) { return `${normKey(it.album_artist || it.artist)}|${normKey(it.album)}`; }
    window.albumKeyOf = albumKeyOf;

    /**
     * Renders a track list into #view: `spec` = { key, name, kind, items, missing?, user?, plId?, apple? }.
     */
    let sortFromDefault = false;
    function renderTrackList(spec, { keepSort = false } = {}) {
        current = spec;
        if (!keepSort) {
            if (spec.defaultSort) {
                sortBy = spec.defaultSort.by;
                sortDir = spec.defaultSort.dir;
                sortFromDefault = true;
            } else if (sortFromDefault) {        // a list's own default does not carry over to the next list
                sortBy = 'title';
                sortDir = 1;
                sortFromDefault = false;
            }
        }
        const view = el('view');
        const items = spec.items || [];
        const missing = spec.missing || [];
        const totalSecs = items.reduce((a, it) => a + (it.duration || 0), 0);
        const metaBits = [`${items.length} track${items.length !== 1 ? 's' : ''}`];
        if (missing.length) metaBits[0] = `${items.length} of ${items.length + missing.length} tracks in the library`;
        if (totalSecs > 0) metaBits.push(longDuration(totalSecs));

        view.innerHTML = `
            <div id="audio-header">
                <div class="hdr-left">
                    <div id="audio-album-art" title="Click to choose a picture (right-click the playlist to reset it)"></div>
                    <div class="hdr-text">
                        <span class="hdr-kind">${escapeHtml(spec.kind || 'Playlist')}</span>
                        <h2 id="audio-playlist-title">${escapeHtml(spec.name)}</h2>
                        <p id="audio-playlist-meta">${escapeHtml(metaBits.join(' • '))}</p>
                        <div class="hdr-buttons">
                            <button id="audio-btn-play-all" class="btn btn-primary">▶ Play All</button>
                            <button id="audio-btn-shuffle" class="btn">🔀 Shuffle</button>
                            <button id="audio-btn-visualizer" class="btn" title="Toggle Audio Visualizer">📊 Visualizer</button>
                            ${spec.apple && missing.length ? '<button id="audio-btn-request-missing" class="btn">⇣ Request missing albums</button>' : ''}
                        </div>
                    </div>
                </div>
                <div><input id="audio-track-search" class="input" type="text" placeholder="Filter tracks..." value="${escapeHtml(trackFilterTerm)}"></div>
            </div>
            <div id="audio-visualizer-container"><canvas id="audio-visualizer-canvas"></canvas></div>
            <div id="audio-tracklist"></div>`;

        const art = el('audio-album-art');
        art.innerHTML = coverHtml(spec.key, items, spec.name, true);
        art.style.cursor = 'pointer';
        art.onclick = () => assignCover(spec.key);

        const playable = () => activeSortedTracks.filter(t => !t.missing);
        el('audio-btn-play-all').onclick = () => { const p = playable(); if (p.length) window.playAudio(p[0], p, 0); };
        el('audio-btn-shuffle').onclick = () => {
            const p = playable();
            if (!p.length) return;
            const st = window.getAudioPlaylist();
            if (!st.isShuffle) el('audio-bar-shuffle').click();
            const r = Math.floor(Math.random() * p.length);
            window.playAudio(p[r], p, r);
        };
        el('audio-btn-visualizer').onclick = toggleVisualizer;
        if (el('audio-btn-request-missing')) el('audio-btn-request-missing').onclick = () => requestMissingAlbums(spec);
        el('audio-track-search').addEventListener('input', (e) => { trackFilterTerm = e.target.value; renderRows(); });
        if (isVisualizerActive) startVisualizer();
        renderRows();
        renderSidebar();
    }

    function renderRows() {
        const tracklist = el('audio-tracklist');
        if (!tracklist || !current) return;
        tracklist.innerHTML = '';
        let all = current.all ? [...current.all] : [...(current.items || []), ...(current.missing || [])];
        if (trackFilterTerm) {
            const term = trackFilterTerm.toLowerCase().trim();
            all = all.filter(it => [musicTitleOf(it), it.artist, it.album, it.genre].some(v => (v || '').toString().toLowerCase().includes(term)));
        }
        if (!all.length) {
            tracklist.innerHTML = `<div class="empty">${trackFilterTerm ? 'No track matches the filter.' : 'No tracks here yet.'}</div>`;
            activeSortedTracks = [];
            return;
        }
        // a playlist keeps its own order until a column is clicked; the library and albums sort
        activeSortedTracks = (current.ordered && !current.sorted) ? all : sortItems(all);

        const cols = visibleColumns();
        const header = document.createElement('div');
        header.className = 'mt-header';
        header.style.gridTemplateColumns = cols.map(c => c.width).join(' ');
        header.title = 'Right-click to choose the columns';
        cols.forEach(col => {
            const span = document.createElement('span');
            span.className = `mt-cell mt-head--${col.key}${col.num ? ' mt-cell--num' : ''}`;
            const sorted =!(current.ordered && !current.sorted) && sortBy === col.key;
            span.textContent = col.label + (sorted ? (sortDir === 1 ? ' ▲' : ' ▼') : '');
            if (col.sortable) {
                span.style.cursor = 'pointer';
                span.addEventListener('click', () => {
                    if (sortBy === col.key && current.sorted !== false) sortDir *= -1;
                    else { sortBy = col.key; sortDir = col.num ? -1 : 1; }
                    current.sorted = true;
                    sortFromDefault = false;
                    renderRows();
                });
            }
            header.appendChild(span);
        });
        header.addEventListener('contextmenu', showColumnMenu);
        tracklist.appendChild(header);
        renderedCount = 0;
        renderTrackRowsChunk(0, CHUNK_SIZE);
    }

    // chunks as the main area scrolls
    document.addEventListener('DOMContentLoaded', () => {
        const main = el('audio-main');
        main.addEventListener('scroll', () => {
            if (!el('audio-tracklist')) return;
            if (main.scrollTop + main.clientHeight >= main.scrollHeight - 300 && renderedCount < activeSortedTracks.length) {
                renderTrackRowsChunk(renderedCount, CHUNK_SIZE);
            }
        });
    });

    // ── Sidebar ──
    function renderSidebar() {
        const list = el('audio-playlist-list');
        if (!list || !window.LIB) return;
        list.innerHTML = '';
        const newBtn = document.createElement('button');
        newBtn.textContent = '+ New Playlist';
        newBtn.className = 'mt-new-playlist';
        newBtn.addEventListener('click', () => createPlaylist());
        list.appendChild(newBtn);

        const lists = getPlaylists();
        const addEntry = (pl) => {
            const div = document.createElement('div');
            div.className = 'audio-sidebar-item mt-side' + (current && current.key === pl.key ? ' active' : '');
            div.innerHTML = `<span class="mt-side__thumb">${coverHtml(pl.key, pl.items, pl.name, false)}</span>
                <span class="mt-side__name">${escapeHtml(pl.name)}</span><span class="mt-side__count">${pl.items.length}</span>`;
            div.title = pl.missing && pl.missing.length ? `${pl.items.length} of ${pl.total} songs in the library` : pl.name;
            div.addEventListener('click', () => App.open(pl.key));
            div.addEventListener('contextmenu', (e) => showPlaylistContextMenu(pl, e));
            if (pl.user) {
                div.addEventListener('dragover', (e) => { e.preventDefault(); div.classList.add('is-drop'); });
                div.addEventListener('dragleave', () => div.classList.remove('is-drop'));
                div.addEventListener('drop', async (e) => {
                    e.preventDefault();
                    div.classList.remove('is-drop');
                    const id = e.dataTransfer.getData('text/vault-track');
                    const it = id && LIB.byId.get(id);
                    if (!it) return;
                    await addToPlaylist(pl.plId, [it]);
                    showToast(`Added to "${pl.name}"`, 'success');
                    if (current && current.key === pl.key) refresh(); else renderSidebar();
                });
            }
            list.appendChild(div);
        };
        const heading = (text, key) => {
            const h = document.createElement('div');
            h.className = 'mt-side__heading';
            const collapsed = (SETTINGS.collapsed || {})[key];
            h.innerHTML = `<span>${escapeHtml(text)}</span><span>${collapsed ? '▸' : '▾'}</span>`;
            h.addEventListener('click', () => {
                SETTINGS.collapsed = { ...(SETTINGS.collapsed || {}), [key]: !collapsed };
                saveSettings();
                renderSidebar();
            });
            list.appendChild(h);
            return !collapsed;
        };
        addEntry(lists.get('all'));
        addEntry(lists.get('favorites'));
        const shared = [...lists.values()].filter(p => p.user);
        if (heading(`Playlists (${shared.length})`, 'shared')) shared.forEach(addEntry);
        const apple = [...lists.values()].filter(p => p.apple);
        if (apple.length && heading(`Apple Music (${apple.length})`, 'apple')) apple.forEach(addEntry);
    }

    // ── Visualizer ──
    function startVisualizer() {
        const container = el('audio-visualizer-container');
        const canvas = el('audio-visualizer-canvas');
        if (!container || !canvas) return;
        container.style.display = 'block';
        isVisualizerActive = true;
        const btn = el('audio-btn-visualizer');
        if (btn) btn.classList.add('is-on');
        const analyser = window.getAudioAnalyser ? window.getAudioAnalyser() : null;
        const ctx = canvas.getContext('2d');
        const bins = analyser ? new Uint8Array(analyser.frequencyBinCount) : null;
        const numBars = 64;
        const peaks = new Float32Array(numBars);
        const accent = (getComputedStyle(document.documentElement).getPropertyValue('--vault-accent') || '#B07CFF').trim();
        function draw() {
            if (!isVisualizerActive || !document.body.contains(canvas)) return;
            const dpr = window.devicePixelRatio || 1;
            const w = Math.max(1, Math.floor((canvas.clientWidth || 300) * dpr));
            const h = Math.max(1, Math.floor((canvas.clientHeight || 60) * dpr));
            if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
            ctx.clearRect(0, 0, w, h);
            const state = window.getAudioPlaylist();
            if (analyser && state.isPlaying) analyser.getByteFrequencyData(bins);
            const gap = 2 * dpr;
            const barW = Math.max(1, (w - gap * (numBars - 1)) / numBars);
            const usable = bins ? Math.floor(bins.length * 0.75) : 0;
            for (let i = 0; i < numBars; i++) {
                let v = 0;
                if (bins && state.isPlaying) {
                    const a = Math.floor(Math.pow(i / numBars, 1.6) * usable);
                    const b = Math.max(a + 1, Math.floor(Math.pow((i + 1) / numBars, 1.6) * usable));
                    for (let k = a; k < b; k++) v = Math.max(v, bins[k]);
                    v = Math.pow(Math.max(0, (v - 70) / 185), 1.4);
                }
                peaks[i] = Math.max(v, peaks[i] - 0.015);
                const barH = Math.max(2 * dpr, v * (h - 4 * dpr));
                const x = i * (barW + gap);
                const grad = ctx.createLinearGradient(0, h - barH, 0, h);
                grad.addColorStop(0, accent);
                grad.addColorStop(1, 'rgba(77, 238, 234, 0.55)');
                ctx.fillStyle = state.isPlaying ? grad : 'rgba(255,255,255,0.12)';
                ctx.fillRect(x, h - barH, barW, barH);
                if (state.isPlaying) {
                    ctx.fillStyle = 'rgba(255,255,255,0.7)';
                    ctx.fillRect(x, h - Math.max(2 * dpr, peaks[i] * (h - 4 * dpr)) - 2 * dpr, barW, 1.5 * dpr);
                }
            }
            if (!state.isPlaying) {
                ctx.fillStyle = 'rgba(255,255,255,0.45)';
                ctx.font = `${11 * dpr}px monospace`;
                ctx.textBaseline = 'middle';
                ctx.fillText(analyser ? 'Play a song to see its spectrum' : 'Spectrum unavailable on this system', 10 * dpr, h / 2);
            }
            visualizerAnimId = requestAnimationFrame(draw);
        }
        if (visualizerAnimId) cancelAnimationFrame(visualizerAnimId);
        visualizerAnimId = requestAnimationFrame(draw);
    }
    function stopVisualizer() {
        const container = el('audio-visualizer-container');
        if (container) container.style.display = 'none';
        isVisualizerActive = false;
        if (visualizerAnimId) { cancelAnimationFrame(visualizerAnimId); visualizerAnimId = null; }
        const btn = el('audio-btn-visualizer');
        if (btn) btn.classList.remove('is-on');
    }
    function toggleVisualizer() { if (isVisualizerActive) stopVisualizer(); else startVisualizer(); }

    /** Re-renders the open track list (after a playlist / cover / column change). */
    function refresh() {
        if (current && current.key) App.open(current.key, { keepFilter: true, replace: true });
        else renderSidebar();
    }

    /** Renders row chunks until the list is `px` tall (the live refresh puts the scroll back where it was). */
    function renderUntil(px) {
        const main = el('audio-main');
        while (el('audio-tracklist') && renderedCount < activeSortedTracks.length && main.scrollHeight < px + 300) {
            renderTrackRowsChunk(renderedCount, CHUNK_SIZE);
        }
    }

    window.Tracks = { renderTrackList, renderSidebar, renderUntil, coverHtml, createPlaylist, showPlaylistContextMenu, showSongInfo, getPlaylists, reloadShared, requestTrack, clearCurrent: () => { current = null; trackFilterTerm = ''; } };
})();
