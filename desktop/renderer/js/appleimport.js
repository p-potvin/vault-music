/* Import from Apple Music (Settings; michael, 24 Dec 2026). Reads the library of the Apple Music app signed in on this
   Windows PC (its own file; no Apple account, password or key), shows what it holds, and on Import makes its playlists
   again in the Apple Music section. They are not the user's own: a second import updates them, and playlists people made
   are never touched. On the PC that holds the music, the owner's import is the library snapshot it always was. */
(function () {
    const CHUNK = 500;
    const n = (v) => Number(v || 0).toLocaleString();
    const headers = () => ({ 'x-device-id': window.vm.deviceId() });
    const call = (path, o = {}) => api(`/api/v1/apple-import${path}`, { timeout: 120000, ...o, headers: headers() });

    /** What this device imported: { role, import, playlists, stats }; null from a server without it. */
    async function mine() { try { return window.vm.deviceId ? await call('') : null; } catch (_) { return null; } }

    async function upload(lib, separate, step) {
        let go = await call('', { method: 'POST', body: { source: 'apple-windows', songs: lib.songs.length, playlists: lib.playlists.length, separate } });
        const id = go.id;
        for (const kind of ['songs', 'playlists']) {
            while (go.next[kind] !== null) {
                const from = go.next[kind];
                go = await call(`/${id}/${kind}/${from}`, { method: 'PUT', body: { items: lib[kind].slice(from, from + CHUNK) } });
                step(kind, go.next[kind] === null ? lib[kind].length : go.next[kind], lib[kind].length);
            }
        }
        return call(`/${id}/finish`, { method: 'POST', body: {} });
    }

    async function open() {
        const back = showHtmlDialog('<h3>Import from Apple Music</h3><div id="ai-body">Reading the Apple Music library on this PC…</div><div class="row" id="ai-foot"><span class="grow"></span><button class="btn" data-a="close">Close</button></div>', 'dialog--wide', { closeButton: false });
        const body = back.querySelector('#ai-body');
        const foot = back.querySelector('#ai-foot');
        const say = (html) => { if (back.isConnected) body.innerHTML = html; };
        const [lib, before, health] = await Promise.all([window.vm.readAppleLibrary(), mine(), api('/health').catch(() => ({}))]);
        if (!back.isConnected) return;
        if (!lib || lib.error) { say(`<p>${escapeHtml((lib && lib.error) || 'The library could not be read.')}</p><p class="muted">The Apple Music app from the Microsoft Store has to be installed, opened and signed in once on this PC.</p>`); return; }
        const role = before ? before.role : 'owner';
        const snapshot = role === 'owner' && /^https?:\/\/(127\.0\.0\.1|localhost)[:/]/.test(`${window.SERVER}/`) && health.library && health.library.mode === 'local';
        const had = before && before.import;
        const songs = lib.songs;
        say(`<dl class="kv"><dt>Playlists</dt><dd>${n(lib.playlists.length)}</dd><dt>Songs</dt><dd>${n(songs.length)}</dd>
                <dt>Favorites</dt><dd>${n(songs.filter(s => s.favorite).length)}</dd><dt>Plays</dt><dd>${n(songs.reduce((k, s) => k + s.plays, 0))}</dd></dl>
            <p>The playlists come into the Apple Music section. ${had || snapshot ? 'Importing again updates them. ' : ''}Playlists people made here are not touched, and nothing is downloaded: songs that are not in the library can be requested.</p>
            ${role === 'person' ? '<p>Your favorites, plays and taste stay yours, apart from the owner’s.</p>' : ''}
            ${role === 'unknown' ? '<label class="si-check"><input type="checkbox" id="ai-owner"> This is my own server: it is my library</label>' : ''}
            ${had ? `<p class="muted">Last import: ${escapeHtml(new Date(had.at).toLocaleString())}, ${n(had.playlists)} playlists.</p>` : ''}`);
        const go = document.createElement('button');
        go.className = 'btn btn-primary';
        go.textContent = had || snapshot ? 'Update' : 'Import';
        foot.append(go);
        if (had && !snapshot) {
            const off = document.createElement('button');
            off.className = 'btn btn-danger';
            off.textContent = 'Remove import';
            off.onclick = async () => {
                if (!await showConfirmDialog('The imported playlists leave the Apple Music section. Playlists people made stay.', 'Remove the import', 'Remove', true)) return;
                try { await call('', { method: 'DELETE' }); await App.reloadApple(); Tracks.renderSidebar(); showToast('Import removed'); back.remove(); } catch (e) { showToast(`Not removed: ${e.message}`, 'error'); }
            };
            foot.insertBefore(off, foot.firstChild);
        }
        go.onclick = async () => {
            const separate = !(back.querySelector('#ai-owner') || {}).checked;
            go.disabled = true;
            say('<p id="ai-step">Sending…</p><div class="bar"><div id="ai-bar" style="width:0"></div></div>');
            try {
                let text;
                if (snapshot) {
                    const r = await api('/api/v1/downloads/apple-music-local/backup-and-scan', { method: 'POST', timeout: 600000 });
                    if (r.snapshot && r.snapshot.success === false) throw new Error(r.snapshot.error);
                    text = `${n(r.totalPlaylists)} playlists are up to date.`;
                } else {
                    const total = songs.length + lib.playlists.length;
                    const r = await upload(lib, separate, (kind, at) => {
                        const done = kind === 'songs' ? at : songs.length + at;
                        if (el('ai-bar')) { el('ai-bar').style.width = `${(done / total * 100).toFixed(1)}%`; el('ai-step').textContent = `${kind === 'songs' ? 'Songs' : 'Playlists'}: ${n(at)} sent`; }
                    });
                    text = `${n(r.playlists)} playlists imported. ${n(r.inLibrary)} of ${n(r.songs)} songs are in the library.`;
                }
                await App.reloadApple();
                Tracks.renderSidebar();
                say(`<p>${text}</p>`);
                go.remove();
            } catch (e) {
                say(`<p>The import stopped: ${escapeHtml(e.message)}</p><p class="muted">Nothing changed. Try again: it goes on where it stopped.</p>`);
                go.textContent = 'Try again';
                go.disabled = false;
            }
        };
    }

    window.AppleImport = { open, mine };
})();
