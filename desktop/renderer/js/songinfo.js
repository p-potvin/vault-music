/* ==========================================================================
   Song Info (operator, Tue 01 Dec 2026): tabs at the top, fields in two columns, editable like Apple Music's.

     Details      title, artist, album, album artist, composer, genre, year, track / disc (n of N), grouping,
                  comment, compilation: written into the file's tags (PUT /api/v1/tracks/:id/tags, ffmpeg stream
                  copy; the file keeps its date) and re-read by vault-raggae
     Artwork      the embedded picture (else the album's); Add Artwork embeds one
     Lyrics       the file's lyrics, else the ones vault-raggae found (LRCLIB); "Custom lyrics" writes them into the file
     Options      start / stop at, skip when shuffling, volume adjust: the song's sidecar (`playback`), applied by
                  the player
     File         the file and its stream, plays, identifiers
     Catalog      the recording it matches in the reference; what the album match wrote beside it, only when it
                  names another release or recording (operator, Thu 03 Dec 2026)
   The arrows at the bottom go to the previous / next song of the list it was opened from.
   ========================================================================== */
(function () {
    const TABS = [['details', 'Details'], ['artwork', 'Artwork'], ['lyrics', 'Lyrics'], ['options', 'Options'], ['file', 'File'], ['mb', 'Catalog']];
    const FIELDS = [
        ['title', 'title', 'wide'], ['artist', 'artist'], ['album_artist', 'album artist'], ['album', 'album', 'wide'],
        ['composer', 'composer', 'wide'], ['genre', 'genre'], ['date', 'year'], ['track', 'track'], ['track_total', 'of'],
        ['disc', 'disc'], ['disc_total', 'of'], ['grouping', 'grouping'], ['copyright', 'copyright'], ['comment', 'comment', 'wide'],
    ];
    const norm = (p) => String(p || '').replace(/\//g, '\\').toLowerCase();
    const artOf = (it) => (it.artFile ? fileUrl(it.artFile) : (it.coverUrl || null));
    const when = (v) => { if (!v) return null; const d = new Date(typeof v === 'number' && v < 1e12 ? v * 1000 : v); return isNaN(d) ? null : d.toLocaleString(); };
    const secs = (t) => {                                   // "1:52.993" / "112.993" -> seconds
        const m = /^\s*(?:(\d+):)?(\d+(?:\.\d+)?)\s*$/.exec(String(t || ''));
        return m ? (parseInt(m[1] || '0', 10) * 60 + parseFloat(m[2])) : null;
    };
    const clock = (s) => { const v = Math.max(0, Number(s) || 0); const m = Math.floor(v / 60); return `${m}:${(v - m * 60).toFixed(3).padStart(6, '0')}`; };
    const split = (v) => { const m = /^\s*(\d*)\s*(?:\/\s*(\d*))?/.exec(String(v || '')); return [m ? m[1] : '', m ? (m[2] || '') : '']; };

    let st = null;          // { item, list, tab, back, server, disk, lookup, raggaeLyrics, edits, picture, options, customLyrics }

    function open(item, list = [item], tab = 'details') {
        if (!item || item.missing) return;
        if (st && st.back && st.back.isConnected) st.back.remove();
        st = { item, list: (list || [item]).filter(t => !t.missing), tab, edits: {}, picture: null, lyricsEdit: null, customLyrics: false, options: null };
        st.back = showHtmlDialog('<div class="si-wrap"></div>', 'dialog--info', { closeButton: false, dismissable: false });
        st.back.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') { e.stopPropagation(); cancel(); }
            if (e.key === 'Enter' && e.target.tagName === 'INPUT') { e.preventDefault(); ok(); }
        });
        // A click outside the dialog closes it like Cancel (operator, Thu 03 Dec 2026). A drag that started inside
        // (selecting text) and ended outside does not count.
        let downInside = false;
        const back = st.back;               // a click on Cancel bubbles here after st is gone
        back.addEventListener('mousedown', (e) => { downInside = e.target !== back; });
        back.addEventListener('click', (e) => { if (e.target === back && !downInside) cancel(); });
        load();
    }

    async function load() {
        const item = st.item;
        const mine = st;
        st.server = undefined;
        st.disk = undefined;
        st.lookup = undefined;
        st.raggaeLyrics = undefined;
        paint();
        const [server, disk] = await Promise.all([
            api(`/api/v1/tracks/${encodeURIComponent(item.id)}/tags`, { timeout: 30000 }).catch(e => ({ error: e.message })),
            item.sidecar ? window.vm.songInfo(item.path).catch(() => null) : Promise.resolve(null),
        ]);
        if (st !== mine || st.item !== item) return;
        st.server = server;
        st.disk = disk;
        st.customLyrics = Boolean(server && server.lyrics);
        paint();
        const q = new URLSearchParams();
        for (const [k, v] of [['title', musicTitleOf(item)], ['artist', item.artist], ['album', item.album], ['track', item.track]]) if (v) q.set(k, v);
        const [lookup, lyr] = await Promise.all([
            api(`/api/v1/metadata/lookup/${encodeURIComponent(item.id)}?${q}`, { timeout: 30000 }).catch(e => ({ error: e.message })),
            item.vw_id ? raggaeLyrics(item.vw_id) : Promise.resolve(null),
        ]);
        if (st !== mine || st.item !== item) return;
        st.lookup = lookup;
        st.raggaeLyrics = lyr;
        if (['mb', 'lyrics'].includes(st.tab)) paint();
    }

    /** vault-raggae's lyrics for the song (through vault-music: GET /api/v1/lyrics/:vw_id). */
    async function raggaeLyrics(vwId) {
        try { return await api(`/api/v1/lyrics/${encodeURIComponent(vwId)}`, { timeout: 15000 }); } catch (_) { return null; }
    }

    // ── painting ──
    function tagValue(key) {
        const t = (st.server && st.server.tags) || {};
        if (key === 'track' || key === 'track_total') { const [n, of] = split(t.track || t.tracknumber); return key === 'track' ? n : (of || t.tracktotal || t.totaltracks || ''); }
        if (key === 'disc' || key === 'disc_total') { const [n, of] = split(t.disc || t.discnumber); return key === 'disc' ? n : (of || t.disctotal || t.totaldiscs || ''); }
        if (key === 'date') return String(t.date || t.year || '').slice(0, 10);
        if (key === 'album_artist') return t.album_artist || t.albumartist || t['album artist'] || '';
        return t[key] || '';
    }
    const valueOf = (key) => (st.edits[key] !== undefined ? st.edits[key] : tagValue(key));

    function head() {
        const it = st.item;
        const pic = st.picture ? `data:${st.picture.mime};base64,${st.picture.data}` : ((st.server && st.server.picture) || artOf(it));
        const f = (st.server && st.server.format) || {};
        const dur = f.duration || it.duration || 0;
        const badges = [dur ? formatDuration(dur) : null, String(f.codec || it.codec || '').toUpperCase(),
            f.bitRate ? `${Math.round(f.bitRate / 1000)} kbps` : null,
            f.sampleRate ? `${(f.sampleRate / 1000).toFixed(1)} kHz` : null, f.bitsPerSample ? `${f.bitsPerSample}-bit` : null].filter(Boolean).join(' · ');
        return `<div class="si-head">${pic ? `<img src="${escapeHtml(pic)}" alt="">` : `<div class="si-noart"></div>`}
            <div><h3>${escapeHtml(valueOf('title') || musicTitleOf(it))}</h3>
            <div class="muted">${escapeHtml(valueOf('artist') || it.artist || '')}</div>
            <div class="muted">${escapeHtml(valueOf('album') || it.album || '')}</div>
            <div class="si-badges">${escapeHtml(badges)}</div></div>
            <button class="icon-btn si-close" data-act="close" title="Close" aria-label="Close">${icon('close', 16)}</button></div>`;
    }

    function paint() {
        const wrap = st.back.querySelector('.dialog');
        const i = st.list.findIndex(t => norm(t.path) === norm(st.item.path));
        wrap.innerHTML = `${head()}
            <div class="si-tabs">${TABS.map(([k, l]) => `<button class="si-tab${st.tab === k ? ' active' : ''}" data-tab="${k}">${l}</button>`).join('')}</div>
            <div class="si-body">${body()}</div>
            <div class="si-foot">
                <button class="icon-btn" data-nav="-1" title="Previous song" ${i > 0 ? '' : 'disabled'}>${icon('chevron-left', 18)}</button>
                <button class="icon-btn" data-nav="1" title="Next song" ${i >= 0 && i < st.list.length - 1 ? '' : 'disabled'}>${icon('chevron-right', 18)}</button>
                <span class="grow muted" id="si-status"></span>
                <button class="btn" data-act="cancel">Cancel</button>
                <button class="btn btn-primary" data-act="ok">OK</button>
            </div>`;
        wrap.querySelectorAll('.si-tab').forEach(b => b.addEventListener('click', () => { collect(); st.tab = b.dataset.tab; paint(); }));
        wrap.querySelectorAll('[data-nav]').forEach(b => b.addEventListener('click', () => go(+b.dataset.nav)));
        wrap.querySelector('[data-act="cancel"]').onclick = cancel;
        wrap.querySelector('[data-act="close"]').onclick = cancel;
        wrap.querySelector('[data-act="ok"]').onclick = ok;
        bind(wrap);
    }

    function body() {
        const s = st.server;
        if (s === undefined && ['details', 'artwork', 'lyrics', 'file'].includes(st.tab)) return '<div class="empty">Reading the file…</div>';
        switch (st.tab) {
            case 'details': return details();
            case 'artwork': return artwork();
            case 'lyrics': return lyrics();
            case 'options': return options();
            case 'file': return file();
            default: return musicbrainz();
        }
    }

    function details() {
        if (st.server && st.server.error) return `<div class="empty">The file's tags could not be read: ${escapeHtml(st.server.error)}</div>`;
        const t = (st.server && st.server.tags) || {};
        const field = ([key, label, wide]) => {
            const v = valueOf(key);
            const changed = st.edits[key] !== undefined && st.edits[key] !== tagValue(key);
            const small = ['track', 'track_total', 'disc', 'disc_total', 'date'].includes(key);
            return `<div class="si-field${wide ? ' si-field--wide' : ''}"><label for="si-f-${key}">${label}</label>
                <input class="input${changed ? ' is-changed' : ''}" id="si-f-${key}" data-field="${key}" value="${escapeHtml(v)}"${small ? ' inputmode="numeric"' : ''}></div>`;
        };
        const comp = st.edits.compilation !== undefined ? st.edits.compilation : (t.compilation === '1');
        return `<div class="si-grid">${FIELDS.map(field).join('')}
            <label class="si-check si-field--wide"><input type="checkbox" data-field="compilation" ${comp ? 'checked' : ''}> Album is a compilation</label></div>`;
    }

    function artwork() {
        const pic = st.picture ? `data:${st.picture.mime};base64,${st.picture.data}` : ((st.server && st.server.picture) || artOf(st.item));
        const note = st.picture ? `New picture: ${escapeHtml(st.picture.name || '')} (saved with OK)`
            : (st.server && st.server.picture ? 'Embedded in the file' : (artOf(st.item) ? "The album's picture (none embedded in the file)" : 'No picture'));
        return `<div class="si-art">${pic ? `<img src="${escapeHtml(pic)}" alt="">` : '<div class="si-noart"></div>'}
            <div class="row"><span class="muted grow">${note}</span><button class="btn" data-act="add-art">${icon('plus', 14)} Add Artwork</button></div></div>`;
    }

    function lyrics() {
        const fileLyr = st.server && st.server.lyrics;
        const rl = st.raggaeLyrics;
        // a lyrics file you imported wins over the song's own tag and over what was downloaded
        const own = rl && rl.source === 'import' ? rl : null;
        const text = st.lyricsEdit !== null ? st.lyricsEdit : ((own && own.plain) || fileLyr || (rl && rl.plain) || '');
        const KINDS = { enhanced: 'timed word by word', lrc: 'timed line by line', plain: 'without times' };
        const source = own && st.lyricsEdit === null ? `Imported: ${(own.import && own.import.name) || 'a lyrics file'}${own.import && KINDS[own.import.format] ? `, ${KINDS[own.import.format]}` : ''}`
            : st.lyricsEdit !== null || st.customLyrics ? 'Custom lyrics: written into the file with OK'
            : fileLyr ? 'From the file' : rl ? 'Found by vault-raggae (LRCLIB): not in the file' : (st.item.instrumental ? 'Instrumental: no lyrics' : st.raggaeLyrics === undefined ? 'Looking for lyrics…' : 'No lyrics found');
        return `<textarea class="input si-lyrics" id="si-lyrics" ${st.customLyrics ? '' : 'readonly'}>${escapeHtml(text)}</textarea>
            <div class="row"><label class="si-check"><input type="checkbox" id="si-custom-lyrics" ${st.customLyrics ? 'checked' : ''}> Custom lyrics</label>
            <span class="muted grow">${escapeHtml(source)}</span>
            ${own ? '<button class="btn" data-act="lyrics-undo" title="The downloaded lyrics come back">Remove import</button>' : ''}
            ${st.item.vw_id && !(st.server && st.server.readOnly) ? `<button class="btn" data-act="lyrics-import" title="An .lrc file, word-by-word ones too, or plain text">${icon('upload', 14)} Import lyrics…</button>` : ''}</div>`;
    }

    /** A lyrics file chosen here, as { name, data: base64 }, or null. */
    const pickLyrics = () => new Promise((resolve) => {
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = '.lrc,.txt';
        input.oncancel = () => resolve(null);
        input.onchange = () => {
            const f = input.files && input.files[0];
            if (!f) { resolve(null); return; }
            if (f.size > 512 * 1024) { showToast('A lyrics file is at most 512 KB', 'error'); resolve(null); return; }
            const r = new FileReader();
            r.onload = () => resolve({ name: f.name, data: String(r.result).split(',')[1] || '' });
            r.onerror = () => { showToast('The file could not be read', 'error'); resolve(null); };
            r.readAsDataURL(f);
        };
        input.click();
    });

    /** Sends a lyrics file to vault-raggae for this song (the music file is not touched); `remove`: the undo. */
    async function importLyrics(remove = false) {
        const item = st.item;
        const url = `/api/v1/tracks/${encodeURIComponent(item.id)}/lyrics/import`;
        const send = (extra) => api(url, { method: 'PUT', body: { vwId: item.vw_id, ...extra }, timeout: 60000 });
        try {
            let out;
            if (remove) out = await api(url, { method: 'DELETE', body: { vwId: item.vw_id }, timeout: 60000 });
            else {
                const file = await pickLyrics();
                if (!file) return;
                try { out = await send(file); } catch (e) {
                    if (!e.data || e.data.code !== 'does_not_fit') throw e;
                    if (!await showConfirmDialog(e.message, 'These lyrics are for another version', 'Keep the words without the times')) return;
                    out = await send({ ...file, wordsOnly: true });
                }
            }
            showToast(remove ? 'Import removed: the downloaded lyrics are back' : `Lyrics imported: ${out.lines} line${out.lines === 1 ? '' : 's'}${out.replaced_timed ? '. This file has no times, so the lyrics no longer follow the song' : ''}`, 'success');
            if (window.LyricsPanel) LyricsPanel.reload(item);
            if (!st || st.item !== item) return;
            st.raggaeLyrics = out.lyrics || null;
            st.lyricsEdit = null;
            st.customLyrics = false;
            paint();
        } catch (e) { showToast(`${remove ? 'Not removed' : 'Not imported'}: ${e.message}`, 'error'); }
    }

    function options() {
        const pb = st.options || { ...((st.item && st.item.playback) || {}) };
        st.options = pb;
        const dur = (st.server && st.server.format && st.server.format.duration) || st.item.duration || 0;
        const local = st.item.sidecar;
        const v = Math.round((Number(pb.volumeAdjust) || 0) * 100);
        return `${local ? '' : '<p class="muted">This song plays from another PC: its options are kept in its sidecar there.</p>'}
            <div class="si-grid">
            <div class="si-field"><label class="si-check"><input type="checkbox" data-opt="startOn" ${pb.startAt ? 'checked' : ''} ${local ? '' : 'disabled'}> start</label>
                <input class="input" data-opt="startAt" value="${clock(pb.startAt || 0)}" ${local ? '' : 'disabled'}></div>
            <div class="si-field"><label class="si-check"><input type="checkbox" data-opt="stopOn" ${pb.stopAt ? 'checked' : ''} ${local ? '' : 'disabled'}> stop</label>
                <input class="input" data-opt="stopAt" value="${clock(pb.stopAt || dur)}" ${local ? '' : 'disabled'}></div>
            <label class="si-check si-field--wide"><input type="checkbox" data-opt="skipShuffle" ${pb.skipShuffle ? 'checked' : ''} ${local ? '' : 'disabled'}> Skip when shuffling</label>
            <div class="si-field si-field--wide"><label>volume adjust <span class="mono" id="si-vol-label">${v > 0 ? '+' : ''}${v} %</span></label>
                <div class="si-range"><span class="muted">−100 %</span><input type="range" min="-100" max="100" step="5" value="${v}" data-opt="volumeAdjust" ${local ? '' : 'disabled'}><span class="muted">+100 %</span></div></div>
            </div>`;
    }

    function file() {
        const it = st.item;
        const f = (st.server && st.server.format) || {};
        const d = st.disk || {};
        const kv = (label, value, { mono = false, href = null } = {}) => {
            if (value === undefined || value === null || value === '' || (Array.isArray(value) && !value.length)) return '';
            const text = escapeHtml(Array.isArray(value) ? value.join(', ') : String(value));
            return `<div><dt>${escapeHtml(label)}</dt><dd${mono ? ' class="mono"' : ''}>${href ? `<a href="${escapeHtml(href)}" target="_blank" rel="noreferrer">${text}</a>` : text}</dd></div>`;
        };
        const inLists = LIB.shared.filter(p => (p.trackIds || []).includes(it.id)).map(p => p.name);
        const listening = (d.sidecar && d.sidecar.listening) || {};
        return `<dl class="si-kv">
            <div class="si-section">File</div>
            ${kv('kind', [f.codecLong || f.codec, f.container].filter(Boolean).join(' · '))}
            ${kv('duration', f.duration ? formatDuration(f.duration) : (it.duration ? formatDuration(it.duration) : null))}
            ${kv('bit rate', f.bitRate ? `${Math.round(f.bitRate / 1000)} kbps` : null)}
            ${kv('sample rate', f.sampleRate ? `${(f.sampleRate / 1000).toFixed(3)} kHz` : null)}
            ${kv('channels', f.channelLayout || f.channels)}
            ${kv('bit depth', f.bitsPerSample ? `${f.bitsPerSample}-bit` : null)}
            ${kv('size', (f.size || it.size) ? `${formatBytes(f.size || it.size)} (${Number(f.size || it.size).toLocaleString()} bytes)` : null)}
            ${kv('date added', when(it.mtime))}
            ${kv('date modified', d.file ? when(d.file.modified) : null)}
            ${kv('date created', d.file ? when(d.file.created) : null)}
            ${kv('plays from', it.local ? 'This PC (disk)' : `Streamed: ${it.src || ''}`)}
            <div style="grid-column: 1 / -1">${kv('location', it.path, { mono: true })}</div>
            <div style="grid-column: 1 / -1">${kv('sidecar', d.sidecar ? d.sidecar.file : null, { mono: true })}</div>
            <div class="si-section">Listening</div>
            ${kv('plays', String(it.plays || 0))}${kv('skips', String(it.skips || 0))}
            ${kv('last played', when(it.last_played))}${kv('last skipped', when(listening.last_skipped))}
            ${kv('favorite', window.isFavorite && isFavorite(it) ? 'Yes' : 'No')}${kv('in playlists', inLists)}
            <div class="si-section">Identifiers</div>
            ${kv('vault-music id', it.id, { mono: true })}${kv('album id', it.albumId, { mono: true })}
            ${kv('vault-raggae vw_id', it.vw_id, { mono: true })}
            ${kv('media index id', d.sidecar && d.sidecar.vw ? d.sidecar.vw.id : null, { mono: true })}
            </dl>`;
    }

    function musicbrainz() {
        const d = st.disk || {};
        const aj = d.albumJson || {};
        const ajm = aj.musicbrainz || {};
        const ajTrack = (aj.tracks || []).find(t => t.file && st.item.name && t.file.toLowerCase() === st.item.name.toLowerCase()) || {};
        const an = d.albumNfo || {};
        const arn = d.artistNfo || {};
        const L = st.lookup;
        const m = L && L.match;
        const mb = (kind, id) => (id ? { mono: true, href: `https://musicbrainz.org/${kind}/${id}` } : {});
        const kv = (label, value, { mono = false, href = null } = {}) => {
            if (value === undefined || value === null || value === '' || (Array.isArray(value) && !value.length)) return '';
            const text = escapeHtml(Array.isArray(value) ? value.join(', ') : String(value));
            return `<div><dt>${escapeHtml(label)}</dt><dd${mono ? ' class="mono"' : ''}>${href ? `<a href="${escapeHtml(href)}" target="_blank" rel="noreferrer">${text}</a>` : text}</dd></div>`;
        };
        const rec = L === undefined ? kv('status', 'Looking it up…') : !m ? kv('status', L && L.error ? L.error : 'No recording matched') : [
            kv('title', m.title), kv('artist', m.artist), kv('artist MBID', m.artistMbid, mb('artist', m.artistMbid)),
            kv('length', m.length ? formatDuration(m.length > 20000 ? m.length / 1000 : m.length) : null),
            kv('recording MBID', m.recordingMbid, mb('recording', m.recordingMbid)),
            kv('release', m.album), kv('release MBID', m.releaseMbid, mb('release', m.releaseMbid)),
            kv('release group MBID', m.releaseGroupMbid, mb('release-group', m.releaseGroupMbid)),
            kv('type', m.releaseType), kv('release date', m.releaseDate), kv('original year', m.originalYear), kv('country', m.country),
            kv('track', m.trackNumber ? `${m.trackNumber}${m.trackCount ? ` of ${m.trackCount}` : ''}` : null), kv('disc', m.discNumber), kv('genres', m.genres),
        ].join('');
        const diskRelease = ajTrack.releaseMbid || ajm.releaseMbid || an.musicbrainzalbumid || null;
        const diskRecording = ajTrack.recordingMbid || null;
        const differs = (diskRelease || diskRecording) && (!m
            || (diskRelease && diskRelease !== m.releaseMbid) || (diskRecording && diskRecording !== m.recordingMbid));
        const head = `<dl class="si-kv"><div class="si-section">The recording it matches (reference lookup)</div>${rec}`;
        if (!differs) return `${head}</dl>`;
        return `${head}
            <div class="si-section">The album match on disk differs (album.json / album.nfo / artist.nfo)</div>
            ${kv('album', aj.album || an.title)}${kv('artist', aj.artist || an.artist)}
            ${kv('release date', aj.releaseDate || an.releasedate || an.premiered)}${kv('genres', aj.genres || an.genre)}
            ${kv('release MBID', ajm.releaseMbid || an.musicbrainzalbumid, mb('release', ajm.releaseMbid || an.musicbrainzalbumid))}
            ${kv('release group MBID', ajm.releaseGroupMbid, mb('release-group', ajm.releaseGroupMbid))}
            ${kv('artist MBID', ajm.artistMbid || an.musicbrainzartistid || arn.musicbrainzartistid, mb('artist', ajm.artistMbid || an.musicbrainzartistid || arn.musicbrainzartistid))}
            ${kv('recording MBID (this file)', ajTrack.recordingMbid, mb('recording', ajTrack.recordingMbid))}
            ${kv('artist country', arn.country)}</dl>`;
    }

    // ── editing ──
    function bind(wrap) {
        wrap.querySelectorAll('[data-field]').forEach(inp => inp.addEventListener('input', () => {
            const key = inp.dataset.field;
            st.edits[key] = inp.type === 'checkbox' ? inp.checked : inp.value;
            inp.classList.toggle('is-changed', inp.type !== 'checkbox' && inp.value !== tagValue(key));
        }));
        wrap.querySelectorAll('[data-opt]').forEach(inp => inp.addEventListener('input', () => {
            collect();
            if (inp.dataset.opt === 'volumeAdjust') {
                const v = parseInt(inp.value, 10);
                el('si-vol-label').textContent = `${v > 0 ? '+' : ''}${v} %`;
            }
        }));
        const add = wrap.querySelector('[data-act="add-art"]');
        if (add) add.onclick = async () => {
            const pic = await window.vm.pickImageData();
            if (!pic) return;
            if (pic.error) { showToast(pic.error, 'error'); return; }
            if (!/^image\/(jpeg|png)$/.test(pic.mime)) { showToast('A song\'s picture is a JPEG or a PNG', 'error'); return; }
            st.picture = pic;
            paint();
        };
        const imp = wrap.querySelector('[data-act="lyrics-import"]');
        if (imp) imp.onclick = () => importLyrics();
        const undo = wrap.querySelector('[data-act="lyrics-undo"]');
        if (undo) undo.onclick = () => importLyrics(true);
        const custom = wrap.querySelector('#si-custom-lyrics');
        if (custom) custom.onchange = () => {
            st.customLyrics = custom.checked;
            if (custom.checked && st.lyricsEdit === null) st.lyricsEdit = el('si-lyrics').value;
            if (!custom.checked) st.lyricsEdit = (st.server && st.server.lyrics) ? '' : null;   // unticked: the file's lyrics go
            paint();
        };
        const ta = wrap.querySelector('#si-lyrics');
        if (ta) ta.addEventListener('input', () => { if (st.customLyrics) st.lyricsEdit = ta.value; });
        const first = wrap.querySelector('.si-body input:not([type=checkbox]), .si-body textarea');
        if (first && st.tab === 'details') first.focus();
    }

    /** The Options tab's inputs into st.options. */
    function collect() {
        const w = st.back.querySelector('.dialog');
        const get = (k) => w.querySelector(`[data-opt="${k}"]`);
        if (!get('startAt')) return;
        const pb = {};
        if (get('startOn').checked) { const v = secs(get('startAt').value); if (v > 0) pb.startAt = v; }
        if (get('stopOn').checked) { const v = secs(get('stopAt').value); if (v > 0) pb.stopAt = v; }
        if (get('skipShuffle').checked) pb.skipShuffle = true;
        const vol = parseInt(get('volumeAdjust').value, 10) / 100;
        if (vol) pb.volumeAdjust = vol;
        st.options = pb;
    }

    function dirty() {
        const tags = Object.entries(st.edits).some(([k, v]) => k !== 'compilation' && v !== tagValue(k))
            || (st.edits.compilation !== undefined && st.edits.compilation !== (((st.server && st.server.tags) || {}).compilation === '1'));
        const opts = st.options && JSON.stringify(st.options) !== JSON.stringify(st.item.playback || {});
        return tags || Boolean(st.picture) || st.lyricsEdit !== null || opts;
    }

    async function go(step) {
        collect();
        const i = st.list.findIndex(t => norm(t.path) === norm(st.item.path));
        const next = st.list[i + step];
        if (!next) return;
        if (dirty() && !(await showConfirmDialog('Save the changes to this song first?', 'Unsaved changes', 'Save'))) {
            // not saved: they are dropped
        } else if (dirty()) {
            if (!(await save())) return;
        }
        st.item = next;
        st.edits = {};
        st.picture = null;
        st.lyricsEdit = null;
        st.options = null;
        load();
    }

    function cancel() {
        if (st && st.back) st.back.remove();
        st = null;
    }

    async function ok() {
        collect();
        if (await save()) cancel();
    }

    /** Writes what changed: tags / lyrics / picture into the file, options into the sidecar. True when all went. */
    async function save() {
        const item = st.item;
        const status = el('si-status');
        const t = (st.server && st.server.tags) || {};
        const tags = {};
        const pair = (n, of) => (n ? (of ? `${n}/${of}` : String(n)) : '');
        for (const [k, v] of Object.entries(st.edits)) {
            if (['track', 'track_total', 'disc', 'disc_total', 'compilation'].includes(k)) continue;
            if (v !== tagValue(k)) tags[k] = v;
        }
        if (['track', 'track_total'].some(k => st.edits[k] !== undefined && st.edits[k] !== tagValue(k))) tags.track = pair(valueOf('track'), valueOf('track_total'));
        if (['disc', 'disc_total'].some(k => st.edits[k] !== undefined && st.edits[k] !== tagValue(k))) tags.disc = pair(valueOf('disc'), valueOf('disc_total'));
        if (st.edits.compilation !== undefined && st.edits.compilation !== (t.compilation === '1')) tags.compilation = st.edits.compilation ? '1' : '';
        const body = {};
        if (Object.keys(tags).length) body.tags = tags;
        if (st.lyricsEdit !== null) body.lyrics = st.lyricsEdit;
        if (st.picture) body.picture = { data: st.picture.data, mime: st.picture.mime };
        try {
            if (Object.keys(body).length) {
                if (status) status.textContent = 'Writing the tags…';
                const out = await api(`/api/v1/tracks/${encodeURIComponent(item.id)}/tags`, { method: 'PUT', body, timeout: 120000 });
                applyToItem(item, out.tags || {}, Object.keys(body.tags || {}));
                if (out.raggae && out.raggae !== 'refreshed') console.warn('[songinfo] vault-raggae:', out.raggae);
                st.server = { ...st.server, ...out };
                st.edits = {};
                st.picture = null;
                st.lyricsEdit = null;
            }
            const wanted = st.options;
            if (wanted && JSON.stringify(wanted) !== JSON.stringify(item.playback || {})) {
                if (!item.sidecar) throw new Error("the song's options live on the PC that has the file");
                const saved = await window.vm.setPlayback(item.path, wanted);
                if (saved === null) throw new Error("the song's sidecar could not be written");
                item.playback = Object.keys(saved).length ? saved : null;
                const lib = LIB.byPath.get(norm(item.path));
                if (lib && lib !== item) lib.playback = item.playback;
                if (window.refreshSongOptions) window.refreshSongOptions(item);
            }
            if (Object.keys(body).length) showToast(`Saved "${musicTitleOf(item)}"`, 'success');
            return true;
        } catch (e) {
            if (status) status.textContent = '';
            showToast(`Could not save: ${e.message}`, 'error');
            return false;
        }
    }

    /** The new tags on the song the app shows (its list, the player) until the library reloads with them. */
    /** `sent`: the tags this save wrote. A tag sent empty was removed from the file, so it is absent from `tags`:
     *  the song shows it cleared too (not the old value) until the library reloads. */
    function applyToItem(item, tags, sent = [], reopen = true) {
        const lib = LIB.byPath.get(norm(item.path));
        const n = (v) => (parseInt(String(v || '').split('/')[0], 10) || null);
        const has = (k) => sent.includes(k);
        const val = (...keys) => { for (const k of keys) if (tags[k] !== undefined) return tags[k]; return ''; };
        for (const it of new Set([item, lib].filter(Boolean))) {
            if (has('title')) it.title = val('title') || null;          // none: the file name shows (musicTitleOf)
            if (has('artist')) it.artist = val('artist') || null;
            if (has('album')) it.album = val('album') || null;
            if (has('album_artist')) it.album_artist = val('album_artist', 'albumartist') || null;
            if (has('genre')) it.genre = val('genre') || null;
            if (has('date')) it.year = parseInt(String(val('date', 'year')), 10) || null;
            if (has('track')) it.track = n(val('track'));
            if (has('disc')) it.disc = n(val('disc'));
        }
        const cur = Tracks.current && Tracks.current();
        if (reopen && cur && cur.key) App.open(cur.key, { keepFilter: true, replace: true });
        if (window.getCurrentAudioItem && getCurrentAudioItem() && norm(getCurrentAudioItem().path) === norm(item.path)) {
            window.dispatchEvent(new CustomEvent('vault-music-retag', { detail: { item } }));
        }
    }

    // ── Several songs at once (operator, Thu 03 Dec 2026): the Details tab alone, with only the fields songs share
    // (no title, no track number). A field every song has the same value in shows it; a field they differ in is
    // empty with "Mixed" and is left alone unless typed into. OK writes the typed fields into every song's tags. ──
    const BATCH_FIELDS = [
        ['artist', 'artist'], ['album_artist', 'album artist'], ['album', 'album', 'wide'], ['composer', 'composer', 'wide'],
        ['genre', 'genre'], ['date', 'year'], ['disc', 'disc'], ['disc_total', 'of'],
        ['track_total', 'tracks on the album'], ['grouping', 'grouping'], ['copyright', 'copyright', 'wide'], ['comment', 'comment', 'wide'],
    ];
    let bt = null;          // { songs, tags: Map(id -> tags), read, failed, edits, back, saving }

    function openBatch(songs) {
        songs = (songs || []).filter(t => t && !t.missing);
        if (songs.length < 2) { if (songs[0]) open(songs[0], songs); return; }
        if (bt && bt.back && bt.back.isConnected) bt.back.remove();
        bt = { songs, tags: new Map(), read: 0, failed: 0, edits: {}, saving: false };
        bt.back = showHtmlDialog('<div class="si-wrap"></div>', 'dialog--info dialog--batch', { closeButton: false, dismissable: false });
        bt.back.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') { e.stopPropagation(); closeBatch(); }
            if (e.key === 'Enter' && e.target.tagName === 'INPUT' && e.target.type !== 'checkbox') { e.preventDefault(); batchOk(); }
        });
        let downInside = false;
        const back = bt.back;
        back.addEventListener('mousedown', (e) => { downInside = e.target !== back; });
        back.addEventListener('click', (e) => { if (e.target === back && !downInside && bt && !bt.saving) closeBatch(); });
        paintBatch();
        readAll();
    }

    /** Every song's tags, six at a time (the server runs ffprobe for each). */
    async function readAll() {
        const mine = bt;
        let next = 0;
        const worker = async () => {
            while (bt === mine && next < mine.songs.length) {
                const it = mine.songs[next++];
                try {
                    const r = await api(`/api/v1/tracks/${encodeURIComponent(it.id)}/tags`, { timeout: 30000 });
                    mine.tags.set(it.id, (r && r.tags) || {});
                } catch (_) { mine.failed++; }
                mine.read++;
                if (bt === mine) progress();
            }
        };
        await Promise.all(Array.from({ length: Math.min(6, mine.songs.length) }, worker));
        if (bt === mine) paintBatch();
    }

    function tagOf(t, key) {
        if (key === 'track_total') { const [, of] = split(t.track || t.tracknumber); return of || t.tracktotal || t.totaltracks || ''; }
        if (key === 'disc' || key === 'disc_total') { const [n, of] = split(t.disc || t.discnumber); return key === 'disc' ? n : (of || t.disctotal || t.totaldiscs || ''); }
        if (key === 'date') return String(t.date || t.year || '').slice(0, 10);
        if (key === 'album_artist') return t.album_artist || t.albumartist || t['album artist'] || '';
        if (key === 'compilation') return t.compilation === '1' ? '1' : '';
        return t[key] || '';
    }

    /** The value every song shares, or null when they differ. */
    function common(key) {
        const vals = new Set(bt.songs.filter(s => bt.tags.has(s.id)).map(s => tagOf(bt.tags.get(s.id), key)));
        return vals.size === 1 ? [...vals][0] : (vals.size ? null : '');
    }

    function progress() {
        const s = bt.back.querySelector('#si-status');
        if (s && bt.read < bt.songs.length) s.textContent = `Reading the tags… ${bt.read} / ${bt.songs.length}`;
    }

    function batchHead() {
        const arts = [...new Set(bt.songs.map(artOf).filter(Boolean))].slice(0, 4);
        const mosaic = arts.length > 1
            ? `<div class="si-mosaic si-mosaic--${arts.length}">${arts.map(a => `<img src="${escapeHtml(a)}" alt="">`).join('')}</div>`
            : arts.length ? `<img src="${escapeHtml(arts[0])}" alt="">` : '<div class="si-noart"></div>';
        const names = (key) => [...new Set(bt.songs.map(s => s[key]).filter(Boolean))];
        const sum = (list, one) => (list.length === 1 ? list[0] : list.length ? `${list.length} ${one}` : '');
        const total = bt.songs.reduce((a, s) => a + (Number(s.duration) || 0), 0);
        return `<div class="si-head">${mosaic}
            <div><h3>${bt.songs.length} songs</h3>
            <div class="muted">${escapeHtml(sum(names('artist'), 'artists'))}</div>
            <div class="muted">${escapeHtml(sum(names('album'), 'albums'))}</div>
            <div class="si-badges">${total ? escapeHtml(formatDuration(total)) : ''}</div></div>
            <button class="icon-btn si-close" data-act="close" title="Close" aria-label="Close">${icon('close', 16)}</button></div>`;
    }

    function paintBatch() {
        const wrap = bt.back.querySelector('.dialog');
        const ready = bt.read >= bt.songs.length;
        const field = ([key, label, wide]) => {
            const c = ready ? common(key) : '';
            const v = bt.edits[key] !== undefined ? bt.edits[key] : (c || '');
            const small = ['track_total', 'disc', 'disc_total', 'date'].includes(key);
            return `<div class="si-field${wide ? ' si-field--wide' : ''}"><label for="si-b-${key}">${label}</label>
                <input class="input${bt.edits[key] !== undefined ? ' is-changed' : ''}" id="si-b-${key}" data-bfield="${key}" value="${escapeHtml(v)}"
                ${c === null && bt.edits[key] === undefined ? 'placeholder="Mixed"' : ''}${small ? ' inputmode="numeric"' : ''} ${ready ? '' : 'disabled'}></div>`;
        };
        const comp = ready ? common('compilation') : '';
        wrap.innerHTML = `${batchHead()}
            <div class="si-tabs"><button class="si-tab active">Details</button></div>
            <div class="si-body"><div class="si-grid">${BATCH_FIELDS.map(field).join('')}
                <label class="si-check si-field--wide"><input type="checkbox" data-bfield="compilation" ${ready ? '' : 'disabled'}
                ${(bt.edits.compilation !== undefined ? bt.edits.compilation : comp === '1') ? 'checked' : ''}> Album is a compilation</label></div>
                ${bt.failed ? `<p class="muted">${bt.failed} song${bt.failed === 1 ? '' : 's'} could not be read: they are left out.</p>` : ''}</div>
            <div class="si-foot">
                <span class="grow muted" id="si-status"></span>
                <button class="btn" data-act="cancel">Cancel</button>
                <button class="btn btn-primary" data-act="ok" ${ready ? '' : 'disabled'}>OK</button>
            </div>`;
        wrap.querySelector('[data-act="cancel"]').onclick = closeBatch;
        wrap.querySelector('[data-act="close"]').onclick = closeBatch;
        wrap.querySelector('[data-act="ok"]').onclick = batchOk;
        const cb = wrap.querySelector('input[type=checkbox][data-bfield]');
        if (cb && ready && comp === null && bt.edits.compilation === undefined) cb.indeterminate = true;
        wrap.querySelectorAll('[data-bfield]').forEach(inp => inp.addEventListener('input', () => {
            bt.edits[inp.dataset.bfield] = inp.type === 'checkbox' ? inp.checked : inp.value;
            inp.classList.add('is-changed');
            inp.removeAttribute('placeholder');
        }));
        progress();
        const first = wrap.querySelector('.si-body input:not([type=checkbox]):not([disabled])');
        if (first) first.focus();
    }

    function closeBatch() {
        if (bt && bt.back) bt.back.remove();
        bt = null;
    }

    /** One song's tag changes: the typed fields; a total or disc keeps the song's own number beside it. */
    function batchTags(t) {
        const e = bt.edits;
        const out = {};
        for (const [k, v] of Object.entries(e)) {
            if (['track_total', 'disc', 'disc_total', 'compilation'].includes(k)) continue;
            if (v !== tagOf(t, k)) out[k] = v;
        }
        const pair = (n, of) => (n ? (of ? `${n}/${of}` : String(n)) : '');
        if (e.track_total !== undefined) {
            const [n] = split(t.track || t.tracknumber);
            const v = pair(n, e.track_total);
            if (n && v !== String(t.track || t.tracknumber || '')) out.track = v;
        }
        if (e.disc !== undefined || e.disc_total !== undefined) {
            const disc = e.disc !== undefined ? e.disc : tagOf(t, 'disc');
            const v = pair(disc, e.disc_total !== undefined ? e.disc_total : tagOf(t, 'disc_total'));
            if (v !== String(t.disc || t.discnumber || '')) out.disc = v;
        }
        if (e.compilation !== undefined && (e.compilation ? '1' : '') !== tagOf(t, 'compilation')) out.compilation = e.compilation ? '1' : '';
        return out;
    }

    async function batchOk() {
        if (!bt || bt.saving) return;
        const mine = bt;
        const todo = mine.songs.filter(s => mine.tags.has(s.id)).map(s => [s, batchTags(mine.tags.get(s.id))]).filter(([, t]) => Object.keys(t).length);
        if (!todo.length) { closeBatch(); return; }
        mine.saving = true;
        mine.back.querySelectorAll('button, input').forEach(b => { if (b.dataset.act !== 'cancel') b.disabled = true; });
        const status = mine.back.querySelector('#si-status');
        let done = 0, failed = 0, next = 0;
        const worker = async () => {
            while (next < todo.length && bt === mine) {
                const [item, tags] = todo[next++];
                try {
                    const out = await api(`/api/v1/tracks/${encodeURIComponent(item.id)}/tags`, { method: 'PUT', body: { tags }, timeout: 120000 });
                    applyToItem(item, out.tags || {}, Object.keys(tags), false);
                } catch (e) { failed++; console.warn('[songinfo] batch', item.path, e.message); }
                done++;
                if (status) status.textContent = `Writing the tags… ${done} / ${todo.length}`;
            }
        };
        await Promise.all(Array.from({ length: Math.min(3, todo.length) }, worker));
        const cur = Tracks.current && Tracks.current();
        if (cur && cur.key) App.open(cur.key, { keepFilter: true, replace: true });
        showToast(failed ? `Saved ${done - failed} of ${todo.length} songs (${failed} failed)` : `Saved ${todo.length} songs`, failed ? 'error' : 'success');
        if (bt === mine) closeBatch();
    }

    window.SongInfo = { open, openBatch };
})();
