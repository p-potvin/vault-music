const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const config = require('../config');
const { execFile } = require('child_process');
const { extractAudioFileMetadata } = require('../musicbrainz/tag-reader');
const pipelineRecord = require('./pipeline-record');
const { nameKey, groupKey, displayName } = require('./names');
const { kindOf } = require('./song-kind');

/**
 * Each file's length, read from the file itself (ffprobe), so a song shows its time before vault-raggae has read its
 * tags (operator, Tue 01 Dec 2026: new downloads showed --:--). Kept in data/durations.json by path, size and mtime;
 * only new or changed files are probed, in the background after a scan, which then counts as a new scan (clients
 * reload when /health's lastScan changes).
 */
function probeDuration(file, ffprobe = config.FFPROBE_PATH) {
    return new Promise((resolve) => {
        execFile(ffprobe, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', file],
            { timeout: 30000, windowsHide: true }, (err, stdout) => {
                const d = parseFloat(String(stdout || '').trim());
                resolve(!err && d > 0 ? Math.round(d * 1000) / 1000 : null);
            });
    });
}

/**
 * Artists are grouped by nameKey (phase 6): before, "$uicideboy$", "$Uicideboy$" and "$UICIDEBOY$" were three artists
 * (16 artists, 631 songs split that way on the PC, Sun 06 Dec 2026). The name shown is the most common spelling;
 * `spellings` lists every one seen.
 */
function addArtists(map, names, albumId) {
    const seen = new Set();
    for (const name of names) {
        const key = groupKey(name);
        if (!name || !key || seen.has(key)) continue;
        seen.add(key);
        if (!map.has(key)) map.set(key, { name, trackCount: 0, albumCount: 0, albums: new Set(), spellings: [] });
        const ar = map.get(key);
        ar.trackCount++;
        ar.albums.add(albumId);
        ar.spellings.push(name);
    }
}

function finishArtists(map) {
    for (const ar of map.values()) {
        ar.name = displayName(ar.spellings) || ar.name;
        ar.spellings = [...new Set(ar.spellings)];
        ar.albumCount = ar.albums.size;
        ar.albums = Array.from(ar.albums);
    }
}

const { detectMoves } = require('./follow-renames');

const COVER_NAMES = ['cover.jpg', 'cover.png', 'folder.jpg', 'folder.png', 'front.jpg', 'cover.jpeg', 'front.png'];
const walkInto = (name) => name !== '.thumbs' && name !== 'node_modules' && !name.startsWith('.') && name.toLowerCase() !== 'applemusic_backup';
const isSong = (entry) => entry.isFile() && config.SUPPORTED_AUDIO_EXT.has(path.extname(entry.name).toLowerCase());

/** The library read again without holding the server (rescan), or at once for a stand-in that only has scanLibrary. */
function rescanOf(library) {
    if (!library) return Promise.resolve();
    return Promise.resolve(typeof library.rescan === 'function' ? library.rescan() : library.scanLibrary());
}

class LibraryService {
    constructor(musicDir = config.MUSIC_DIR, additionalDirs = config.MUSIC_DIRS, { probeDurations = false, durationsPath = config.DURATIONS_PATH, probe = probeDuration, remote = config.LIBRARY_MODE === 'remote', raggaeUrl = config.RAGGAE_URL, fetchImpl = globalThis.fetch } = {}) {
        this.remote = remote;                 // Clopeux-Desktop's library through vault-raggae (scanRemote)
        this.raggaeUrl = raggaeUrl;
        this.fetchImpl = fetchImpl;
        this.remoteError = null;
        this.musicDirs = Array.isArray(additionalDirs) && additionalDirs.length > 0 
            ? additionalDirs.map(d => path.resolve(d)) 
            : [path.resolve(musicDir)];
        this.musicDir = this.musicDirs[0];
        this.tracks = []; // Array of track objects
        this.tracksById = new Map(); // id -> track
        this.artists = new Map(); // artistName -> { name, trackCount, albumCount, albums: Set }
        this.albums = new Map(); // albumId -> { id, title, artist, trackCount, year, coverPath, tracks: [] }
        this.isScanning = false;
        this.lastScanTime = 0;
        this.probeDurations = probeDurations;
        this.durationsPath = durationsPath;
        this.probe = probe;
        this.durations = this._loadDurations();   // lower-cased path -> { size, mtime, duration }
        this.probing = null;
    }

    _loadDurations() {
        try {
            return new Map(Object.entries(JSON.parse(fs.readFileSync(this.durationsPath, 'utf8'))));
        } catch (_) {
            return new Map();
        }
    }

    _saveDurations() {
        try {
            fs.mkdirSync(path.dirname(this.durationsPath), { recursive: true });
            const tmp = `${this.durationsPath}.tmp`;
            fs.writeFileSync(tmp, JSON.stringify(Object.fromEntries(this.durations)));
            fs.renameSync(tmp, this.durationsPath);
        } catch (_) {}
    }

    _durationKey(t) {
        return [t.filePath.toLowerCase(), t.fileSize, new Date(t.lastModified).getTime()];
    }

    /** The cached length of each track; the ones not known are probed in the background (one pass at a time). */
    _applyDurations() {
        const missing = [];
        for (const t of this.tracks) {
            const [key, size, mtime] = this._durationKey(t);
            const hit = this.durations.get(key);
            if (hit && hit.size === size && hit.mtime === mtime) t.duration = hit.duration;
            else missing.push(t);
        }
        if (!this.probeDurations || !missing.length || this.probing) return this.probing;
        this.probing = (async () => {
            let cursor = 0;
            let found = 0;
            const worker = async () => {
                while (cursor < missing.length) {
                    const t = missing[cursor++];
                    const duration = await this.probe(t.filePath);
                    if (!duration) continue;
                    const [key, size, mtime] = this._durationKey(t);
                    this.durations.set(key, { size, mtime, duration });
                    t.duration = duration;
                    found++;
                    if (found % 200 === 0) this._saveDurations();
                }
            };
            await Promise.all(Array.from({ length: 4 }, worker));
            if (found) {
                this._saveDurations();
                this.lastScanTime = Date.now();      // clients reload: the new lengths show
            }
            return found;
        })().finally(() => { this.probing = null; });
        return this.probing;
    }

    generateId(input) {
        return crypto.createHash('md5').update(input).digest('hex').slice(0, 16);
    }

    /** fn({ tracks, moves }) after every scan; moves: folded old path -> new path (follow-renames.js). */
    onScanned(fn) {
        (this.scanListeners = this.scanListeners || []).push(fn);
    }

    /**
     * The library read at once (start-up, tests, POST /library/scan). It holds the server for as long as it takes, so
     * the running server rescans with rescan() instead.
     */
    scanLibrary() {
        if (this.remote) {
            if (!this.isScanning) this.scanRemote().catch(() => {});
            return { scanning: true, remote: true, count: this.tracks.length };
        }
        if (this.isScanning) return { scanning: true, count: this.tracks.length };
        this.isScanning = true;
        try {
            const acc = this._newScan();
            const walk = (dir) => {
                let entries = [];
                try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
                for (const entry of entries) {
                    const full = path.join(dir, entry.name);
                    if (entry.isDirectory()) { if (walkInto(entry.name)) walk(full); } else if (isSong(entry)) this._addSong(acc, full, entry.name);
                }
            };
            for (const dir of this.musicDirs) if (fs.existsSync(dir)) walk(dir);
            return this._commitScan(acc);
        } finally {
            this.isScanning = false;
        }
    }

    /**
     * The library read again while the server runs (Tue 08 Dec 2026: Clean up's imports each ran two whole scans with
     * sync calls only, and with G: busy the server answered nothing for minutes). It goes back to the event loop after
     * every song. Asked for during a scan, one more scan runs after it, shared by everyone who asked meanwhile, so a
     * caller that awaits it sees its own changes.
     */
    rescan() {
        if (this.scanPromise) {
            if (!this.nextScan) this.nextScan = this.scanPromise.catch(() => {}).then(() => { this.nextScan = null; return this.rescan(); });
            return this.nextScan;
        }
        if (this.remote) return this.scanRemote();
        if (this.isScanning) return Promise.resolve({ scanning: true, count: this.tracks.length });
        this.isScanning = true;
        this.scanPromise = (async () => {
            const acc = this._newScan();
            const walk = async (dir) => {
                let entries = [];
                try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); } catch (_) { return; }
                for (const entry of entries) {
                    const full = path.join(dir, entry.name);
                    if (entry.isDirectory()) { if (walkInto(entry.name)) await walk(full); } else if (isSong(entry)) {
                        this._addSong(acc, full, entry.name);
                        await new Promise(setImmediate);
                    }
                }
            };
            for (const dir of this.musicDirs) if (fs.existsSync(dir)) await walk(dir);
            return this._commitScan(acc);
        })().finally(() => { this.isScanning = false; this.scanPromise = null; });
        return this.scanPromise;
    }

    _newScan() {
        return { tracks: [], byId: new Map(), artists: new Map(), albums: new Map(), covers: new Map() };
    }

    /** The folder's cover, looked for once per folder (it was seven checks per song). */
    _coverIn(acc, albumDir) {
        if (acc.covers.has(albumDir)) return acc.covers.get(albumDir);
        let coverPath = null;
        for (const name of COVER_NAMES) {
            const p = path.join(albumDir, name);
            if (fs.existsSync(p)) { coverPath = p; break; }
        }
        acc.covers.set(albumDir, coverPath);
        return coverPath;
    }

    _addSong(acc, fullPath, fileName) {
        const ext = path.extname(fileName).toLowerCase();
        let stats;
        try { stats = fs.statSync(fullPath); } catch (_) { stats = { size: 0, mtime: new Date(), mtimeMs: 0 }; }
        // the tags read last time, while the file is the same size and age (a rescan read every file's tags again)
        this.tagCache = this.tagCache || new Map();
        const seen = this.tagCache.get(fullPath);
        let trackMeta;
        if (seen && stats.mtimeMs && seen.size === stats.size && seen.mtimeMs === stats.mtimeMs) trackMeta = seen.meta;
        else {
            trackMeta = extractAudioFileMetadata(fullPath);
            if (stats.mtimeMs) this.tagCache.set(fullPath, { size: stats.size, mtimeMs: stats.mtimeMs, meta: trackMeta });
        }
        const trackId = this.generateId(fullPath);
        const albumDir = path.dirname(fullPath);

        const artistName = trackMeta.effectiveArtist || 'Unknown Artist';
        const albumArtist = trackMeta.effectiveAlbumArtist || artistName;
        const albumTitle = trackMeta.effectiveAlbum || 'Unknown Album';
        const trackTitle = trackMeta.effectiveTitle || path.basename(fullPath, ext);

        // Use combined album title + album artist for unique album ID if metadata exists, else album directory
        // phase 6: the shared comparison, so "MF DOOM" / "MF Doom" or "Riot!" / "RIOT!" are one album
        const albumKey = (albumTitle && albumTitle !== 'Unknown Album')
            ? (groupKey(albumTitle) + '::' + groupKey(albumArtist))
            : albumDir;
        const albumId = this.generateId(albumKey);
        const coverPath = this._coverIn(acc, albumDir);

        let origin = pipelineRecord.DEFAULT_ORIGIN;
        let instrumental = false;
        let lyrics = null;
        let embedded = false;
        let storedKind = null;
        let recordingMbid = null;
        try {
            const pl = pipelineRecord.get(fullPath);
            storedKind = (pl && pl.kind) || null;
            recordingMbid = (pl && pl.matched && pl.matched.mbid) || null;
            origin = pipelineRecord.originOf(pl);
            instrumental = pipelineRecord.isInstrumental(pl);
            lyrics = (pl && pl.lyrics && pl.lyrics.status) || null;
            embedded = !!(pl && pl.embedded && pl.embedded.at && !pl.embedded.error);
        } catch (_) { /* no readable sidecar: the operator's, not known to be instrumental */ }

        const trackObj = {
            id: trackId,
            // who the song is here for (phase 4): catalog_requested ones are shown greyed out
            origin,
            // phase 5: no lyrics to look for (the title, vault-raggae's CLAP score, or LRCLIB says so)
            instrumental,
            // phase 7 (search has:lyrics / has:synced / has:embedding): the pipeline record's lyrics status
            lyrics,
            embedded,
            // music or podcast (song-kind.js): a podcast is never matched, gets no lyrics and no archive cover
            recordingMbid,              // the MusicBrainz recording it was matched to (album-tracks.js)
            kind: kindOf({ kind: storedKind, artist: artistName, albumArtist }),
            title: trackTitle,
            artist: artistName,
            album: albumTitle,
            albumId: albumId,
            year: trackMeta.embeddedYear || null,
            trackNumber: trackMeta.embeddedTrack || null,
            genre: trackMeta.embeddedGenre || null,
            filePath: fullPath,
            fileName,
            fileSize: stats.size,
            lastModified: stats.mtime,
            isDownloaded: fullPath.toLowerCase().includes('\\downloads\\') || fullPath.toLowerCase().includes('/downloads/'),
            coverPath: coverPath,
            streamUrl: `/api/v1/stream/${trackId}`,
            coverUrl: coverPath ? `/api/v1/art/${albumId}` : null
        };

        acc.tracks.push(trackObj);
        acc.byId.set(trackId, trackObj);

        // Aggregate Album
        if (!acc.albums.has(albumId)) {
            acc.albums.set(albumId, {
                id: albumId,
                title: albumTitle,
                artist: albumArtist,
                albumDir: albumDir,
                year: trackObj.year,
                genre: trackObj.genre,
                coverPath: coverPath,
                coverUrl: coverPath ? `/api/v1/art/${albumId}` : null,
                trackCount: 0,
                tracks: []
            });
        }
        const albumObj = acc.albums.get(albumId);
        albumObj.trackCount++;
        albumObj.tracks.push(trackObj);
        if (!albumObj.coverPath && coverPath) {
            albumObj.coverPath = coverPath;
            albumObj.coverUrl = `/api/v1/art/${albumId}`;
        }
        if (!albumObj.year && trackObj.year) {
            albumObj.year = trackObj.year;
        }

        // Aggregate Artists (both track artist and primary album artist), one per nameKey (phase 6)
        addArtists(acc.artists, [artistName, albumArtist], albumId);
    }

    /**
     * Songs deleted from the library leave the index in place, without reading the folders again (operator, Wed 09
     * Dec 2026): their albums (dropped when empty) and the artists' counts follow. lastScanTime moves, so the other
     * devices reload the list (a read of this index, not a scan). Returns how many songs left.
     */
    removeTracks(ids) {
        const gone = new Set([].concat(ids));
        const removed = this.tracks.filter(t => gone.has(t.id));
        if (!removed.length) return 0;
        this.tracks = this.tracks.filter(t => !gone.has(t.id));
        for (const t of removed) this.tracksById.delete(t.id);
        for (const [id, alb] of this.albums) {
            if (!alb.tracks.some(t => gone.has(t.id))) continue;
            alb.tracks = alb.tracks.filter(t => !gone.has(t.id));
            alb.trackCount = alb.tracks.length;
            if (!alb.trackCount) this.albums.delete(id);
        }
        const artists = new Map();
        for (const alb of this.albums.values()) for (const t of alb.tracks) addArtists(artists, [t.artist, alb.artist], alb.id);
        finishArtists(artists);
        this.artists = artists;
        this.lastScanTime = Date.now();
        return removed.length;
    }

    _commitScan(acc) {
        const newTracks = acc.tracks;
        const newTracksById = acc.byId;
        const newArtists = acc.artists;
        const newAlbums = acc.albums;

        // Sort tracks inside each album by track number or title
        for (const [_, alb] of newAlbums.entries()) {
            alb.tracks.sort((a, b) => {
                const numA = parseInt(a.trackNumber, 10);
                const numB = parseInt(b.trackNumber, 10);
                if (!isNaN(numA) && !isNaN(numB)) return numA - numB;
                return (a.title || '').localeCompare(b.title || '');
            });
        }

        finishArtists(newArtists);

        // folders renamed since the last scan: who keeps songs by path (favorites) follows them (follow-renames.js)
        const moves = detectMoves(this.tracks, newTracks);

        this.tracks = newTracks;
        this.tracksById = newTracksById;
        this.artists = newArtists;
        this.albums = newAlbums;
        this.lastScanTime = Date.now();
        this.isScanning = false;
        this._applyDurations();
        for (const fn of this.scanListeners || []) {
            try { fn({ tracks: newTracks, moves }); } catch (err) { console.error(`[scan] listener: ${err.message}`); }
        }

        return {
            totalTracks: this.tracks.length,
            totalAlbums: this.albums.size,
            totalArtists: this.artists.size,
            lastScanTime: this.lastScanTime
        };
    }

    /**
     * Remote library (config.LIBRARY_MODE 'remote'): Clopeux-Desktop's songs as vault-raggae read their tags
     * (GET /v1/music/tracks). A track's id is its vw_id; its audio and picture are fetched through this server from
     * vault-raggae (routes/stream.js), so the browser and the desktop app only ever talk to this server.
     */
    /** The remote library read again; while it runs it is the scan in progress, so rescan() waits for it (review, PR #67). */
    scanRemote() {
        if (this.isScanning) return Promise.resolve({ scanning: true, remote: true, count: this.tracks.length });
        this.isScanning = true;
        const run = this._scanRemote().finally(() => {
            this.isScanning = false;
            if (this.scanPromise === run) this.scanPromise = null;
        });
        this.scanPromise = run;
        return run;
    }

    async _scanRemote() {
        try {
            const r = await this.fetchImpl(`${this.raggaeUrl}/v1/music/tracks?limit=50000`, {
                headers: { 'X-Raggae-Project': 'vault-music' }, signal: AbortSignal.timeout(120000),
            });
            if (!r.ok) throw new Error(`vault-raggae /v1/music/tracks: HTTP ${r.status}`);
            const { items = [] } = await r.json();
            this._loadRemote(items);
            this.remoteError = null;
            return { totalTracks: this.tracks.length, totalAlbums: this.albums.size, totalArtists: this.artists.size, lastScanTime: this.lastScanTime, remote: true };
        } catch (err) {
            this.remoteError = err.message;
            console.warn(`[library] remote library unavailable: ${err.message}`);
            return { error: err.message, remote: true, count: this.tracks.length };
        }
    }

    _loadRemote(items) {
        const tracks = [];
        const byId = new Map();
        const albums = new Map();
        const artists = new Map();
        for (const it of items) {
            if (!it || !/^[0-9A-Za-z]{10,40}$/.test(it.vw_id || '')) continue;
            if (/[\\/]\.[^\\/]/.test(String(it.path || ''))) continue;     // dot folders (.downloads) are not the library, as in scanLibrary
            const fileName = String(it.path || '').split(/[\\/]/).pop() || '';
            const artistName = it.artist || it.album_artist || 'Unknown Artist';
            const albumArtist = it.album_artist || artistName;
            const albumTitle = it.album || 'Unknown Album';
            const albumId = this.generateId(`remote::${groupKey(albumTitle)}::${groupKey(albumArtist)}`);
            const t = {
                id: it.vw_id,
                vw_id: it.vw_id,
                title: it.title || fileName.replace(/\.[^.]+$/, '') || 'Unknown Title',
                artist: artistName,
                albumArtist,
                album: albumTitle,
                albumId,
                year: it.year || null,
                trackNumber: it.track || null,
                genre: it.genre || null,
                duration: it.duration || null,
                filePath: null,                  // the file is on Clopeux-Desktop
                fileName,
                fileSize: null,
                lastModified: null,
                isDownloaded: false,
                remote: true,
                coverPath: null,
                streamUrl: `/api/v1/stream/${it.vw_id}`,
                coverUrl: it.art ? `/api/v1/art/${albumId}` : null,
            };
            tracks.push(t);
            byId.set(t.id, t);
            if (!albums.has(albumId)) {
                albums.set(albumId, { id: albumId, title: albumTitle, artist: albumArtist, albumDir: null, year: t.year, genre: t.genre, coverPath: null, coverUrl: null, artVwId: null, trackCount: 0, tracks: [] });
            }
            const a = albums.get(albumId);
            a.trackCount++;
            a.tracks.push(t);
            if (!a.artVwId && it.art) { a.artVwId = it.vw_id; a.coverUrl = `/api/v1/art/${albumId}`; }
            if (!a.year && t.year) a.year = t.year;
            addArtists(artists, [artistName, albumArtist], albumId);
        }
        for (const a of albums.values()) {
            a.tracks.sort((x, y) => {
                const nx = parseInt(x.trackNumber, 10);
                const ny = parseInt(y.trackNumber, 10);
                if (!isNaN(nx) && !isNaN(ny)) return nx - ny;
                return (x.title || '').localeCompare(y.title || '');
            });
        }
        finishArtists(artists);
        this.tracks = tracks;
        this.tracksById = byId;
        this.albums = albums;
        this.artists = artists;
        this.lastScanTime = Date.now();
    }

    getTrack(id) {
        return this.tracksById.get(id) || null;
    }

    getAlbum(id) {
        return this.albums.get(id) || null;
    }

    /** An artist by any spelling ("$UICIDEBOY$", "$uicideboy$", "Suicideboys" are one): keyed by nameKey. */
    getArtist(name) {
        return this.artists.get(groupKey(name)) || null;
    }

    ensureDownloadsSynced() {
        try {
            const dlDir = config.DOWNLOADS_DIR;
            if (!dlDir || !fs.existsSync(dlDir) || this.isScanning) return;
            const stat = fs.statSync(dlDir);
            if (stat.mtimeMs > this.lastScanTime) {
                this.rescan().catch(() => {});
            }
        } catch (_) {}
    }

    listTracks({ query = '', artist = '', album = '', downloaded = false, page = 1, limit = 50, sort = 'title', order = 'asc' } = {}) {
        if (downloaded === true || downloaded === 'true') {
            this.ensureDownloadsSynced();
        }
        let results = [...this.tracks];

        if (downloaded === true || downloaded === 'true') {
            results = results.filter(t => t.isDownloaded);
        }

        if (query) {
            const q = query.toLowerCase().trim();
            results = results.filter(t =>
                (t.title && t.title.toLowerCase().includes(q)) ||
                (t.artist && t.artist.toLowerCase().includes(q)) ||
                (t.album && t.album.toLowerCase().includes(q)) ||
                (t.fileName && t.fileName.toLowerCase().includes(q)) ||
                (t.genre && t.genre.toLowerCase().includes(q))
            );
        }

        if (artist) {
            const a = artist.toLowerCase().trim();
            const k = ` ${nameKey(artist)} `;
            // as typed, or any spelling of the same name (whole words: "Drake" finds "Drake, Future")
            results = results.filter(t => t.artist && (t.artist.toLowerCase().includes(a) || (k.trim() && ` ${nameKey(t.artist)} `.includes(k))));
        }

        if (album) {
            const alb = album.toLowerCase().trim();
            results = results.filter(t => t.album && t.album.toLowerCase().includes(alb));
        }

        // Sorting
        results.sort((a, b) => {
            if (sort === 'lastModified') {
                const timeA = a.lastModified ? new Date(a.lastModified).getTime() : 0;
                const timeB = b.lastModified ? new Date(b.lastModified).getTime() : 0;
                return order === 'desc' ? (timeB - timeA) : (timeA - timeB);
            }
            const valA = (a[sort] || '').toString().toLowerCase();
            const valB = (b[sort] || '').toString().toLowerCase();
            return order === 'desc' ? valB.localeCompare(valA) : valA.localeCompare(valB);
        });

        const total = results.length;
        const offset = (page - 1) * limit;
        const paged = results.slice(offset, offset + limit);

        return {
            total,
            page: parseInt(page, 10),
            limit: parseInt(limit, 10),
            totalPages: Math.ceil(total / limit) || 1,
            tracks: paged
        };
    }

    listAlbums({ query = '', page = 1, limit = 100 } = {}) {
        let results = Array.from(this.albums.values());

        if (query) {
            const q = query.toLowerCase().trim();
            results = results.filter(a =>
                (a.title && a.title.toLowerCase().includes(q)) ||
                (a.artist && a.artist.toLowerCase().includes(q))
            );
        }

        results.sort((a, b) => a.title.localeCompare(b.title));
        const total = results.length;
        const offset = (page - 1) * limit;
        const paged = results.slice(offset, offset + limit);

        return {
            total,
            page: parseInt(page, 10),
            limit: parseInt(limit, 10),
            totalPages: Math.ceil(total / limit) || 1,
            albums: paged
        };
    }

    listArtists({ query = '', page = 1, limit = 100 } = {}) {
        let results = Array.from(this.artists.values());

        if (query) {
            const q = query.toLowerCase().trim();
            results = results.filter(a => a.name && a.name.toLowerCase().includes(q));
        }

        results.sort((a, b) => a.name.localeCompare(b.name));
        const total = results.length;
        const offset = (page - 1) * limit;
        const paged = results.slice(offset, offset + limit);

        return {
            total,
            page: parseInt(page, 10),
            limit: parseInt(limit, 10),
            totalPages: Math.ceil(total / limit) || 1,
            artists: paged
        };
    }
}

module.exports = { LibraryService, rescanOf };
