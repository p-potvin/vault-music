/* ==========================================================================
   The player — vault-explorer's js/audio-bar.js, on vault-music's library; at the top of the window since
   Tue 01 Dec 2026 (it is also the title bar: the window has no frame).

   Play / pause, next / previous, seek, volume / mute, shuffle, repeat (off / all / one), MediaSession, Space and
   Alt+arrows, saved state, the spectrum visualizer (behind the player), the queue (Up Next: Play Next / Play Later),
   per-song options from the song's sidecar (`playback`: start / stop at, skip when shuffling, volume adjust), and
   plays / skips in each song's sidecar (a play once the song has played half its length or 4 minutes, counted when
   the song is left; leaving it within 20 seconds is a skip).
   A song on this PC plays from disk; one that is not (the app pointed at another server) streams from vault-music.
   ========================================================================== */
(function () {
    const STATE_KEY = 'vault-music-playback-state';
    const normPath = (p) => String(p || '').replace(/\//g, '\\').toLowerCase();

    let audioEl = null;
    let currentPlaylist = [];
    let currentIndex = -1;
    let isPlaying = false;
    let isShuffle = false;
    let repeatMode = 'off';
    let shuffledIndices = [];
    let shuffleFor = null;           // the list the shuffle order was built for (rebuilt only when the list changes)
    let shufflePos = -1;
    let isMuted = false;
    let prevVolume = 0.8;
    let isDraggingSeek = false;
    let countedFor = null;
    let audioCtx = null;
    let analyser = null;
    let gainNode = null;
    // The songs played this session, oldest first, and where the one playing is in it (operator, Tue 08 Dec 2026:
    // Previous goes back along it without adding anything, Next comes forward along it again; the order holds)
    let played = [];
    let histPos = -1;
    let upNext = [];                 // the queue: songs played before the rest of the list (Play Next / Play Later)
    let currentQueued = false;       // the song playing was queued by hand: not the list's choice, whatever the list is
    let currentContext = null;       // what the song was played from (a list key), for the history and the title link

    function getAudio() {
        if (!audioEl) {
            audioEl = document.createElement('audio');
            audioEl.style.display = 'none';
            audioEl.preload = 'metadata';
            document.body.appendChild(audioEl);
            audioEl.addEventListener('timeupdate', checkPlayCounted);
            audioEl.addEventListener('timeupdate', checkStopAt);
            // a song with no length yet: the player's (operator, Tue 01 Dec 2026: empty Time cells)
            audioEl.addEventListener('loadedmetadata', () => {
                const item = currentPlaylist[currentIndex];
                if (!item || item.duration || !isFinite(audioEl.duration) || !audioEl.duration) return;
                for (const it of [item, window.LIB && LIB.byPath.get(normPath(item.path))]) {
                    if (it) it.duration = audioEl.duration;
                }
                const row = document.querySelector(`.audio-track-row[data-path="${CSS.escape(normPath(item.path))}"] [data-col="duration"] .mt-text`);
                if (row) row.textContent = formatDuration(audioEl.duration);
            });
            audioEl.addEventListener('play', () => {
                if (audioEl.currentTime <= startOf(currentPlaylist[currentIndex])) countedFor = null;   // Repeat One: a new pass
                if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume();
            });
        }
        return audioEl;
    }

    /**
     * The web app on a phone or tablet plays from the element alone: iOS suspends an AudioContext when the screen
     * locks or the app goes to the background, and a song routed through one goes silent with it. No visualizer and
     * no per-song volume adjust there.
     */
    const NO_GRAPH = Boolean(window.vm && window.vm.isWeb && window.matchMedia && matchMedia('(pointer: coarse)').matches);

    /** The audio graph (element -> gain -> analyser -> speakers): the visualizer and the per-song volume adjust. */
    function ensureGraph() {
        if (audioCtx || !window.AudioContext || NO_GRAPH) return;
        try {
            const a = getAudio();
            audioCtx = new AudioContext();
            const src = audioCtx.createMediaElementSource(a);
            gainNode = audioCtx.createGain();
            analyser = audioCtx.createAnalyser();
            analyser.fftSize = 512;
            analyser.smoothingTimeConstant = 0.78;
            src.connect(gainNode);
            gainNode.connect(analyser);
            analyser.connect(audioCtx.destination);
            if (!a.paused) audioCtx.resume();
        } catch (e) {
            console.warn('[player] audio graph unavailable:', e.message);
            analyser = null;
            gainNode = null;
        }
    }
    function getAnalyser() { ensureGraph(); return analyser; }

    // ── Per-song options (Song Info > Options; the sidecar's `playback`) ──
    const optionsOf = (item) => (item && item.playback && typeof item.playback === 'object') ? item.playback : {};
    const startOf = (item) => Math.max(0, Number(optionsOf(item).startAt) || 0);
    function applyVolumeAdjust(item) {
        const adj = Math.max(-1, Math.min(1, Number(optionsOf(item).volumeAdjust) || 0));
        if (adj) ensureGraph();
        if (gainNode) gainNode.gain.value = 1 + adj;            // -100 % .. +100 %
    }
    function checkStopAt() {
        const a = audioEl;
        const stop = Number(optionsOf(currentPlaylist[currentIndex]).stopAt) || 0;
        if (a && stop > 0 && !a.paused && a.currentTime >= stop) {
            a.pause();
            handleEnded();
        }
    }
    window.refreshSongOptions = (item) => {                     // Song Info saved new options for this song
        if (item && currentPlaylist[currentIndex] && normPath(currentPlaylist[currentIndex].path) === normPath(item.path)) applyVolumeAdjust(item);
    };

    // ── Plays and skips ──
    // A song that played half its length (or 4 min) is a play at once in the listening history, but the play count
    // shown (the sidecar's `listening.plays`) only goes up once the song is left: the next one starts, it ends, or
    // the window closes (operator, Tue 01 Dec 2026).
    let pendingPlay = null;
    function checkPlayCounted() {
        const a = audioEl;
        const item = currentPlaylist[currentIndex];
        if (!a || !item || countedFor === item.path || !a.duration || currentContext === 'audition') return;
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
    const contextNow = () => (currentQueued ? 'queue' : currentContext);
    /** One listening-history event (main.js sends it to the server, queued while it is down); every song counts. */
    function logEvent(kind, item = currentPlaylist[currentIndex], extra = {}) {
        // a song not in the library may still be marked Not for me (a For You / Discover row: sent by artist|title)
        if (!item || (item.missing && !extra.target) || !window.vm.addHistory) return;
        // listened to for the Tag Trial, from the middle on: says nothing about taste
        if (currentContext === 'audition' && ['play_start', 'play', 'skip', 'pause', 'resume', 'seek', 'end', 'repeat'].includes(kind)) return;
        Promise.resolve(window.vm.addHistory({ kind, item, listened: audioEl ? audioEl.currentTime : null,
            context: extra.context !== undefined ? extra.context : contextNow(), shuffle: isShuffle, repeat: repeatMode,
            ...(extra.target ? { target: extra.target } : {}) })).catch(() => {});
    }
    window.logListeningEvent = logEvent;      // favourites, playlist changes, the queue (tracks.js, queue.js)

    function recordListening(item, kind) {
        logEvent(kind, item);
        bumpSidecar(item, kind);
    }
    function bumpSidecar(item, kind) {
        if (!item.sidecar) return;         // a song streamed to another PC: its sidecar is out of reach
        const call = kind === 'skip' ? window.vm.recordSkip : window.vm.recordPlay;
        Promise.resolve(call(item.path)).then((listening) => {
            if (listening) window.dispatchEvent(new CustomEvent('vault-music-listening', { detail: { path: item.path, listening } }));
        }).catch(() => {});
    }
    function noteSkip() {
        const a = audioEl;
        const item = currentPlaylist[currentIndex];
        if (currentContext === 'audition') return;
        if (a && item && countedFor !== item.path && a.currentTime > startOf(item) && a.currentTime < startOf(item) + 20) {
            recordListening(item, 'skip');
            if (window.NotForMe) NotForMe.maybePrompt(item, contextNow());     // generated content only, rarely
        }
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
            track: item && item.mine === false ? { ...item } : undefined,       // not in the library list a restart loads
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

    /** One song (artist + title), whatever copy of it: the library holds the same song in several folders. */
    function songKey(it) {
        if (!it) return '';
        const t = normKey(window.musicTitleOf ? musicTitleOf(it) : it.title);
        return t ? `${normKey(it.artist)}|${t}` : '';
    }

    /**
     * A random order of the whole list, with one copy of each song (operator, Thu 03 Dec 2026: repeats in a 3,000-song
     * shuffle; ~13 % of the library is a second copy of a song kept in another folder). The song starting the shuffle
     * goes first. Built once per list: playing on never rebuilds it, so no song comes back before the others.
     */
    function buildShuffleQueue(startIdx) {
        const keep = new Map();
        currentPlaylist.forEach((it, i) => {
            const k = songKey(it) || `#${i}`;
            if (!keep.has(k) || i === startIdx) keep.set(k, i);
        });
        shuffledIndices = [...keep.values()];
        for (let i = shuffledIndices.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [shuffledIndices[i], shuffledIndices[j]] = [shuffledIndices[j], shuffledIndices[i]];
        }
        if (startIdx >= 0 && startIdx < currentPlaylist.length) {
            const pos = shuffledIndices.indexOf(startIdx);
            if (pos !== -1) shuffledIndices.splice(pos, 1);
            shuffledIndices.unshift(startIdx);
        }
        shufflePos = 0;
        shuffleFor = currentPlaylist;
    }

    // ── UI ──
    function updatePlayButton() {
        if (window.vm.playerState) window.vm.playerState({ isPlaying });     // the taskbar thumbnail's button
        setIcon(el('audio-bar-play'), isPlaying ? 'pause' : 'play');
    }

    function artOf(item) {
        return item.artFile ? fileUrl(item.artFile) : (item.coverUrl || null);
    }

    function updateFavoriteButton() {
        const item = currentPlaylist[currentIndex];
        const btn = el('audio-bar-fav');
        if (!btn) return;
        const on = Boolean(item && window.isFavorite && window.isFavorite(item));
        btn.classList.toggle('is-on', on);
        btn.title = on ? 'Remove from Favorites' : 'Add to Favorites';
        btn.disabled = !item;
        if (window.vm.playerState) window.vm.playerState({ favorite: item ? on : null });   // the taskbar's star
    }
    window.addEventListener('vault-music-favorites', updateFavoriteButton);
    window.addEventListener('vault-music-retag', () => {            // Song Info rewrote the playing song's tags
        const item = currentPlaylist[currentIndex];
        if (item) updateTrackInfo(item);
    });

    function updateTrackInfo(item) {
        const shown = window.musicTitleOf ? window.musicTitleOf(item) : item.title;
        el('audio-bar-title').textContent = shown || '--';
        el('audio-bar-artist').textContent = artistText(item.artist) || 'Unknown Artist';
        el('audio-bar-dash').textContent = item.album ? '—' : '';
        el('audio-bar-album').textContent = item.album || '';
        const art = artOf(item);
        el('audio-bar-cover').innerHTML = art ? `<img src="${escapeHtml(art)}" alt="">` : icon('music', 20);
        document.title = `${shown} — ${artistText(item.artist)} · Vault Music`;
        if ('mediaSession' in navigator) {
            try {
                navigator.mediaSession.metadata = new MediaMetadata({
                    title: shown || 'Track',
                    artist: artistText(item.artist) || 'Vault Music',
                    album: item.album || '',
                    artwork: art ? [{ src: art, sizes: '600x600', type: 'image/jpeg' }] : [],
                });
            } catch (_) {}
        }
        updateFavoriteButton();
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
        btn.classList.toggle('is-on', isShuffle);
        btn.title = isShuffle ? 'Shuffle: On' : 'Shuffle: Off';
    }

    function updateRepeatUI() {
        const btn = el('audio-bar-repeat');
        btn.classList.toggle('is-on', repeatMode !== 'off');
        btn.title = { off: 'Repeat: Off', all: 'Repeat: All', one: 'Repeat: Current Track' }[repeatMode];
        el('audio-bar-repeat-one-badge').style.display = repeatMode === 'one' ? 'inline' : 'none';
    }

    function updateVolumeIcon(vol) {
        setIcon(el('audio-bar-mute-btn'), (vol === 0 || isMuted) ? 'volume-mute' : (vol < 0.5 ? 'volume-low' : 'volume'));
        el('audio-bar-mute-btn').classList.toggle('is-on', vol === 0 || isMuted);
    }

    // ── Playback ──
    function sourceOf(item) {
        return item.local ? fileUrl(item.path) : item.src;
    }

    function playTrack(index, startTime = 0, { history = false, queued = false } = {}) {
        if (!currentPlaylist.length) return;
        commitPlay();                      // the song being left: its play now counts
        countedFor = null;
        currentQueued = queued;
        currentIndex = (index + currentPlaylist.length) % currentPlaylist.length;
        const item = currentPlaylist[currentIndex];
        const a = getAudio();
        if (item && !history && played[histPos] !== item) {
            played.splice(histPos + 1);    // a new song: what was ahead in the history is left behind
            played.push(item);
            if (played.length > 200) played.splice(0, played.length - 200);
            histPos = played.length - 1;
        }
        if (isShuffle) {
            const pos = shuffleFor === currentPlaylist ? shuffledIndices.indexOf(currentIndex) : -1;
            if (pos === -1) buildShuffleQueue(currentIndex);
            else shufflePos = pos;
        }
        const src = sourceOf(item);
        if (/^https?:/.test(src)) a.crossOrigin = 'anonymous'; else a.removeAttribute('crossorigin');
        a.src = src;
        a.load();
        const at = startTime > 0 ? startTime : startOf(item);
        if (at > 0) a.currentTime = at;
        applyVolumeAdjust(item);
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
        queueChanged();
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

    /** A queued song goes right after the one playing, so Previous still comes back to the list. */
    function insertAfterCurrent(item) {
        currentPlaylist = [...currentPlaylist];
        currentPlaylist.splice(currentIndex + 1, 0, item);
        if (isShuffle && shuffledIndices.length) {
            shuffledIndices = shuffledIndices.map(i => (i > currentIndex ? i + 1 : i));
            shuffledIndices.splice(shufflePos + 1, 0, currentIndex + 1);
            shuffleFor = currentPlaylist;
        }
    }

    /** The next position in the list (shuffle-aware), skipping songs marked "skip when shuffling". */
    function advance(step) {
        if (!isShuffle) return currentIndex + step;
        if (shuffleFor !== currentPlaylist || !shuffledIndices.length) buildShuffleQueue(currentIndex);
        let pos = shufflePos;
        for (let n = 0; n < shuffledIndices.length; n++) {
            pos = (pos + step + shuffledIndices.length) % shuffledIndices.length;
            if (!optionsOf(currentPlaylist[shuffledIndices[pos]]).skipShuffle) break;
        }
        shufflePos = pos;
        return shuffledIndices[pos];
    }

    /** Plays the song at that place of the history (Previous / Next along it, or a click in the queue panel). */
    function playHistory(pos) {
        const item = played[pos];
        if (!item) return;
        histPos = pos;
        let i = currentPlaylist.indexOf(item);
        if (i < 0) { insertAfterCurrent(item); i = currentIndex + 1; }   // from another list: played from here
        playTrack(i, 0, { history: true });
    }
    const aheadInHistory = () => histPos >= 0 && histPos < played.length - 1;

    function nextTrack(fromEnd) {
        if (!currentPlaylist.length && !upNext.length) return;
        if (fromEnd !== true) noteSkip();
        if (aheadInHistory()) { playHistory(histPos + 1); return; }
        if (upNext.length) {
            if (!currentPlaylist.length) { currentPlaylist = [upNext.shift()]; currentIndex = -1; playTrack(0, 0, { queued: true }); return; }
            insertAfterCurrent(upNext.shift());
            if (isShuffle && shuffledIndices.length) { shufflePos += 1; playTrack(shuffledIndices[shufflePos], 0, { queued: true }); }
            else playTrack(currentIndex + 1, 0, { queued: true });
            return;
        }
        playTrack(advance(1));
    }

    function prevTrack() {
        const a = getAudio();
        if (a && a.currentTime > startOf(currentPlaylist[currentIndex]) + 3) { a.currentTime = startOf(currentPlaylist[currentIndex]); updateProgress(); return; }
        if (!currentPlaylist.length) return;
        if (histPos > 0) { playHistory(histPos - 1); return; }
        // before the first song of the session: the one before it in the list, put at the start of the history
        const i = advance(-1);
        if (currentPlaylist[i]) { played.unshift(currentPlaylist[i]); histPos = 0; }
        playTrack(i, 0, { history: true });
    }

    function handleEnded() {
        const a = getAudio();
        commitPlay();
        logEvent(repeatMode === 'one' ? 'repeat' : 'end');
        if (repeatMode === 'one') { a.currentTime = startOf(currentPlaylist[currentIndex]); a.play().catch(() => {}); return; }
        if (repeatMode === 'all' || upNext.length || aheadInHistory()) { nextTrack(true); return; }
        const more = isShuffle ? shufflePos + 1 < shuffledIndices.length : currentIndex + 1 < currentPlaylist.length;
        if (more) nextTrack(true);
        else { isPlaying = false; updatePlayButton(); }
    }

    function toggleShuffle() {
        isShuffle = !isShuffle;
        if (isShuffle) buildShuffleQueue(currentIndex);
        updateShuffleUI();
        saveCurrentState();
        queueChanged();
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

    // ── The queue (Up Next; js/queue.js shows it) ──
    function queueChanged() { window.dispatchEvent(new CustomEvent('vault-music-queue')); }
    /** Takes songs out of the list playing (never the one playing), its shuffle order kept. */
    function dropFromList(isGone) {
        const cur = currentPlaylist[currentIndex];
        if (!currentPlaylist.some(i => i !== cur && isGone(i))) return false;
        const moved = new Map();
        const next = [];
        currentPlaylist.forEach((it, k) => { if (it === cur || !isGone(it)) { moved.set(k, next.length); next.push(it); } });
        const shuffled = shuffleFor === currentPlaylist;
        currentPlaylist = next;
        currentIndex = cur ? next.indexOf(cur) : -1;
        if (shuffled) {
            shuffledIndices = shuffledIndices.map(k => moved.get(k)).filter(k => k !== undefined);
            shufflePos = Math.max(0, shuffledIndices.indexOf(currentIndex));
            shuffleFor = currentPlaylist;
        }
        return true;
    }
    /** Changes the order the list plays in: `change` gets its songs in that order ({ item, i: its place now }) and moves
     *  or removes some, never the one playing. Works on a copy; without shuffle, that order is the list. */
    function reorder(change) {
        const shuffled = isShuffle && shuffleFor === currentPlaylist && shuffledIndices.length;
        const cur = currentIndex;
        const all = (shuffled ? shuffledIndices : currentPlaylist.map((_, i) => i)).map(i => ({ item: currentPlaylist[i], i }));
        const before = new Set(all.map(e => e.i));
        change(all);
        if (!shuffled) {
            currentPlaylist = all.map(e => e.item);
            currentIndex = all.findIndex(e => e.i === cur);
        } else {
            // the list keeps its own order (shuffle turned off goes back to it), new songs at its end
            const left = new Set(all.map(e => e.i));
            const next = [];
            const at = new Map();
            currentPlaylist.forEach((item, i) => { if (!before.has(i) || left.has(i)) { at.set(i, next.length); next.push(item); } });
            shuffledIndices = all.map(e => { if (e.i >= 0) return at.get(e.i); next.push(e.item); return next.length - 1; });
            currentPlaylist = next;
            currentIndex = at.has(cur) ? at.get(cur) : -1;
            shufflePos = shuffledIndices.indexOf(currentIndex);
            shuffleFor = currentPlaylist;
        }
        queueChanged();
    }
    const Player = {
        /** The song playing goes on and `items` follow it: a new list, from another context (js/ask.js, the radio). */
        continueWith(items, context) {
            const cur = currentPlaylist[currentIndex];
            if (!cur) return false;
            currentPlaylist = [cur, ...items];
            currentIndex = 0;
            currentContext = context;
            currentQueued = false;
            played.splice(histPos + 1);
            if (isShuffle) buildShuffleQueue(0);
            queueChanged();
            return true;
        },
        /** More songs at the end of the list playing (the radio goes on), its shuffle order kept. */
        append(items) {
            const from = currentPlaylist.length;
            const shuffled = shuffleFor === currentPlaylist;
            currentPlaylist = [...currentPlaylist, ...items];
            if (shuffled) {
                shuffledIndices.push(...items.map((_, i) => from + i));
                shuffleFor = currentPlaylist;
            }
            queueChanged();
        },
        /** Songs just turned down (js/notforme.js) leave a list we made; queued by hand, they stay queued. */
        dropFromList(isGone) { if (dropFromList(isGone)) queueChanged(); },
        /** Songs to play right after this one, in this order. Nothing playing: the first starts now. */
        playNext(items) {
            const list = [].concat(items).filter(i => i && !i.missing);
            if (!list.length) return;
            if (currentIndex < 0 || !currentPlaylist.length) { window.playAudio(list[0], list, 0); return; }
            upNext.unshift(...list);
            list.forEach(i => logEvent('queue_add', i));
            queueChanged();
        },
        /** Songs to play after the others already queued. */
        playLater(items) {
            const list = [].concat(items).filter(i => i && !i.missing);
            if (!list.length) return;
            if (currentIndex < 0 || !currentPlaylist.length) { window.playAudio(list[0], list, 0); return; }
            upNext.push(...list);
            list.forEach(i => logEvent('queue_add', i));
            queueChanged();
        },
        queue: () => [...upNext],
        removeFromQueue(i) { upNext.splice(i, 1); queueChanged(); },
        clearQueue() { upNext = []; queueChanged(); },
        /** Takes a song out of what follows from the list: for this listening session, the playlist itself stays. */
        removeUpcoming(i) { reorder((all) => all.splice(all.findIndex(e => e.i === i), 1)); },
        /** Takes a song gone back over out of what comes next again. */
        removeAhead(at) { if (at > histPos) { played.splice(at, 1); queueChanged(); } },
        /**
         * Moves a song of what is next before (or `after`) another one: `from` and `to` are { part: 'queue' | 'list', i }
         * (`i`: its place in the queue, or in the list as upcomingAt gives it). The list's new order holds when it
         * loops; it is the player's own copy, so the saved playlist never changes.
         */
        moveNext(from, to, after = false) {
            if (from.part === to.part && from.i === to.i) return;
            if (from.part === 'queue' && to.part === 'queue') {
                const target = upNext[to.i];
                const [it] = upNext.splice(from.i, 1);
                let at = to.i - (from.i < to.i ? 1 : 0);
                if (upNext[at] !== target) at = upNext.indexOf(target);
                upNext.splice(at + (after ? 1 : 0), 0, it);
                queueChanged();
                return;
            }
            let it = null;
            if (from.part === 'queue') [it] = upNext.splice(from.i, 1);
            reorder((all) => {
                let entry = { item: it, i: -1 };
                if (from.part === 'list') [entry] = all.splice(all.findIndex(e => e.i === from.i), 1);
                if (to.part === 'queue') upNext.splice(to.i + (after ? 1 : 0), 0, entry.item);
                else all.splice(all.findIndex(e => e.i === to.i) + (after ? 1 : 0), 0, entry);
            });
        },
        /** Songs deleted from the library (operator, Wed 09 Dec 2026) leave the queue, the list playing (its shuffle
         *  order kept) and the history; the song playing now plays on. */
        forget(ids) {
            const gone = new Set([].concat(ids));
            const isGone = (i) => Boolean(i && gone.has(i.id));
            const cur = currentPlaylist[currentIndex];
            upNext = upNext.filter(i => !isGone(i));
            if (played.some(isGone)) {
                const at = played[histPos];
                played = played.filter(i => i === at || !isGone(i));
                histPos = at ? played.indexOf(at) : Math.min(histPos, played.length - 1);
            }
            dropFromList(isGone);
            queueChanged();
        },
        /** A click on a queued song (operator, Tue 08 Dec 2026): it plays, and the queue moves forward to it — the
         *  songs queued before it and the history ahead are passed over. */
        playQueuedNow(i) {
            const it = upNext[i];
            if (!it) return;
            upNext.splice(0, i);
            histPos = played.length - 1;
            nextTrack();
        },
        /** The songs that follow from the list (shuffle order when shuffling), after the history ahead and the queue. */
        upcoming(n = 30) { return Player.upcomingAt(n).map(u => u.item); },
        /** The same, with each song's place in the list (a song queued from the list is in it twice). */
        upcomingAt(n = 30) {
            if (!currentPlaylist.length) return [];
            const ahead = played.slice(histPos + 1);
            const last = ahead[ahead.length - 1];
            let at = currentIndex;
            if (last) {
                // the copy after the one playing first (a queued song is also in the list further on)
                const after = currentPlaylist.indexOf(last, Math.max(0, currentIndex));
                const any = after >= 0 ? after : currentPlaylist.indexOf(last);
                if (any >= 0) at = any;
            }
            let idx;
            if (isShuffle && shuffledIndices.length) {
                const p = shuffledIndices.indexOf(at);
                idx = shuffledIndices.slice((p >= 0 ? p : shufflePos) + 1);
            } else idx = currentPlaylist.map((_, i) => i).slice(at + 1);
            return idx.slice(0, n).map(i => ({ item: currentPlaylist[i], i })).filter(u => u.item);
        },
        /** The songs played before this one, oldest first (at most n), with their place in the history. */
        previous(n = 50) {
            const end = histPos >= 0 ? histPos : played.length;
            return played.slice(Math.max(0, end - n), end).map((item, k) => ({ item, at: Math.max(0, end - n) + k }));
        },
        /** The songs gone back over with Previous: Next plays them again, in this order. */
        ahead() { return histPos < 0 ? [] : played.slice(histPos + 1).map((item, k) => ({ item, at: histPos + 1 + k })); },
        /** A click on a song of the history (before or after this one): the history moves to it. */
        playAt(at) {
            if (at === histPos || !played[at]) return;
            if (at > histPos) noteSkip();
            playHistory(at);
        },
        /** A click on a song of the list's "then" part: it plays, the queue and the history ahead are passed over. */
        playUpcoming(item, at = -1) {
            const i = currentPlaylist[at] === item ? at : currentPlaylist.indexOf(item);
            if (i < 0) return;
            if (isShuffle) { const p = shuffledIndices.indexOf(i); if (p >= 0) shufflePos = p; }
            noteSkip();
            upNext = [];
            histPos = played.length - 1;
            playTrack(i);
        },
        contextKey: () => currentContext,
    };
    /** The song playing (or cued), for the search's like:@playing. */
    Player.current = () => (currentIndex >= 0 && currentPlaylist[currentIndex]) || null;
    window.Player = Player;

    let pendingStart = 0;

    // ── The visualizer, behind the player (operator, Tue 01 Dec 2026) ──
    let visualizerOn = false;
    let visualizerAnim = null;
    /** Where the visualizer draws (operator, Tue 08 Dec 2026): behind the player (top), or along the bottom of the
     *  window, full width, fading upwards, every click going through to what is under it. The canvas moves into
     *  <body> at the bottom, out of the player's window-drag region. */
    function placeVisualizer() {
        const canvas = el('audio-visualizer-canvas');
        // the bottom by default (operator, Tue 08 Dec 2026: "looks great at the bottom, make it the default")
        const bottom = !(window.SETTINGS && SETTINGS.visualizerBottom === false);
        document.body.classList.toggle('visualizer-bottom', bottom);
        const home = document.querySelector('.topbar');
        if (bottom && canvas.parentNode !== document.body) document.body.appendChild(canvas);
        else if (!bottom && home && canvas.parentNode !== home) home.prepend(canvas);
    }
    window.placeVisualizer = placeVisualizer;
    function setVisualizer(on) {
        visualizerOn = Boolean(on);
        placeVisualizer();
        document.body.classList.toggle('visualizer-on', visualizerOn);
        el('audio-bar-visualizer').classList.toggle('is-on', visualizerOn);
        if (window.SETTINGS) { SETTINGS.visualizer = visualizerOn; if (window.saveSettings) saveSettings(); }
        if (visualizerOn) drawVisualizer(); else if (visualizerAnim) { cancelAnimationFrame(visualizerAnim); visualizerAnim = null; }
    }
    function drawVisualizer() {
        const canvas = el('audio-visualizer-canvas');
        const ctx = canvas.getContext('2d');
        const an = getAnalyser();
        const bins = an ? new Uint8Array(an.frequencyBinCount) : null;
        const accent = (getComputedStyle(document.documentElement).getPropertyValue('--vault-accent') || '#B07CFF').trim();
        let peaks = null;
        let wave = null;
        const draw = () => {
            if (!visualizerOn) return;
            const dpr = window.devicePixelRatio || 1;
            const w = Math.max(1, Math.floor(canvas.clientWidth * dpr));
            const h = Math.max(1, Math.floor(canvas.clientHeight * dpr));
            if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
            // the playing row's wave, wide, rising from the bottom edge (js/wave.js; operator, Tue 08 Dec 2026), unless
            // the settings menu says bars
            if (!(window.SETTINGS && SETTINGS.visualizerStyle === 'bars')) {
                const points = Math.max(13, Math.min(41, Math.round(canvas.clientWidth / 60)));
                if (!wave || wave.points !== points) { wave = Wave.createWave({ points, mirror: false, line: false, cycles: Math.max(1, Math.min(4, canvas.clientWidth / 520)) }); wave.points = points; }
                wave.draw(ctx, w, h, an, isPlaying);
                visualizerAnim = requestAnimationFrame(draw);
                return;
            }
            ctx.clearRect(0, 0, w, h);
            const numBars = Math.max(24, Math.min(160, Math.floor(canvas.clientWidth / 9)));
            if (!peaks || peaks.length !== numBars) peaks = new Float32Array(numBars);
            if (an && isPlaying) an.getByteFrequencyData(bins);
            const gap = 2 * dpr;
            const barW = Math.max(1, (w - gap * (numBars - 1)) / numBars);
            const usable = bins ? Math.floor(bins.length * 0.72) : 0;
            for (let i = 0; i < numBars; i++) {
                let v = 0;
                if (bins && isPlaying) {
                    // a log-ish spread over the bins, and a tilt that lifts the treble (quieter than the bass in
                    // music): the bars move across the whole width, not just at the left
                    const lo = Math.floor(Math.pow(i / numBars, 1.35) * usable);
                    const hi = Math.max(lo + 1, Math.floor(Math.pow((i + 1) / numBars, 1.35) * usable));
                    for (let k = lo; k < hi; k++) v = Math.max(v, bins[k]);
                    v = Math.pow(Math.min(1, Math.max(0, (v * (1 + 0.85 * (i / numBars)) - 55) / 200)), 1.25);
                }
                peaks[i] = Math.max(v, peaks[i] - 0.012);
                const barH = Math.max(1.5 * dpr, v * h);
                const x = i * (barW + gap);
                const grad = ctx.createLinearGradient(0, h - barH, 0, h);
                grad.addColorStop(0, accent);
                grad.addColorStop(1, 'rgba(77, 238, 234, 0.45)');
                ctx.globalAlpha = 0.55;
                ctx.fillStyle = isPlaying ? grad : 'rgba(255,255,255,0.08)';
                ctx.fillRect(x, h - barH, barW, barH);
                if (isPlaying) {
                    ctx.globalAlpha = 0.7;
                    ctx.fillStyle = 'rgba(255,255,255,0.75)';
                    ctx.fillRect(x, h - Math.max(1.5 * dpr, peaks[i] * h) - 2 * dpr, barW, 1.5 * dpr);
                }
            }
            ctx.globalAlpha = 1;
            visualizerAnim = requestAnimationFrame(draw);
        };
        if (visualizerAnim) cancelAnimationFrame(visualizerAnim);
        visualizerAnim = requestAnimationFrame(draw);
    }

    /** Where the title link goes: the list the song was played from, with the song shown. */
    function revealCurrent() {
        const item = currentPlaylist[currentIndex];
        if (!item || !window.App) return;
        const key = currentContext;
        const lists = window.getPlaylists ? window.getPlaylists() : new Map();
        if (key && (lists.has(key) || /^(album|artist|artist-songs|rel):/.test(key))) App.open(key);
        else App.open('all');
        setTimeout(() => window.Tracks && Tracks.reveal(item), 50);
    }

    function setupListeners() {
        const a = getAudio();
        applyIcons();
        a.addEventListener('timeupdate', updateProgress);
        a.addEventListener('ended', handleEnded);
        // paused: the visualizer steps aside, the player as if it were off (operator, Tue 08 Dec 2026)
        document.body.classList.add('is-paused');
        a.addEventListener('play', () => { isPlaying = true; updatePlayButton(); document.body.classList.remove('is-paused'); });
        a.addEventListener('pause', () => { isPlaying = false; updatePlayButton(); document.body.classList.add('is-paused'); });

        el('audio-bar-prev').addEventListener('click', prevTrack);
        el('audio-bar-play').addEventListener('click', togglePlay);
        el('audio-bar-next').addEventListener('click', () => nextTrack());
        el('audio-bar-shuffle').addEventListener('click', toggleShuffle);
        el('audio-bar-repeat').addEventListener('click', toggleRepeat);
        el('audio-bar-mute-btn').addEventListener('click', toggleMute);
        el('audio-bar-visualizer').addEventListener('click', () => setVisualizer(!visualizerOn));
        el('audio-bar-fav').addEventListener('click', () => {
            const item = currentPlaylist[currentIndex];
            if (item && window.toggleFavoriteItem) window.toggleFavoriteItem(item);
        });
        el('audio-bar-lyrics').addEventListener('click', () => window.LyricsPanel && LyricsPanel.toggle());
        el('audio-bar-queue').addEventListener('click', () => window.QueuePanel && QueuePanel.toggle());

        // the song in the player: links, and the song's own menu on a right-click (operator, Tue 01 Dec 2026)
        el('audio-bar-title').addEventListener('click', (e) => { e.preventDefault(); revealCurrent(); });
        el('audio-bar-artist').addEventListener('click', (e) => {
            e.preventDefault();
            const item = currentPlaylist[currentIndex];
            if (item && item.artist) App.open(`artist:${item.artist}`);
        });
        el('audio-bar-album').addEventListener('click', (e) => {
            e.preventDefault();
            const item = currentPlaylist[currentIndex];
            if (item && item.album) App.open(`album:${albumKeyOf(item)}`);
        });
        el('audio-bar-lcd').addEventListener('contextmenu', (e) => {
            const item = currentPlaylist[currentIndex];
            if (item && window.Tracks) Tracks.showSongMenu(item, currentPlaylist, e);
        });

        // window buttons (the window has no frame)
        el('win-min').addEventListener('click', () => window.vm.windowMinimize());
        el('win-max').addEventListener('click', () => window.vm.windowToggleMaximize());
        el('win-close').addEventListener('click', () => window.vm.windowClose());
        if (window.vm.onTopbarHover) window.vm.onTopbarHover((on) => document.body.classList.toggle('topbar-hover', on));
        if (window.vm.onWindowMaximized) window.vm.onWindowMaximized((max) => {
            setIcon(el('win-max'), max ? 'restore' : 'maximize');
            el('win-max').title = max ? 'Restore' : 'Maximize';
        });

        const volInput = el('audio-bar-volume');
        volInput.addEventListener('input', (e) => {
            const val = parseFloat(e.target.value);
            isMuted = val === 0;
            a.volume = val;
            updateVolumeIcon(val);
            saveCurrentState();
        });
        a.volume = parseFloat(volInput.value || 0.8);

        // the time under the pointer on the seek bar
        const bar = el('audio-bar-progress-track');
        const tip = document.createElement('div');
        tip.className = 'seek-tip';
        tip.hidden = true;
        document.body.appendChild(tip);
        bar.addEventListener('mousemove', (e) => {
            tip.hidden = !(a.duration > 0);
            if (tip.hidden) return;
            const r = bar.getBoundingClientRect();
            const x = Math.max(r.left, Math.min(r.right, e.clientX));
            tip.textContent = formatDuration((x - r.left) / r.width * a.duration);
            tip.style.left = `${x}px`;
            tip.style.top = `${r.bottom + 8}px`;
        });
        bar.addEventListener('mouseleave', () => { tip.hidden = true; });

        el('audio-bar-progress-track').addEventListener('mousedown', (e) => {
            if (e.button !== 0) return;             // a right-click opens the song's menu and does not seek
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
                else if (cmd === 'favorite') {
                    const item = currentPlaylist[currentIndex];
                    if (item && window.toggleFavoriteItem) window.toggleFavoriteItem(item);
                }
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
        updateFavoriteButton();
        el('audio-bar-cover').innerHTML = icon('music', 20);
    }

    // ── Global API ──
    /** Once settings.json is read (app.js): its shuffle / repeat / volume win over localStorage's; the visualizer. */
    window.applyPlayerSettings = () => {
        applyState(savedState());
        if (window.SETTINGS && SETTINGS.visualizer) setVisualizer(true);
    };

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
        let idx = items.findIndex(t => t.path === saved.trackPath);
        if (idx < 0) {
            if (saved.track) LIB.adopt([{ ...saved.track }]);
            const other = LIB.here.get((saved.track || {}).id) || [...LIB.here.values()].find(t => t.path === saved.trackPath);
            if (!other) return;
            items = [other];
            idx = 0;
        }
        currentPlaylist = items;
        currentIndex = idx;
        currentContext = 'all';
        if (isShuffle) buildShuffleQueue(idx);     // the restored list shuffles too (it had no order until a song played)
        pendingStart = saved.currentTime || 0;
        updateTrackInfo(items[idx]);
    };

    window.getAudioPlaylist = () => ({ items: currentPlaylist, currentIndex, isPlaying, isShuffle, repeatMode });
    window.getAudioAnalyser = getAnalyser;
    window.getCurrentAudioItem = () => currentPlaylist[currentIndex] || null;
    window.getAudioElement = getAudio;
    window.artOfItem = artOf;          // the lyrics' full screen shows the cover
    window.toggleAudioPlay = togglePlay;

    document.addEventListener('DOMContentLoaded', setupListeners);
})();
