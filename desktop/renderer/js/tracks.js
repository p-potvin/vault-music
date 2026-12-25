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
    // Songs on disk that are not the operator's own (pipeline-record origins): an extra that came with a download,
    // or a song the Taste Pages build fetched for For You / Discover / New Releases (operator, Tue 15 Dec 2026).
    // Both are greyed out with a mark, and "Keep" asks for them, which makes them the operator's with no download.
    const NOT_MINE = {
        catalog_requested: { icon: 'package', why: 'came with another download',
            row: 'Came with a download you asked for (not requested itself). Keep it to make it yours.' },
        tastes_build_requested: { icon: 'sparkle', why: 'fetched for your taste pages',
            row: 'Fetched for For You, Discover or New Releases (not requested by you). Keep it to make it yours.' },
    };
    const notMine = (item) => (item && !item.missing && NOT_MINE[item.origin]) || null;

    let sortBy = 'title';
    let sortDir = 1;
    let activeSortedTracks = [];
    let renderedCount = 0;
    let trackFilterTerm = '';
    let current = null;            // { key, title, kind, items, missing, pl }
    // the songs selected in the open list (operator, Tue 01 Dec 2026): a click selects, Ctrl+click adds / removes,
    // Shift+click a range; a right-click on a selected song acts on all of them
    let selected = new Set();       // normalised paths
    let anchor = -1;                // index in activeSortedTracks of the last plain / Ctrl click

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
        window.applyListening(item, l);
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
    /** A chosen cover's picture: `cover:<id>` is in vault-raggae's covers store (every device); an older value is a
     *  file path on the PC that chose it (until migrateCovers copies it), so the web app cannot show it. */
    function chosenCover(key) {
        const v = key && (SETTINGS.playlistCovers || {})[key];
        if (!v || typeof v !== 'string') return null;
        if (v.startsWith('cover:')) return `${window.SERVER || ''}/api/v1/app/playlist-cover/${encodeURIComponent(v.slice(6))}`;
        return window.vm.isWeb ? null : fileUrl(v);
    }
    function coverParts(key, items) {
        const own = chosenCover(key);
        const auto = autoCover(items);
        // the chosen picture is drawn over the automatic cover: one that does not load leaves that one in view
        return own ? { ...auto, own } : auto;
    }
    function autoCover(items) {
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
    // a picture that does not load steps aside; the page's CSP refuses inline handlers, which did nothing until 1.48.0
    document.addEventListener('error', (e) => {
        const how = e.target && e.target.dataset && e.target.dataset.fail;
        if (how === 'remove') e.target.remove(); else if (how) e.target.style.visibility = 'hidden';
    }, true);
    /** The cover as HTML for a box of any size; `withName` writes the name in the top-left corner. */
    function coverHtml(key, items, name, withName) {
        const c = coverParts(key, items);
        const img = (src) => `<img src="${escapeHtml(src)}" alt="" draggable="false" loading="lazy" data-fail="hide">`;
        const own = c.own ? `<img class="mt-cover__own" src="${escapeHtml(c.own)}" alt="" draggable="false" loading="lazy" data-fail="remove">` : '';
        if (c.kind === 'collage') return `<div class="mt-cover mt-cover--collage">${c.srcs.map(img).join('')}${own}</div>`;
        if (c.kind === 'image') return `<div class="mt-cover">${img(c.srcs[0])}${own}</div>`;
        return `<div class="mt-cover mt-cover--abstract" style="${abstractStyle(name)}">${withName ? `<span class="mt-cover__name">${escapeHtml(name)}</span>` : ''}${own}</div>`;
    }
    /** The picture into vault-raggae's covers store (AVIF, no metadata, embedded): the setting is `cover:<id>`. */
    async function uploadCover(data) {
        const r = await api('/api/v1/app/playlist-cover', { method: 'PUT', body: { data }, timeout: 90000 });
        return r.value;
    }
    /** Opens the cover picker (js/covers.js) for a list. */
    function assignCover(key, list = null) {
        const pl = list || getPlaylists().get(key) || (current && current.key === key ? current : null);
        if (pl) Covers.pick({ key, name: pl.name, items: pl.items || [] });
    }
    /** `pic` ({ data }, base64) becomes the list's cover; true when it did. */
    async function useCover(key, pic) {
        if (!pic) return false;
        let value;
        try { value = await uploadCover(pic.data); } catch (err) { showToast(`The cover could not be saved: ${err.message}`, 'error'); return false; }
        SETTINGS.playlistCovers = { ...(SETTINGS.playlistCovers || {}), [key]: value };
        await saveSettings();
        showToast('Playlist cover updated', 'success');
        refresh();
        return true;
    }
    /** Covers chosen before Tue 08 Dec 2026 are paths on this PC: copied into the covers store once (a file gone is
     *  dropped, and the playlist shows its automatic cover). */
    async function migrateCovers() {
        if (window.vm.isWeb || !window.vm.readImageData) return;
        const old = Object.entries(SETTINGS.playlistCovers || {}).filter(([, v]) => typeof v === 'string' && !v.startsWith('cover:'));
        if (!old.length) return;
        const next = { ...(SETTINGS.playlistCovers || {}) };
        let moved = 0;
        for (const [key, file] of old) {
            const pic = await window.vm.readImageData(file);
            if (!pic || pic.error) { delete next[key]; continue; }       // the file is gone: the automatic cover
            try {
                next[key] = await uploadCover(pic.data);
                moved++;
            } catch (err) {
                console.warn('[covers] not moved yet:', key, err.message);   // the server down: tried at the next start
            }
        }
        if (JSON.stringify(next) === JSON.stringify(SETTINGS.playlistCovers)) return;
        SETTINGS.playlistCovers = next;
        await saveSettings();
        if (moved) refresh();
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
                const it = (r.vw_id && LIB.byVw.get(r.vw_id)) || (r.path && LIB.byPath.get(norm(r.path)));   // the sidebar search: by path
                const row = it || (r.title ? { title: r.title, artist: r.artist, album: r.album, missing: true, path: `missing:${r.key || r.vw_id || r.title}` } : null);
                if (!row) continue;
                (it ? items : missing).push(row);
                all.push(row);
            }
            lists.set(key, { key, name: d.name, kind: d.kind, items, missing, all, ordered: true, nav: d.nav || key, dynamic: true });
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
    async function removeFromPlaylist(plId, songs) {
        const list = [].concat(songs);
        for (const item of list) {
            await api(`/api/v1/profiles/playlists/${plId}/tracks/${item.id}`, { method: 'DELETE' });
            if (window.logListeningEvent) window.logListeningEvent('playlist_remove', item);
        }
        await reloadShared();
        showToast(list.length === 1 ? `Removed "${musicTitleOf(list[0])}" from the playlist` : `Removed ${list.length} songs from the playlist`);
        setSelection([]);
        refresh();
    }

    /**
     * Adding songs a playlist already has (operator, Wed 09 Dec 2026: warn about duplicates). A song counts as there
     * when the same file is, or another copy of it (same artist and title). Returns the songs to add, or null.
     */
    async function withoutDuplicates(plId, name, songs) {
        const pl = LIB.shared.find(p => p.id === plId);
        const ids = new Set((pl && pl.trackIds) || []);
        const same = new Set([...ids].map(id => LIB.byId.get(id)).filter(Boolean).map(i => `${normKey(i.artist)}|${normKey(musicTitleOf(i))}`));
        const there = [];            // the very same file: a playlist lists it once, so it is never added again
        const copy = [];             // another copy of a song the playlist has: added only if you say so
        const add = [];
        for (const i of songs) (ids.has(i.id) ? there : same.has(`${normKey(i.artist)}|${normKey(musicTitleOf(i))}`) ? copy : add).push(i);
        if (!there.length && !copy.length) return add;
        const names = (list) => list.slice(0, 4).map(i => `"${musicTitleOf(i)}"`).join(', ') + (list.length > 4 ? ` and ${list.length - 4} more` : '');
        const is = (list) => (list.length === 1 ? 'is' : 'are');
        if (!copy.length && !add.length) {
            await showConfirmDialog(`${names(there)} ${is(there)} already in "${name}".`, 'Already in the playlist', 'OK');
            return null;
        }
        const lines = [];
        if (there.length) lines.push(`${names(there)} ${is(there)} already in "${name}" and will not be added again.`);
        if (copy.length) lines.push(`"${name}" already has another copy of ${names(copy)}.`);
        const withCopies = [...add, ...copy];
        const ok = await showConfirmDialog(`${lines.join(' ')} Add ${withCopies.length === 1 ? 'the song' : `${withCopies.length} songs`}${copy.length ? ' anyway' : ''}?`,
            'Already in the playlist', `Add ${withCopies.length}`);
        return ok ? withCopies : null;
    }

    /**
     * Deletes songs from the library (operator, Wed 09 Dec 2026): after a confirmation the files go to the Windows
     * recycle bin and leave every playlist (DELETE /api/v1/tracks); they leave the lists here and the queue in place
     * (App.dropSongs), with no rescan or reload. Albums and the taste pages need nothing: a song no longer here shows
     * greyed out there.
     */
    async function deleteFromLibrary(songs) {
        const list = [].concat(songs).filter(i => i && !i.missing && i.id);
        if (!list.length) return;
        const what = list.length === 1 ? `"${musicTitleOf(list[0])}"` : `these ${list.length} songs`;
        const ok = await showConfirmDialog(`Delete ${what} from the library? ${list.length === 1 ? 'The file goes' : 'The files go'} to the Windows recycle bin and ${list.length === 1 ? 'leaves' : 'leave'} every playlist.`,
            'Delete from Library', 'Delete', true);
        if (!ok) return;
        let out;
        try {
            out = await api('/api/v1/tracks', { method: 'DELETE', body: { ids: list.map(i => i.id) }, timeout: 180000 });
        } catch (e) { showToast(`Delete failed: ${e.message}`, 'error'); return; }
        const gone = (out.deleted || []).length;
        if (gone) showToast(gone === 1 ? `Deleted "${musicTitleOf(list[0])}"` : `Deleted ${gone} songs`, 'success');
        if ((out.failed || []).length) showToast(`${out.failed.length} not deleted: ${out.failed[0].error}`, 'error');
        setSelection([]);
        if (!gone) return;
        await reloadShared();
        App.dropSongs(out.deleted, out.lastScan);
    }

    /**
     * The song menu's "Add to Playlist" (operator, Tue 01 Dec 2026): a new one, the 3 playlists changed last, then
     * every other one by name. A playlist that already has the song (all the songs) is ticked.
     */
    function playlistSubmenu(songs) {
        const list = [].concat(songs).filter(i => i && !i.missing);
        const label = list.length === 1 ? `"${musicTitleOf(list[0])}"` : `${list.length} songs`;
        const entry = (p) => {
            const ids = new Set(p.trackIds || []);
            const has = list.every(i => ids.has(i.id));
            return {
                label: p.name,
                check: has,
                onClick: async () => {
                    const add = await withoutDuplicates(p.id, p.name, list);
                    if (!add || !add.length) return;
                    try {
                        await addToPlaylist(p.id, add);
                    } catch (e) {
                        showToast(`Could not add to "${p.name}": ${e.message}`, 'error');
                        return;
                    }
                    showToast(add.length === list.length ? `Added ${label} to "${p.name}"` : `Added ${add.length} of ${list.length} songs to "${p.name}"`, 'success');
                    if (current && current.key === `pl:${p.id}`) refresh(); else renderSidebar();
                },
            };
        };
        const byRecent = [...LIB.shared].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
        const recent = byRecent.slice(0, 3);
        const rest = byRecent.slice(3).sort((a, b) => String(a.name).localeCompare(String(b.name), undefined, { sensitivity: 'base' }));
        // "+ New playlist…" first (operator, Tue 01 Dec 2026)
        const out = [{ label: 'New playlist…', icon: 'plus', accent: true, onClick: () => createPlaylist(null, list) }, 'sep'];
        if (!recent.length) out.push({ none: 'No playlists yet' });
        else out.push({ heading: 'Recently changed' }, ...recent.map(entry));
        if (rest.length) out.push('sep', ...rest.map(entry));
        return out;
    }

    /** `before`: entries of the place the menu is opened from (the queue), put first. */
    function showSongMenu(item, playable, ev, before = []) {
        playable = (playable || [item]).filter(t => !t.missing);
        const many = !before.length && selected.size > 1 && selected.has(norm(item.path))
            ? activeSortedTracks.filter(t => selected.has(norm(t.path))) : null;
        if (many) return showBatchMenu(many, ev);
        const fav = isFavorite(item);
        const items = [...before];
        const other = notMine(item);
        if (other) {
            // an extra or a taste-pages song (greyed out): asking for it keeps it as the operator's, with no download
            items.push({ label: `Keep this song (${other.why})`, icon: other.icon, onClick: () => requestTrack(item) }, 'sep');
        }
        if (item.missing) {
            items.push({ label: 'Request this song', icon: 'download', onClick: () => requestTrack(item) });
            if (window.NotForMe) {
                const on = NotForMe.has(item, 'song');                  // a recommendation not in the library: by artist|title
                items.push({ label: on ? 'Not for me (undo)' : 'Not for me', icon: 'eye-off', check: on, onClick: () => NotForMe.set(item, 'song', !on) });
            }
            return showMenu(ev, items);
        }
        items.push(
            { label: 'Play', icon: 'play', onClick: () => window.playAudio(item, playable, Math.max(0, playable.indexOf(item))) },
            { label: 'Play Next', icon: 'skip-forward', onClick: () => { Player.playNext([item]); showToast(`"${musicTitleOf(item)}" plays next`); } },
            { label: 'Play Later', icon: 'list', onClick: () => { Player.playLater([item]); showToast(`"${musicTitleOf(item)}" added to the queue`); } },
            ...(item.vw_id && window.Radio ? [{ label: 'Start Radio', icon: 'radar', onClick: () => Radio.start(item) }] : []),
            'sep',
            { label: 'Add to Playlist', icon: 'plus-circle', submenu: () => playlistSubmenu([item]) },
            { label: fav ? 'Remove from Favorites' : 'Add to Favorites', icon: 'star', onClick: () => toggleFavoriteItem(item) },
        );
        if (window.NotForMe) items.push({ label: 'Not for me', icon: 'eye-off', submenu: () => NotForMe.submenu(item) });
        if (current && current.user) items.push({ label: 'Remove from this Playlist', icon: 'minus', onClick: () => removeFromPlaylist(current.plId, [item]) });
        if (item.id && !window.vm.offline) items.push({ label: 'Delete from Library…', icon: 'trash', danger: true, onClick: () => deleteFromLibrary([item]) });
        items.push(
            'sep',
            { label: `Go to Album "${item.album || '?'}"`, icon: 'layers', onClick: () => App.open(`album:${albumKeyOf(item)}`) },
            { label: `Go to Artist "${artistText(item.artist) || '?'}"`, icon: 'user', onClick: () => App.open(`artist:${item.artist}`) },
            'sep',
            { label: 'Song Info', icon: 'info', onClick: () => SongInfo.open(item, playable) },
            { label: 'Match with MusicBrainz', icon: 'database', onClick: () => App.go('musicbrainz', { trackId: item.id }) },
            ...(window.vm.showInFolder ? [{ label: 'Show in Explorer', icon: 'folder-open', onClick: () => window.vm.showInFolder(item.path) }] : []),
        );
        // the web app: keep the song on this device, to play while the PC is out of reach
        const off = window.vm.offline;
        if (off) items.push('sep', off.has(item)
            ? { label: 'Remove from this device', icon: 'trash', onClick: () => off.remove([item]) }
            : { label: 'Save on this device', icon: 'download', onClick: () => off.save([item]) });
        showMenu(ev, items);
    }

    /**
     * The right-click menu of an album or an artist (cards in Albums, Artists, Listen Now, the taste rows): the song
     * menu's actions for all its songs (operator, Tue 15 Dec 2026: "album items need a lot more actions").
     * `kind` album | artist; `key` the App.open key; `songs` its library songs (catalog ones are left out);
     * `onNotForMe(on)`: a release card's own mark (by its MusicBrainz id), made with the same menu entry.
     */
    function showGroupMenu(ev, { kind, key, name, songs, extra = [], onNotForMe = null }) {
        const have = (songs || []).filter(t => !t.missing);
        const items = [{ heading: name }];
        if (have.length) {
            const n = have.length === 1 ? '1 song' : `${have.length} songs`;
            const allFav = have.every(isFavorite);
            const shuffled = () => { const a = have.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
            items.push(
                { label: 'Play', icon: 'play', onClick: () => window.playAudio(have[0], have, 0) },
                { label: 'Shuffle', icon: 'shuffle', onClick: () => { const a = shuffled(); window.playAudio(a[0], a, 0); } },
                { label: 'Play Next', icon: 'skip-forward', onClick: () => { Player.playNext(have); showToast(`"${name}" plays next`); } },
                { label: 'Play Later', icon: 'list', onClick: () => { Player.playLater(have); showToast(`"${name}" added to the queue`); } },
                'sep',
                { label: 'Add to Playlist', icon: 'plus-circle', submenu: () => playlistSubmenu(have) },
                { label: allFav ? 'Remove from Favorites' : 'Add to Favorites', icon: 'star', onClick: () => {
                    have.forEach(t => { if (isFavorite(t) === allFav) toggleFavorite(t); });
                    afterFavorite(null);
                    showToast(allFav ? `${n} removed from Favorites` : `${n} added to Favorites`);
                } },
            );
            const nfm = window.NotForMe && NotForMe.groupEntry(have, kind, name);
            if (nfm) items.push(onNotForMe ? { ...nfm, onClick: () => { nfm.onClick(); onNotForMe(!nfm.check); } } : nfm);
            const extras = have.filter(notMine);
            if (extras.length) {
                const kinds = [...new Set(extras.map(t => t.origin))];
                const why = kinds.length === 1 ? NOT_MINE[kinds[0]].why : 'not in your library yet';
                items.push({ label: `Keep ${extras.length === 1 ? 'this song' : `these ${extras.length} songs`} (${why})`, icon: kinds.length === 1 ? NOT_MINE[kinds[0]].icon : 'package', onClick: () => keepExtras(extras) });
            }
            if (!window.vm.offline && have.some(t => t.id)) items.push({ label: `Delete ${kind === 'album' ? 'Album' : 'Artist'} from Library… (${n})`, icon: 'trash', danger: true, onClick: () => deleteFromLibrary(have) });
        }
        items.push('sep', { label: `Go to ${kind === 'album' ? 'Album' : 'Artist'} "${name}"`, icon: kind === 'album' ? 'layers' : 'user', onClick: () => App.open(key) });
        if (kind === 'album' && have.length) {
            const artist = have[0].album_artist || have[0].artist;
            if (artist) items.push({ label: `Go to Artist "${artistText(artist)}"`, icon: 'user', onClick: () => App.open(`artist:${artist}`) });
        }
        if (have.length) {
            items.push('sep',
                { label: have.length === 1 ? 'Song Info' : `Song Info (${have.length} songs)`, icon: 'info', onClick: () => (have.length === 1 ? SongInfo.open(have[0], have) : SongInfo.openBatch(have)) });
            const ids = have.map(t => t.id).filter(Boolean);
            if (ids.length) items.push({ label: 'Match with MusicBrainz', icon: 'database', onClick: () => App.go('musicbrainz', { trackIds: ids }) });
            if (kind === 'album') items.push(Covers.menuEntry({ key, name, items: have }));
            if (kind === 'album' && window.vm.showInFolder) items.push({ label: 'Show in Explorer', icon: 'folder-open', onClick: () => window.vm.showInFolder(have[0].path) });
        }
        if (extra.length) items.push('sep', ...extra);
        const off = window.vm.offline;
        if (off && have.length) {
            const kept = have.filter(s => off.has(s)).length;
            items.push('sep', { label: kept === have.length ? 'All on this device' : `Save on this device (${have.length - kept} song${have.length - kept === 1 ? '' : 's'})`, icon: 'download', onClick: () => off.save(have) });
            if (kept) items.push({ label: `Remove from this device (${kept})`, icon: 'trash', onClick: () => off.remove(have) });
        }
        showMenu(ev, items);
    }

    /** The right-click menu of several selected songs. */
    function showBatchMenu(songs, ev) {
        const have = songs.filter(t => !t.missing);
        const missing = songs.filter(t => t.missing);
        const n = `${songs.length} songs`;
        const allFav = have.length && have.every(isFavorite);
        const items = [{ heading: `${songs.length} selected` }];
        if (have.length) {
            items.push(
                { label: `Play ${have.length} songs`, icon: 'play', onClick: () => window.playAudio(have[0], have, 0) },
                { label: 'Play Next', icon: 'skip-forward', onClick: () => { Player.playNext(have); showToast(`${have.length} songs play next`); } },
                { label: 'Play Later', icon: 'list', onClick: () => { Player.playLater(have); showToast(`${have.length} songs added to the queue`); } },
                'sep',
                { label: 'Add to Playlist', icon: 'plus-circle', submenu: () => playlistSubmenu(have) },
                { label: allFav ? 'Remove from Favorites' : 'Add to Favorites', icon: 'star', onClick: () => {
                    have.forEach(t => { if (isFavorite(t) === allFav) toggleFavorite(t); });
                    afterFavorite(null);
                    showToast(allFav ? `${have.length} songs removed from Favorites` : `${have.length} songs added to Favorites`);
                } },
            );
            if (current && current.user) items.push({ label: 'Remove from this Playlist', icon: 'minus', onClick: () => removeFromPlaylist(current.plId, have) });
            const extras = have.filter(notMine);
            if (extras.length) {
                const kinds = [...new Set(extras.map(t => t.origin))];
                const why = kinds.length === 1 ? NOT_MINE[kinds[0]].why : 'not in your library yet';
                items.push({ label: `Keep ${extras.length === 1 ? 'this song' : `these ${extras.length} songs`} (${why})`, icon: kinds.length === 1 ? NOT_MINE[kinds[0]].icon : 'package', onClick: () => keepExtras(extras) });
            }
            if (!window.vm.offline) items.push({ label: `Delete ${have.length} songs from Library…`, icon: 'trash', danger: true, onClick: () => deleteFromLibrary(have) });
            items.push('sep', { label: `Song Info (${have.length} songs)`, icon: 'info', onClick: () => SongInfo.openBatch(have) });
            // the web app: keep them on this device
            const off = window.vm.offline;
            if (off) {
                const kept = have.filter(s => off.has(s)).length;
                if (kept < have.length) items.push({ label: `Save on this device (${have.length - kept})`, icon: 'download', onClick: () => off.save(have) });
                if (kept) items.push({ label: `Remove from this device (${kept})`, icon: 'trash', onClick: () => off.remove(have) });
            }
        }
        if (missing.length) items.push('sep', { label: `Request ${missing.length} missing song${missing.length === 1 ? '' : 's'}`, icon: 'download', onClick: async () => { for (const t of missing) await requestTrack(t); } });
        items.push('sep', { label: 'Clear the selection', icon: 'x-circle', onClick: () => setSelection([]) });
        showMenu(ev, items);
        void n;
    }

    /** After ★ changes (one song, or null for several): the Favorites list re-renders, elsewhere the stars and the
     *  sidebar's count; the player's star follows (vault-music-favorites). */
    function afterFavorite(item) {
        window.dispatchEvent(new CustomEvent('vault-music-favorites'));
        if (current && current.key === 'favorites') { refresh(); return; }
        const rows = item ? [document.querySelector(`.audio-track-row[data-path="${CSS.escape(norm(item.path))}"]`)]
            : [...document.querySelectorAll('.audio-track-row')];
        for (const row of rows) {
            const btn = row && row.querySelector('.mt-cell--favorite .mt-icon-btn');
            const it = row && LIB.byPath.get(row.dataset.path);
            if (btn && it) btn.classList.toggle('is-on', isFavorite(it));
        }
        renderSidebar();
    }
    function toggleFavoriteItem(item) {
        const on = toggleFavorite(item);
        afterFavorite(item);
        return on;
    }
    window.toggleFavoriteItem = toggleFavoriteItem;

    function showPlaylistContextMenu(pl, ev) {
        const items = [];
        // its songs into another playlist (operator, Thu 03 Dec 2026)
        const songs = (pl.items || []).filter(i => i && !i.missing);
        if (songs.length) items.push(
            { label: 'Play', icon: 'play', onClick: () => window.playAudio(songs[0], songs, 0, pl.key) },
            { label: 'Shuffle', icon: 'shuffle', onClick: () => playShuffled(pl) },
            'sep',
            { label: 'Add to Playlist', icon: 'plus-circle', submenu: () => playlistSubmenu(songs) }, 'sep');
        if (pl.user) items.push({ label: 'Rename Playlist', onClick: () => renamePlaylist(pl.plId, pl.name) });
        items.push({ label: 'Change cover…', icon: 'image', onClick: () => assignCover(pl.key, pl) }, Covers.menuEntry({ key: pl.key, name: pl.name, items: songs }));
        if ((SETTINGS.playlistCovers || {})[pl.key]) items.push({ label: 'Automatic cover', onClick: () => removeCover(pl.key) });
        if (pl.apple) items.push({ label: 'Copy to an editable playlist', onClick: () => createPlaylist(pl.name, pl.items) });
        if (pl.user || pl.apple) items.push({ label: isPinned(pl.key) ? 'Unpin' : 'Pin to the top', icon: 'pin', onClick: () => togglePin(pl.key) });
        if (pl.user) items.push('sep', { label: 'Delete Playlist', danger: true, onClick: () => deletePlaylist(pl.plId, pl.name) });
        const off = window.vm.offline;
        if (off && songs.length) {
            const kept = songs.filter(s => off.has(s)).length;
            items.push('sep', { label: kept === songs.length ? 'All on this device' : `Save on this device (${songs.length - kept} song${songs.length - kept === 1 ? '' : 's'})`, icon: 'download', onClick: () => off.save(songs) });
            if (kept) items.push({ label: `Remove from this device (${kept})`, icon: 'trash', onClick: () => off.remove(songs) });
        }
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

    async function requestTrack(t, { quiet = false } = {}) {
        try {
            const r = await api('/api/v1/requests', { method: 'POST', body: { kind: 'track', artist: t.artist, title: t.title, album: t.album || undefined, source: 'vault-music-desktop' } });
            if (r.inLibrary) {
                // an extra already on disk: it is now the operator's, no download (phase 4)
                for (const p of r.promoted || []) {
                    const it = window.LIB && LIB.byId.get(p.id);
                    if (it) it.origin = 'user_requested';
                }
                if (t.origin) t.origin = 'user_requested';
                if (!quiet) { showToast(`"${t.title}" was already here: it is yours now`, 'success'); renderRows(); }
                return true;
            }
            if (!quiet) showToast(r.duplicate ? `"${t.title}" is already requested` : `Requested "${t.title}"`, 'success');
            return true;
        } catch (e) {
            showToast(`Request failed: ${e.message}`, 'error');
            return false;
        }
    }

    /** Keep this song for several selected extras (operator, Wed 09 Dec 2026): each asked for in turn, one toast. */
    async function keepExtras(songs) {
        let kept = 0;
        for (const t of songs) if (await requestTrack(t, { quiet: true })) kept++;
        showToast(kept === 1 ? `"${songs[0].title}" is yours now` : `${kept} songs are yours now`, kept ? 'success' : 'error');
        renderRows();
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
        const picked = await pickAlbums(albums);
        if (!picked || !picked.length) return;
        let n = 0;
        for (const a of picked) {
            try {
                await api('/api/v1/requests', { method: 'POST', body: { kind: 'album', artist: a.artist, album: a.album, trackCount: a.totalTracks, source: 'vault-music-desktop' } });
                n++;
            } catch (_) {}
        }
        showToast(`${n} album request(s) queued`, 'success');
    }

    /** Every album with a checkbox (all ticked): the ones to request. Resolves to the picked albums, or null. */
    function pickAlbums(albums, { title = 'Request missing albums', text = null } = {}) {
        return new Promise((resolve) => {
            const html = `<h3>${escapeHtml(title)}</h3>
                <p>${escapeHtml(text || `${albums.length} album(s) have songs missing from the library. Each one ticked is searched and grabbed, one at a time.`)}</p>
                <div class="row"><button class="btn btn-sm" data-pick="all">All</button><button class="btn btn-sm" data-pick="none">None</button>
                <span class="muted grow" id="pick-count"></span></div>
                <div class="pick-list">${albums.map((a, i) => `<label class="pick-row"><input type="checkbox" data-i="${i}" checked>
                    <span class="grow" title="${escapeHtml(`${a.artist} — ${a.album}`)}">${escapeHtml(a.artist)} — ${escapeHtml(a.album)}</span>
                    <span class="muted mono">${a.missingCount != null ? `${a.missingCount} missing` : (a.year || '')}</span></label>`).join('')}</div>
                <div class="row"><button class="btn" data-pick="cancel">Cancel</button><button class="btn btn-primary" data-pick="ok">Request</button></div>`;
            const back = showHtmlDialog(html, 'dialog--wide', { closeButton: false });
            const boxes = [...back.querySelectorAll('input[type=checkbox]')];
            const count = () => {
                const k = boxes.filter(b => b.checked).length;
                back.querySelector('#pick-count').textContent = `${k} of ${albums.length}`;
                back.querySelector('[data-pick="ok"]').textContent = `Request ${k}`;
                back.querySelector('[data-pick="ok"]').disabled = !k;
            };
            boxes.forEach(b => b.addEventListener('change', count));
            count();
            let done = false;
            const finish = (v) => { if (done) return; done = true; back.remove(); resolve(v); };
            back.addEventListener('click', (e) => {
                const a = e.target.dataset && e.target.dataset.pick;
                if (a === 'all' || a === 'none') { boxes.forEach(b => { b.checked = a === 'all'; }); count(); }
                else if (a === 'cancel') finish(null);
                else if (a === 'ok') finish(boxes.filter(b => b.checked).map(b => albums[+b.dataset.i]));
                else if (e.target === back) finish(null);
            });
            back.addEventListener('keydown', (e) => { if (e.key === 'Escape') finish(null); });
            new MutationObserver(() => { if (!back.isConnected) finish(null); }).observe(el('dialog-root'), { childList: true });
        });
    }

    // ── Columns ──
    const COLUMN_DEFS = [
        { key: 'index', label: '#', width: '36px', fixed: true },
        { key: 'meter', label: '', width: '30px', fixed: true },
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
                r.querySelector('.mt-menu__check').innerHTML = shown.has(c.key) ? icon('check', 13) : '';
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
        if (item.missing && !['index', 'title', 'artist', 'album'].includes(key) && !(['duration', 'track', 'disc', 'album_artist'].includes(key) && item[key])) return '';
        switch (key) {
            case 'index': return String(idx + 1);
            case 'title': return musicTitleOf(item);
            case 'artist': return artistText(item.artist) || 'Unknown';
            case 'album_artist': return artistText(item.album_artist);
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
            case 'artist': case 'album_artist': return artistText(it[key]).toLowerCase();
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
            row.className = 'audio-track-row' + (item.missing ? ' is-missing' : '') + (notMine(item) ? ' is-catalog' : '') + (playing && norm(playing.path) === norm(item.path) ? ' is-current' : '')
                + (selected.has(norm(item.path)) ? ' is-selected' : '');
            row.dataset.idx = idx;
            row.dataset.path = norm(item.path);
            if (notMine(item)) row.title = notMine(item).row;
            row.style.gridTemplateColumns = grid;
            for (const col of cols) {
                if (col.key === 'actions') { row.appendChild(actionsCell(item)); continue; }
                if (col.key === 'favorite') { row.appendChild(favoriteCell(item)); continue; }
                if (col.key === 'art') { row.appendChild(artCell(item)); continue; }
                if (col.key === 'meter') { row.appendChild(meterCell(item)); continue; }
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
            row.addEventListener('mousedown', (e) => { if (e.button === 0) clickSelect(idx, e); });
            row.addEventListener('contextmenu', (e) => {
                if (!selected.has(norm(item.path))) setSelection([item], idx);
                showSongMenu(item, playable, e);
            });
            if (!item.missing) {
                row.draggable = true;
                row.addEventListener('dragstart', (e) => {
                    const ids = selected.has(norm(item.path))
                        ? activeSortedTracks.filter(t => !t.missing && selected.has(norm(t.path))).map(t => t.id) : [item.id];
                    e.dataTransfer.setData('text/vault-track', item.id);
                    e.dataTransfer.setData('text/vault-tracks', JSON.stringify(ids));
                });
                row.addEventListener('dblclick', () => window.playAudio(item, playable, playable.indexOf(item)));
            }
            fragment.appendChild(row);
        }
        tracklist.appendChild(fragment);
        renderedCount = endIndex;
    }

    // ── Selection ──
    function paintSelection() {
        document.querySelectorAll('.audio-track-row').forEach(r => {
            const it = activeSortedTracks[+r.dataset.idx];
            r.classList.toggle('is-selected', Boolean(it && selected.has(norm(it.path))));
        });
    }
    function setSelection(items, anchorIdx = -1) {
        selected = new Set(items.map(i => norm(i.path)));
        anchor = anchorIdx;
        paintSelection();
    }
    function clickSelect(idx, e) {
        const item = activeSortedTracks[idx];
        if (!item) return;
        const key = norm(item.path);
        if (e.shiftKey && anchor >= 0) {
            const [a, b] = anchor < idx ? [anchor, idx] : [idx, anchor];
            const range = activeSortedTracks.slice(a, b + 1);
            if (!(e.ctrlKey || e.metaKey)) selected = new Set();
            range.forEach(t => selected.add(norm(t.path)));
        } else if (e.ctrlKey || e.metaKey) {
            if (selected.has(key)) selected.delete(key); else selected.add(key);
            anchor = idx;
        } else {
            if (selected.size === 1 && selected.has(key)) { paintSelection(); return; }
            selected = new Set([key]);
            anchor = idx;
        }
        paintSelection();
    }
    window.addEventListener('keydown', (e) => {
        const active = document.activeElement;
        if (!el('audio-tracklist') || (active && ['INPUT', 'TEXTAREA', 'SELECT'].includes(active.tagName)) || el('dialog-root').childElementCount) return;
        if ((e.ctrlKey || e.metaKey) && e.code === 'KeyA') { e.preventDefault(); setSelection(activeSortedTracks, 0); }
        else if (e.code === 'Escape' && selected.size) setSelection([]);
        else if ((e.code === 'Delete' || (e.metaKey && e.code === 'Backspace')) && selected.size) {
            // DEL (operator, Wed 09 Dec 2026): in one of your playlists it takes the songs out of it; elsewhere, and
            // with Shift in a playlist, it deletes them from the library (after a confirmation)
            e.preventDefault();
            const songs = activeSortedTracks.filter(t => selected.has(norm(t.path)) && !t.missing);
            if (!songs.length) return;
            if (current && current.user && !e.shiftKey) removeFromPlaylist(current.plId, songs);
            else if (!window.vm.offline) deleteFromLibrary(songs);
        }
    });

    /** Shows a song in the open list: rendered, scrolled to, selected (the player's title link). */
    function reveal(item) {
        if (!el('audio-tracklist')) return Boolean(window.Albums && Albums.reveal(item));      // an artist's page
        const idx = activeSortedTracks.findIndex(t => norm(t.path) === norm(item.path));
        if (idx < 0) return false;
        while (renderedCount <= idx) renderTrackRowsChunk(renderedCount, CHUNK_SIZE);
        setSelection([item], idx);
        const row = document.querySelector(`.audio-track-row[data-idx="${idx}"]`);
        if (row) row.scrollIntoView({ block: 'center' });
        return true;
    }

    /** The artist's or the record's page for a cell (operator, Mon 30 Nov 2026: links in the track lists). */
    function linkTarget(kind, item) {
        if (kind === 'album') {
            return item.album ? { key: `album:${albumKeyOf(item)}`, title: `Go to the record "${item.album}"` } : null;
        }
        const name = kind === 'album_artist' ? (item.album_artist || item.artist) : item.artist;
        return name ? { key: `artist:${name}`, title: `Go to ${artistText(name)}` } : null;
    }

    // ── The playing song's wave between # and the cover (js/wave.js: three layered spline waves, a lens about the
    // middle; operator, Thu 03 Dec 2026) ──
    const WAVE_W = 30, WAVE_H = 18;
    function meterCell(item) {
        const cell = document.createElement('span');
        cell.className = 'mt-cell mt-cell--meter';
        // an extra (came with a download, not asked for): a mark where the playing song's wave goes, so it reads
        // apart from a song that is not here at all (operator, Wed 09 Dec 2026); the wave takes its place while it plays
        const other = notMine(item);
        if (other) cell.insertAdjacentHTML('beforeend', `<span class="mt-extra" title="${other.why[0].toUpperCase() + other.why.slice(1)}: right-click, Keep this song">${icon(other.icon, 13)}</span>`);
        const c = document.createElement('canvas');
        const dpr = window.devicePixelRatio || 1;
        c.width = Math.round(WAVE_W * dpr);
        c.height = Math.round(WAVE_H * dpr);
        cell.appendChild(c);
        return cell;
    }
    (function runWave() {
        const wave = Wave.createWave({ points: 13, mirror: true });
        const frame = () => {
            requestAnimationFrame(frame);
            const canvas = document.querySelector('.audio-track-row.is-current .mt-cell--meter canvas');
            if (!canvas) return;
            const ctx = canvas.getContext('2d');
            const moved = wave.draw(ctx, canvas.width, canvas.height, window.getAudioAnalyser ? window.getAudioAnalyser() : null);
            if (!moved) {                                 // paused or silent: the line alone, a little brighter
                ctx.fillStyle = 'rgba(255, 255, 255, 0.35)';
                ctx.fillRect(0, canvas.height / 2 - 0.5, canvas.width, 1);
            }
        };
        requestAnimationFrame(frame);
    })();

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
        btn.innerHTML = icon('star', 14);
        btn.addEventListener('mousedown', (e) => e.stopPropagation());
        btn.addEventListener('click', (e) => { e.stopPropagation(); btn.classList.toggle('is-on', toggleFavoriteItem(item)); });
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
            rm.innerHTML = icon('close', 13);
            rm.addEventListener('mousedown', (e) => e.stopPropagation());
            rm.addEventListener('click', (e) => { e.stopPropagation(); removeFromPlaylist(current.plId, [item]); });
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
        if (!current || current.key !== spec.key || !keepSort) { selected = new Set(); anchor = -1; }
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
        const totalSecs = (spec.all || items).reduce((a, it) => a + (it.duration || 0), 0);
        const metaBits = [spec.note && !items.length ? '' : `${items.length} track${items.length !== 1 ? 's' : ''}`].filter(Boolean);
        if (missing.length && !items.length) metaBits[0] = `${missing.length} track${missing.length !== 1 ? 's' : ''}, none in the library`;
        else if (missing.length) metaBits[0] = `${items.length} of ${items.length + missing.length} tracks in the library`;
        if (totalSecs > 0) metaBits.push(longDuration(totalSecs));

        view.innerHTML = `
            <div id="audio-header">
                <div class="hdr-left">
                    <div id="audio-album-art" title="Click to choose a cover"></div>
                    <div class="hdr-text">
                        <span class="hdr-kind">${escapeHtml(spec.kind || 'Playlist')}</span>
                        <h2 id="audio-playlist-title">${escapeHtml(spec.name)}</h2>
                        <p id="audio-playlist-meta">${escapeHtml(metaBits.join(' • '))}</p>
                        <div class="hdr-buttons">
                            <button id="audio-btn-play-all" class="btn btn-primary">${icon('play', 14)} Play All</button>
                            <button id="audio-btn-shuffle" class="btn">${icon('shuffle', 14)} Shuffle</button>
                            ${spec.request ? `<button id="audio-btn-request-album" class="btn"${Albums.isRequested(spec.key) ? ' disabled' : ''}>${icon('download', 14)} ${Albums.isRequested(spec.key) ? 'Requested' : 'Request album'}</button>` : ''}
                            ${spec.apple && missing.length ? `<button id="audio-btn-request-missing" class="btn">${icon('download', 14)} Request missing albums</button>` : ''}
                        </div>
                    </div>
                </div>
                <div><input id="audio-track-search" class="input" type="text" placeholder="Filter tracks..." value="${escapeHtml(trackFilterTerm)}"></div>
            </div>
            <div id="audio-tracklist"></div>`;

        const art = el('audio-album-art');
        art.innerHTML = coverHtml(spec.key, items, spec.name, true);
        if (spec.cover && !items.length && !chosenCover(spec.key)) {      // an album not in the library: the archive's cover
            const img = document.createElement('img');
            img.className = 'mt-cover__own';
            img.alt = '';
            img.onerror = () => img.remove();
            img.src = spec.cover;
            art.firstElementChild.appendChild(img);
        }
        if (spec.key.startsWith('rel:')) art.title = '';
        else {
            art.style.cursor = 'pointer';
            art.onclick = () => assignCover(spec.key, spec);
        }
        const req = el('audio-btn-request-album');
        if (req) req.onclick = async () => {
            req.disabled = true;
            if (await spec.request()) req.textContent = 'Requested'; else req.disabled = false;
        };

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
        if (el('audio-btn-request-missing')) el('audio-btn-request-missing').onclick = () => requestMissingAlbums(spec);
        el('audio-track-search').addEventListener('input', (e) => { trackFilterTerm = e.target.value; renderRows(); });
        renderRows();
        renderSidebar();
    }

    /** The open list without the user's sort: its own order, or its default sort when it has none of its own. */
    function ownSort() {
        const d = current.defaultSort || { by: 'title', dir: 1 };
        current.sorted = false;
        sortBy = d.by;
        sortDir = d.dir;
        sortFromDefault = Boolean(current.defaultSort);
    }
    /** The open list's sort and filter, kept with its place in the back / forward history (app.js). */
    function listState() {
        return current && el('audio-tracklist') ? { key: current.key, sortBy, sortDir, sorted: Boolean(current.sorted), sortFromDefault, filter: trackFilterTerm } : null;
    }
    function restoreList(s) {
        if (!s || !current || current.key !== s.key || !el('audio-tracklist')) return;
        ({ sortBy, sortDir, sortFromDefault } = s);
        current.sorted = s.sorted;
        trackFilterTerm = s.filter;
        el('audio-track-search').value = s.filter;
        renderRows();
    }

    function renderRows() {
        const tracklist = el('audio-tracklist');
        if (!tracklist || !current) return;
        tracklist.innerHTML = '';
        let all = current.all ? [...current.all] : [...(current.items || []), ...(current.missing || [])];
        if (trackFilterTerm) {
            const term = trackFilterTerm.toLowerCase().trim();
            all = all.filter(it => [musicTitleOf(it), it.artist, artistText(it.artist), it.album, it.genre].some(v => (v || '').toString().toLowerCase().includes(term)));
        }
        if (!all.length) {
            tracklist.innerHTML = `<div class="empty">${trackFilterTerm ? 'No track matches the filter.' : escapeHtml(current.note || 'No tracks here yet.')}</div>`;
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
            const ownOrder = Boolean(current.ordered && !current.sorted);
            const sorted = !ownOrder && sortBy === col.key;
            span.innerHTML = escapeHtml(col.key === 'favorite' ? '' : col.label)
                + (col.key === 'favorite' ? `<span class="mt-head-sort">${icon('star', 12)}</span>` : '')
                + (sorted ? `<span class="mt-head-sort">${icon(sortDir === 1 ? 'chevron-up' : 'chevron-down', 11)}</span>` : '');
            if (col.sortable) {
                span.style.cursor = 'pointer';
                span.addEventListener('click', () => {
                    if (sorted) sortDir *= -1;
                    else { sortBy = col.key; sortDir = col.num ? -1 : 1; }
                    current.sorted = true;
                    sortFromDefault = false;
                    renderRows();
                });
            } else if (col.key === 'index') {
                // the first column: back to the list's own order (a playlist's: as its songs were added)
                span.style.cursor = 'pointer';
                span.title = current.ordered ? (current.sorted ? "Back to the list's own order" : "In the list's own order") : 'Back to the default order';
                span.addEventListener('click', () => { ownSort(); renderRows(); });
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
    let sideFilter = '';
    let lastSide = { key: null, at: 0 };          // the entry clicked last, for the second click that plays it
    const byName = (a, b) => String(a.name).localeCompare(String(b.name), undefined, { sensitivity: 'base', numeric: true });
    const SIDE_SORTS = { made: 'In the order made', name: 'By name', changed: 'Changed last', created: 'Newest', songs: 'Most songs' };
    /** Your playlists in the order chosen with the button beside the fold arrow (SETTINGS.sidebarSort, this device's). */
    function sortedPlaylists(list) {
        const how = SETTINGS.sidebarSort || 'made';
        const of = new Map(LIB.shared.map(p => [`pl:${p.id}`, p]));
        const when = (p, f) => { const v = (of.get(p.key) || {})[f]; return Number(v) || Date.parse(v) || 0; };
        if (how === 'name') return list.sort(byName);
        if (how === 'changed') return list.sort((a, b) => when(b, 'updatedAt') - when(a, 'updatedAt'));
        if (how === 'created') return list.sort((a, b) => when(b, 'createdAt') - when(a, 'createdAt'));
        if (how === 'songs') return list.sort((a, b) => b.items.length - a.items.length);
        return list;
    }
    function sortMenu(e) {
        const now = SETTINGS.sidebarSort || 'made';
        showMenu(e, Object.entries(SIDE_SORTS).map(([key, label]) => ({ label, check: now === key, onClick: () => { SETTINGS.sidebarSort = key; saveSettings(); renderSidebar(); } })));
    }
    /** Plays a list in shuffle mode, from a song at random. */
    function playShuffled(pl) {
        const songs = (pl.items || []).filter(t => !t.missing);
        if (!songs.length) { showToast('None of its songs is in the library'); return; }
        if (!window.getAudioPlaylist().isShuffle) el('audio-bar-shuffle').click();
        const i = Math.floor(Math.random() * songs.length);
        window.playAudio(songs[i], songs, i, pl.key);
    }
    document.addEventListener('DOMContentLoaded', () => {
        const box = el('side-filter');
        let timer = null;
        const apply = () => { sideFilter = box.value.trim(); renderSidebar(); };
        box.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(apply, 90); });
        box.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' && box.value) { e.stopPropagation(); box.value = ''; apply(); }
            else if (e.key === 'Enter') { const hit = document.querySelector('#audio-playlist-list .mt-side'); if (hit) hit.click(); }
        });
    });
    function renderSidebar() {
        const list = el('audio-playlist-list');
        if (!list || !window.LIB) return;
        list.innerHTML = '';
        const newBtn = document.createElement('button');
        newBtn.innerHTML = `${icon('plus', 12)} New Playlist`;
        newBtn.className = 'mt-new-playlist';
        newBtn.addEventListener('click', () => createPlaylist());
        list.appendChild(newBtn);

        const lists = getPlaylists();
        const wanted = normKey(sideFilter);
        const shows = (pl) => !wanted || normKey(pl.name).includes(wanted) || pl.name.toLowerCase().includes(sideFilter.toLowerCase().trim());
        const addEntry = (pl) => {
            if (!shows(pl)) return;
            const div = document.createElement('div');
            div.className = 'audio-sidebar-item mt-side' + (current && current.key === pl.key ? ' active' : '');
            div.innerHTML = `<span class="mt-side__thumb">${coverHtml(pl.key, pl.items, pl.name, false)}</span>
                <span class="mt-side__name">${escapeHtml(pl.name)}</span>${isPinned(pl.key) ? `<span class="mt-side__pin" title="Pinned">${icon('pin', 11)}</span>` : ''}<span class="mt-side__count">${pl.items.length}</span>`;
            div.title = pl.missing && pl.missing.length ? `${pl.name}\n${pl.items.length} of ${pl.total} songs in the library` : pl.name;
            div.tabIndex = 0;
            div.setAttribute('role', 'button');
            div.dataset.key = pl.key;
            // a click opens it, a second one right after plays it shuffled (the row is drawn again in between, so no dblclick)
            div.addEventListener('click', () => {
                const twice = lastSide.key === pl.key && Date.now() - lastSide.at < 450;
                lastSide = twice ? { key: null, at: 0 } : { key: pl.key, at: Date.now() };
                if (twice) playShuffled(pl); else App.open(pl.key);
            });
            div.addEventListener('keydown', (e) => {
                if (e.key !== 'Enter' || e.target !== div) return;
                e.preventDefault();
                App.open(pl.key);
                const again = document.querySelector(`.mt-side[data-key="${CSS.escape(pl.key)}"]`);
                if (again) again.focus();
            });
            div.addEventListener('contextmenu', (e) => showPlaylistContextMenu(pl, e));
            if (pl.user) {
                div.addEventListener('dragover', (e) => { e.preventDefault(); div.classList.add('is-drop'); });
                div.addEventListener('dragleave', () => div.classList.remove('is-drop'));
                div.addEventListener('drop', async (e) => {
                    e.preventDefault();
                    div.classList.remove('is-drop');
                    let ids = [];
                    try { ids = JSON.parse(e.dataTransfer.getData('text/vault-tracks') || '[]'); } catch (_) {}
                    if (!ids.length) ids = [e.dataTransfer.getData('text/vault-track')].filter(Boolean);
                    const add = await withoutDuplicates(pl.plId, pl.name, ids.map(id => LIB.byId.get(id)).filter(Boolean));
                    if (!add || !add.length) return;
                    await addToPlaylist(pl.plId, add);
                    showToast(add.length === 1 ? `Added to "${pl.name}"` : `Added ${add.length} songs to "${pl.name}"`, 'success');
                    if (current && current.key === pl.key) refresh(); else renderSidebar();
                });
            }
            list.appendChild(div);
        };
        const heading = (text, key, onSort = null) => {
            const h = document.createElement('div');
            h.className = 'mt-side__heading';
            const collapsed = (SETTINGS.collapsed || {})[key] && !wanted;          // a filter looks in folded sections too
            h.innerHTML = `<span>${escapeHtml(text)}</span><span class="mt-side__tools">${onSort ? `<button class="mt-side__tool" data-t="sort" title="Sort these playlists" aria-label="Sort these playlists">${icon('sort', 11)}</button>` : ''}
                <button class="mt-side__tool" data-t="fold" aria-expanded="${!collapsed}" aria-label="${collapsed ? 'Open' : 'Fold'} ${escapeHtml(text)}">${icon(collapsed ? 'chevron-right' : 'chevron-down', 11)}</button></span>`;
            if (onSort) h.querySelector('[data-t="sort"]').addEventListener('click', onSort);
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
        // the last pinned first, then the others in their order
        const pins = SETTINGS.pinnedPlaylists || [];
        const pinnedFirst = (arr) => [...arr.filter(p => isPinned(p.key)).sort((a, b) => pins.indexOf(b.key) - pins.indexOf(a.key)), ...arr.filter(p => !isPinned(p.key))];
        const count = (arr) => (wanted ? `${arr.filter(shows).length} of ${arr.length}` : arr.length);
        const shared = pinnedFirst(sortedPlaylists([...lists.values()].filter(p => p.user)));
        if (heading(`Playlists (${count(shared)})`, 'shared', sortMenu)) shared.forEach(addEntry);
        const apple = pinnedFirst([...lists.values()].filter(p => p.apple).sort(byName));
        if (apple.length && heading(`Apple Music (${count(apple)})`, 'apple')) apple.forEach(addEntry);
        if (wanted && !list.querySelector('.mt-side')) list.insertAdjacentHTML('beforeend', '<div class="muted mt-side__none">No playlist by that name.</div>');
    }

    // ── Pins (operator, Tue 01 Dec 2026): a pinned playlist stays at the top of its own category ──
    const isPinned = (key) => (SETTINGS.pinnedPlaylists || []).includes(key);
    function togglePin(key) {
        const pins = new Set(SETTINGS.pinnedPlaylists || []);
        if (pins.has(key)) pins.delete(key); else pins.add(key);
        SETTINGS.pinnedPlaylists = [...pins];
        saveSettings();
        renderSidebar();
    }

    /** Re-renders the open track list (after a playlist / cover / column change). */
    function refresh() {
        if (!current || !current.key) { renderSidebar(); return; }
        const main = el('audio-main');
        const top = main.scrollTop;
        App.open(current.key, { keepFilter: true, replace: true });
        renderUntil(top + main.clientHeight);
        main.scrollTop = top;
    }

    /** Renders row chunks until the list is `px` tall (the live refresh puts the scroll back where it was). */
    function renderUntil(px) {
        const main = el('audio-main');
        while (el('audio-tracklist') && renderedCount < activeSortedTracks.length && main.scrollHeight < px + 300) {
            renderTrackRowsChunk(renderedCount, CHUNK_SIZE);
        }
    }

    window.Tracks = { renderTrackList, refresh, useCover, removeCover, chosenCover, playShuffled, renderSidebar, renderUntil, coverHtml, createPlaylist, showPlaylistContextMenu, showSongMenu, reveal, playlistSubmenu,
        getPlaylists, reloadShared, requestTrack, deleteFromLibrary, showGroupMenu, pickAlbums, isFavorite, migrateCovers, listState, restoreList, current: () => current,
        clearCurrent: () => { current = null; trackFilterTerm = ''; selected = new Set(); anchor = -1; } };
})();
