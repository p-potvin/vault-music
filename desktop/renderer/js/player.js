/* ==========================================================================
   Player bar — vault-explorer's js/audio-bar.js, on vault-music's library.

   Play / pause, next / previous, seek, volume / mute, shuffle, repeat (off / all / one), MediaSession, Space and
   Alt+arrows, saved state, the spectrum analyser for the visualizer, and plays / skips in each song's sidecar
   (a play once the song has played half its length or 4 minutes, counted when the song is left; leaving it within
   20 seconds is a skip).
   A song on this PC plays from disk; one that is not (the app pointed at another server) streams from vault-music.
   ========================================================================== */
(function () {
    const STATE_KEY = 'vault-music-playback-state';

    let audioEl = null;
    let currentPlaylist = [];
    let currentIndex = -1;
    let isPlaying = false;
    let isShuffle = false;
    let repeatMode = 'off';
    let shuffledIndices = [];
    let shufflePos = -1;
    let isMuted = false;
    let prevVolume = 0.8;
    let isDraggingSeek = false;
    let countedFor = null;
    let audioCtx = null;
    let analyser = null;

    function getAudio() {
        if (!audioEl) {
            audioEl = document.createElement('audio');
            audioEl.style.display = 'none';
            audioEl.preload = 'metadata';
            document.body.appendChild(audioEl);
            audioEl.addEventListener('timeupdate', checkPlayCounted);
            // a song vault-raggae has no length for yet: the player's (operator, Tue 01 Dec 2026: empty Time cells)
            audioEl.addEventListener('loadedmetadata', () => {
                const item = currentPlaylist[currentIndex];
                if (!item || item.duration || !isFinite(audioEl.duration) || !audioEl.duration) return;
                for (const it of [item, window.LIB && LIB.byPath.get(String(item.path).replace(/\//g, '\\').toLowerCase())]) {
                    if (it) it.duration = audioEl.duration;
                }
                const row = document.querySelector(`.audio-track-row[data-path="${CSS.escape(String(item.path).replace(/\//g, '\\').toLowerCase())}"] [data-col="duration"] .mt-text`);
                if (row) row.textContent = formatDuration(audioEl.duration);
            });
            audioEl.addEventListener('play', () => {
                if (audioEl.currentTime === 0) countedFor = null;      // Repeat One: a new pass is a new play
                if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume();
            });
        }
        return audioEl;
    }

    function getAnalyser() {
        if (analyser) return analyser;
        if (!window.AudioContext) return null;
        try {
            const a = getAudio();
            audioCtx = new AudioContext();
            const src = audioCtx.createMediaElementSource(a);
            analyser = audioCtx.createAnalyser();
            analyser.fftSize = 256;
            analyser.smoothingTimeConstant = 0.78;
            src.connect(analyser);
            analyser.connect(audioCtx.destination);
            if (!a.paused) audioCtx.resume();
        } catch (e) {
            console.warn('[player] spectrum unavailable:', e.message);
            analyser = null;
        }
        return analyser;
    }

    // ── Plays and skips ──
    // A song that played half its length (or 4 min) is a play at once in the listening history, but the play count
    // shown (the sidecar's `listening.plays`) only goes up once the song is left: the next one starts, it ends, or
    // the window closes (operator, Tue 01 Dec 2026).
    let pendingPlay = null;
    function checkPlayCounted() {
        const a = audioEl;
        const item = currentPlaylist[currentIndex];
        if (!a || !item || countedFor === item.path || !a.duration) return;
        if (a.currentTime >= Math.min(a.duration / 2, 240)) {
            countedFor = item.path;
            logEvent('play', item);
            pendingPlay = item;
        }
    }
    function commitPlay() {
        const item = pendingPlay;
        pendingPlay = null;
        if (item) bumpSidecar(item, 'play');
    }
    window.addEventListener('beforeunload', commitPlay);
    /** One listening-history event (main.js sends it to the server, queued while it is down); every song counts. */
    function logEvent(kind, item = currentPlaylist[currentIndex]) {
        if (!item || item.missing || !window.vm.addHistory) return;
        Promise.resolve(window.vm.addHistory({ kind, item, listened: audioEl ? audioEl.currentTime : null,
            context: currentContext, shuffle: isShuffle, repeat: repeatMode })).catch(() => {});
    }
    window.logListeningEvent = logEvent;      // favourites and playlist changes (tracks.js)

    function recordListening(item, kind) {
        logEvent(kind, item);
        bumpSidecar(item, kind);
    }
    function bumpSidecar(item, kind) {
        if (!item.local) return;           // a streamed song's sidecar is on the server's disk, not ours
        const call = kind === 'skip' ? window.vm.recordSkip : window.vm.recordPlay;
        Promise.resolve(call(item.path)).then((listening) => {
            if (listening) window.dispatchEvent(new CustomEvent('vault-music-listening', { detail: { path: item.path, listening } }));
        }).catch(() => {});
    }
    function noteSkip() {
        const a = audioEl;
        const item = currentPlaylist[currentIndex];
        if (a && item && countedFor !== item.path && a.currentTime > 0 && a.currentTime < 20) recordListening(item, 'skip');
    }

    // ── Saved state ──
    function loadSavedState() {
        try { return JSON.parse(localStorage.getItem(STATE_KEY) || 'null'); } catch (_) { return null; }
    }
    // Also kept in settings.json (written at once by the main process): localStorage reaches the disk lazily, so a
    // window ended rather than closed lost the last shuffle / repeat / volume (operator, Mon 30 Nov 2026).
    let settingsTimer = null;
    function saveCurrentState() {
        const a = getAudio();
        const item = currentPlaylist[currentIndex];
        const state = {
            trackPath: item ? item.path : null,
            currentTime: a ? a.currentTime : 0,
            volume: a ? (isMuted ? prevVolume : a.volume) : 0.8,
            isShuffle,
            repeatMode,
        };
        try { localStorage.setItem(STATE_KEY, JSON.stringify(state)); } catch (_) {}
        if (window.SETTINGS && window.saveSettings) {
            window.SETTINGS.player = state;
            clearTimeout(settingsTimer);
            settingsTimer = setTimeout(() => { Promise.resolve(window.saveSettings()).catch(() => {}); }, 400);
        }
    }
    function savedState() {
        const fromSettings = window.SETTINGS && window.SETTINGS.player;
        return (fromSettings && typeof fromSettings === 'object') ? fromSettings : loadSavedState();
    }
    function applyState(saved) {
        if (!saved) return;
        isShuffle = Boolean(saved.isShuffle);
        updateShuffleUI();
        if (['off', 'all', 'one'].includes(saved.repeatMode)) { repeatMode = saved.repeatMode; updateRepeatUI(); }
        if (typeof saved.volume === 'number') {
            const a = getAudio();
            el('audio-bar-volume').value = saved.volume;
            a.volume = saved.volume;
            updateVolumeIcon(a.volume);
        }
    }

    function buildShuffleQueue(startIdx) {
        shuffledIndices = currentPlaylist.map((_, i) => i);
        for (let i = shuffledIndices.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [shuffledIndices[i], shuffledIndices[j]] = [shuffledIndices[j], shuffledIndices[i]];
        }
        if (startIdx >= 0 && startIdx < currentPlaylist.length) {
            const pos = shuffledIndices.indexOf(startIdx);
            if (pos !== -1) {
                shuffledIndices.splice(pos, 1);
                shuffledIndices.unshift(startIdx);
            }
        }
        shufflePos = 0;
    }

    // ── UI ──
    function updatePlayButton() {
        const btn = el('audio-bar-play');
        if (window.vm.playerState) window.vm.playerState({ isPlaying });     // the taskbar thumbnail's button
        if (!btn) return;
        btn.innerHTML = isPlaying
            ? '<svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/></svg>'
            : '<svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><polygon points="5 3 19 12 5 21 5 3"/></svg>';
    }

    function artOf(item) {
        return item.artFile ? fileUrl(item.artFile) : (item.coverUrl || null);
    }

    function updateTrackInfo(item) {
        const shown = window.musicTitleOf ? window.musicTitleOf(item) : item.title;
        el('audio-bar-title').innerText = shown || '--';
        el('audio-bar-artist').innerText = [item.artist || 'Unknown Artist', item.album].filter(Boolean).join(' — ');
        const art = artOf(item);
        el('audio-bar-cover').innerHTML = art ? `<img src="${escapeHtml(art)}" alt="" style="width:100%;height:100%;object-fit:cover">` : '';
        document.title = `${shown} — ${item.artist || ''} · Vault Music`;
        if ('mediaSession' in navigator) {
            try {
                navigator.mediaSession.metadata = new MediaMetadata({
                    title: shown || 'Track',
                    artist: item.artist || 'Vault Music',
                    album: item.album || '',
                    artwork: art ? [{ src: art, sizes: '600x600', type: 'image/jpeg' }] : [],
                });
            } catch (_) {}
        }
        window.dispatchEvent(new CustomEvent('vault-music-track', { detail: { item } }));
    }

    function updateProgress() {
        if (isDraggingSeek) return;
        const a = getAudio();
        const duration = a.duration || 0;
        const current = a.currentTime || 0;
        el('audio-bar-progress-fill').style.width = (duration > 0 ? (current / duration) * 100 : 0) + '%';
        el('audio-bar-current-time').innerText = formatDuration(current);
        el('audio-bar-duration').innerText = formatDuration(duration);
    }

    function updateShuffleUI() {
        const btn = el('audio-bar-shuffle');
        btn.style.color = isShuffle ? 'var(--vault-accent)' : 'var(--vault-slate)';
        btn.style.background = isShuffle ? 'rgba(176, 124, 255, 0.15)' : 'transparent';
        btn.title = isShuffle ? 'Shuffle: On' : 'Shuffle: Off';
    }

    function updateRepeatUI() {
        const btn = el('audio-bar-repeat');
        const badge = el('audio-bar-repeat-one-badge');
        const on = repeatMode !== 'off';
        btn.style.color = on ? 'var(--vault-accent)' : 'var(--vault-slate)';
        btn.style.background = on ? 'rgba(176, 124, 255, 0.15)' : 'transparent';
        btn.title = { off: 'Repeat: Off', all: 'Repeat: All', one: 'Repeat: Current Track' }[repeatMode];
        badge.style.display = repeatMode === 'one' ? 'inline' : 'none';
    }

    function updateVolumeIcon(vol) {
        const icon = el('audio-bar-volume-icon');
        if (vol === 0 || isMuted) {
            icon.innerHTML = '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/>';
        } else if (vol < 0.5) {
            icon.innerHTML = '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/>';
        } else {
            icon.innerHTML = '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/>';
        }
    }

    // ── Playback ──
    function sourceOf(item) {
        return item.local ? fileUrl(item.path) : item.src;
    }

    function playTrack(index, startTime = 0) {
        if (!currentPlaylist.length) return;
        commitPlay();                      // the song being left: its play now counts
        countedFor = null;
        currentIndex = (index + currentPlaylist.length) % currentPlaylist.length;
        const item = currentPlaylist[currentIndex];
        const a = getAudio();
        if (isShuffle && (shuffledIndices.length !== currentPlaylist.length || !shuffledIndices.includes(currentIndex))) {
            buildShuffleQueue(currentIndex);
        }
        const src = sourceOf(item);
        if (/^https?:/.test(src)) a.crossOrigin = 'anonymous'; else a.removeAttribute('crossorigin');
        a.src = src;
        a.load();
        if (startTime > 0) a.currentTime = startTime;
        updateTrackInfo(item);
        a.play().then(() => {
            isPlaying = true;
            updatePlayButton();
            saveCurrentState();
            logEvent('play_start', item);
        }).catch((e) => {
            console.error('[player] Playback error:', e);
            showToast(`Could not play "${item.title || item.name}"`, 'error');
            isPlaying = false;
            updatePlayButton();
        });
        el('audio-bottom-bar').style.display = 'flex';
    }

    function togglePlay() {
        const a = getAudio();
        if (!a.src) {
            if (currentPlaylist.length) playTrack(currentIndex >= 0 ? currentIndex : 0, pendingStart);
            pendingStart = 0;
            return;
        }
        if (a.paused) {
            a.play().then(() => { isPlaying = true; updatePlayButton(); saveCurrentState(); logEvent('resume'); }).catch(() => {});
        } else {
            a.pause();
            logEvent('pause');
            isPlaying = false;
            updatePlayButton();
            saveCurrentState();
        }
    }

    function nextTrack(fromEnd) {
        if (!currentPlaylist.length) return;
        if (fromEnd !== true) noteSkip();
        if (isShuffle) {
            shufflePos = (shufflePos + 1) % shuffledIndices.length;
            playTrack(shuffledIndices[shufflePos]);
        } else {
            playTrack(currentIndex + 1);
        }
    }

    function prevTrack() {
        const a = getAudio();
        if (a && a.currentTime > 3) { a.currentTime = 0; updateProgress(); return; }
        if (!currentPlaylist.length) return;
        if (isShuffle) {
            shufflePos = (shufflePos - 1 + shuffledIndices.length) % shuffledIndices.length;
            playTrack(shuffledIndices[shufflePos]);
        } else {
            playTrack(currentIndex - 1);
        }
    }

    function toggleShuffle() {
        isShuffle = !isShuffle;
        if (isShuffle) buildShuffleQueue(currentIndex);
        updateShuffleUI();
        saveCurrentState();
        showToast(`Shuffle: ${isShuffle ? 'On' : 'Off'}`);
    }

    function toggleRepeat() {
        repeatMode = repeatMode === 'off' ? 'all' : repeatMode === 'all' ? 'one' : 'off';
        updateRepeatUI();
        saveCurrentState();
        showToast({ off: 'Repeat: Off', all: 'Repeat: All Tracks', one: 'Repeat: Single Track' }[repeatMode]);
    }

    function toggleMute() {
        const a = getAudio();
        const volInput = el('audio-bar-volume');
        isMuted = !isMuted;
        if (isMuted) {
            prevVolume = a.volume || 0.8;
            a.volume = 0;
            volInput.value = 0;
        } else {
            a.volume = prevVolume > 0 ? prevVolume : 0.8;
            volInput.value = a.volume;
        }
        updateVolumeIcon(a.volume);
    }

    function seekToEvent(e) {
        const track = el('audio-bar-progress-track');
        const a = getAudio();
        if (!a.duration) return;
        const rect = track.getBoundingClientRect();
        a.currentTime = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)) * a.duration;
        updateProgress();
    }

    let pendingStart = 0;

    function setupListeners() {
        const a = getAudio();
        a.addEventListener('timeupdate', updateProgress);
        a.addEventListener('ended', () => {
            commitPlay();
            logEvent(repeatMode === 'one' ? 'repeat' : 'end');
            if (repeatMode === 'one') { a.currentTime = 0; a.play().catch(() => {}); return; }
            if (repeatMode === 'all') { nextTrack(true); return; }
            const more = isShuffle ? shufflePos + 1 < shuffledIndices.length : currentIndex + 1 < currentPlaylist.length;
            if (more) nextTrack(true);
            else { isPlaying = false; updatePlayButton(); }
        });
        a.addEventListener('play', () => { isPlaying = true; updatePlayButton(); });
        a.addEventListener('pause', () => { isPlaying = false; updatePlayButton(); });

        el('audio-bar-prev').addEventListener('click', prevTrack);
        el('audio-bar-play').addEventListener('click', togglePlay);
        el('audio-bar-next').addEventListener('click', () => nextTrack());
        el('audio-bar-shuffle').addEventListener('click', toggleShuffle);
        el('audio-bar-repeat').addEventListener('click', toggleRepeat);
        el('audio-bar-mute-btn').addEventListener('click', toggleMute);

        const volInput = el('audio-bar-volume');
        volInput.addEventListener('input', (e) => {
            const val = parseFloat(e.target.value);
            isMuted = val === 0;
            a.volume = val;
            updateVolumeIcon(val);
            saveCurrentState();
        });
        a.volume = parseFloat(volInput.value || 0.8);

        el('audio-bar-progress-track').addEventListener('mousedown', (e) => {
            isDraggingSeek = false;
            seekToEvent(e);
            isDraggingSeek = true;
            const onMove = (m) => { isDraggingSeek = false; seekToEvent(m); isDraggingSeek = true; };
            const onUp = () => {
                isDraggingSeek = false;
                logEvent('seek');
                window.removeEventListener('mousemove', onMove);
                window.removeEventListener('mouseup', onUp);
            };
            window.addEventListener('mousemove', onMove);
            window.addEventListener('mouseup', onUp);
        });

        // Keys (operator, Mon 30 Nov 2026). Alt+A / Alt+S / Alt+D are also global shortcuts (main.js); in the window
        // they are handled here too, since a focused window may get them before the global hook.
        const setVolume = (v) => {
            v = Math.max(0, Math.min(1, Math.round(v * 100) / 100));
            isMuted = v === 0;
            a.volume = v;
            volInput.value = v;
            updateVolumeIcon(v);
            saveCurrentState();
        };
        window.addEventListener('keydown', (e) => {
            if (e.altKey && !e.ctrlKey && !e.shiftKey && ['KeyA', 'KeyS', 'KeyD'].includes(e.code)) {
                e.preventDefault();
                ({ KeyA: prevTrack, KeyS: togglePlay, KeyD: () => nextTrack() })[e.code]();
                return;
            }
            const active = document.activeElement;
            if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.tagName === 'SELECT' || active.isContentEditable)) return;
            if (el('dialog-root').childElementCount) return;
            const ctrl = e.ctrlKey || e.metaKey;
            if (e.code === 'Space') {
                // a clicked button keeps the focus, and Space would also press it when the key comes up (operator,
                // Tue 01 Dec 2026: Space must only play / pause): the button gives the focus up first
                e.preventDefault();
                if (active && active.tagName === 'BUTTON') active.blur();
                if (!e.repeat) togglePlay();
            }
            else if (e.code === 'ArrowRight' && e.altKey) { e.preventDefault(); a.currentTime = Math.min(a.duration || 0, a.currentTime + 5); }
            else if (e.code === 'ArrowLeft' && e.altKey) { e.preventDefault(); a.currentTime = Math.max(0, a.currentTime - 5); }
            else if (e.code === 'ArrowRight' && ctrl) { e.preventDefault(); nextTrack(); }
            else if (e.code === 'ArrowLeft' && ctrl) { e.preventDefault(); prevTrack(); }
            else if (e.code === 'ArrowUp' && ctrl) { e.preventDefault(); setVolume((isMuted ? 0 : a.volume) + 0.05); }
            else if (e.code === 'ArrowDown' && ctrl) { e.preventDefault(); setVolume(a.volume - 0.05); }
            else if (e.code === 'KeyM' && !ctrl && !e.altKey) { e.preventDefault(); toggleMute(); }
            else if (e.code === 'KeyS' && ctrl && e.shiftKey) { e.preventDefault(); toggleShuffle(); }
            else if (e.code === 'KeyR' && ctrl && e.shiftKey) { e.preventDefault(); toggleRepeat(); }
            else if (e.code === 'MediaTrackNext') nextTrack();
            else if (e.code === 'MediaTrackPrevious') prevTrack();
            else if (e.code === 'MediaPlayPause') togglePlay();
        });
        window.addEventListener('keyup', (e) => {
            if (e.code === 'Space' && e.target && e.target.tagName === 'BUTTON') e.preventDefault();
        }, true);
        if (window.vm.onPlayerCommand) {
            window.vm.onPlayerCommand((cmd) => {
                if (cmd === 'prev') prevTrack();
                else if (cmd === 'next') nextTrack();
                else if (cmd === 'toggle') togglePlay();
            });
        }

        if ('mediaSession' in navigator) {
            try {
                navigator.mediaSession.setActionHandler('play', () => { if (!isPlaying) togglePlay(); });
                navigator.mediaSession.setActionHandler('pause', () => { if (isPlaying) togglePlay(); });
                navigator.mediaSession.setActionHandler('previoustrack', prevTrack);
                navigator.mediaSession.setActionHandler('nexttrack', () => nextTrack());
                navigator.mediaSession.setActionHandler('seekto', (d) => { if (d.seekTime !== undefined && a.duration) a.currentTime = d.seekTime; });
            } catch (_) {}
        }

        applyState(loadSavedState());       // settings.json's copy is applied once it has loaded (applyPlayerSettings)
        updateVolumeIcon(a.volume);
        updatePlayButton();
    }

    // ── Global API ──
    /** Once settings.json is read (app.js): its shuffle / repeat / volume win over localStorage's. */
    window.applyPlayerSettings = () => applyState(savedState());

    let currentContext = null;           // what the song was played from (a playlist key), for the history
    window.playAudio = function (item, playlist, index, context) {
        currentContext = context || (window.App && window.App.currentKey ? window.App.currentKey() : null);
        currentPlaylist = playlist || [item];
        currentIndex = -1;
        playTrack(index || 0);
    };

    /** After the library loads: the last song, cued (not playing) where it was left. */
    window.restoreAudio = function (items) {
        const saved = savedState();
        if (!saved || !saved.trackPath) return;
        const idx = items.findIndex(t => t.path === saved.trackPath);
        if (idx < 0) return;
        currentPlaylist = items;
        currentIndex = idx;
        pendingStart = saved.currentTime || 0;
        updateTrackInfo(items[idx]);
        el('audio-bottom-bar').style.display = 'flex';
    };

    window.getAudioPlaylist = () => ({ items: currentPlaylist, currentIndex, isPlaying, isShuffle, repeatMode });
    window.getAudioAnalyser = getAnalyser;
    window.getCurrentAudioItem = () => currentPlaylist[currentIndex] || null;
    window.toggleAudioPlay = togglePlay;

    setupListeners();
})();
