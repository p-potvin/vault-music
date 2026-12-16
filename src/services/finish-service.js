/**
 * What happens to a music torrent (qBittorrent category `music`) once its files are on disk, whoever added it (a
 * request, the Search & Download tab); other categories (vault-streaming's) are left alone:
 *
 *   1. its audio is brought into the library (compression-service importFile): compressed to AAC 128k when that
 *      saves space, copied otherwise, into G:\Music\<album artist>\<album>\. The torrent's own files are only read,
 *      so it keeps seeding from G:\Music\.downloads (a dot folder: not part of the library);
 *   2. MusicBrainz tags (.nfo) for the new library files and a library rescan;
 *   3. the torrent is tagged `vm-imported`.
 *
 * A request's torrent can hold more than was asked (an album for one track, a discography for one album): only the
 * requested songs are imported with the request's origin (pipeline-record: `user_requested`, or
 * `tastes_build_requested` for the Taste Pages build). The other completed songs (extras) are imported too, as
 * `catalog_requested` (docs/PLAN-20261205-CATALOG-MATCHING.md, phase 4: the library shows them greyed out, and
 * asking for one flips it at once, with no download); the torrent is then tagged `vm-extras-imported`. Before that
 * (operator, Tue 01 Dec 2026) extras were only embedded and left with the torrent at cleanup; `importExtras: false`
 * still does that. Files a track request set to "do not download" never reach the disk, so they are not extras.
 *
 * Operator, Wed 09 Dec 2026 (`stagingRoot`, `removeAfterImport`, both on in the live server): a torrent's songs are
 * processed into a staging folder (G:\Music\.staging\<hash>, a dot folder: not the library) and its album folders move
 * into the library together once every song is done; then the torrent is removed with its files at once, no
 * seeding (a seeding torrent holds its files open). A torrent whose extras are only embedded (`importExtras: false`)
 * still waits for them, through cleanup().
 *
 * Operator, Wed 16 Dec 2026: removeAfterImport is off by default again (REMOVE_AFTER_IMPORT=true turns it back on): a
 * torrent keeps seeding from G:\Music\.downloads once its songs are in the library.
 *
 * Without removeAfterImport: once an imported torrent reaches its share limits (qBittorrent's ratio / seeding time; it then stops), cleanup()
 * deletes it with its files (DELETE_AFTER_SEEDING): the library copy is the one kept. When qBittorrent removes the
 * torrent itself at its limit (share limit action "Remove", which keeps the files), cleanup() deletes what it left in
 * the downloads folder (sweepLeftovers: imported torrents of the outcomes log that qBittorrent no longer has). It first waits for the
 * torrent's extras to be embedded, posting the missing ones again once a day, for up to 4 days from completion.
 *
 * Called by the request poll and by qBittorrent itself ("Run external program on torrent finished" ->
 * service/on-torrent-finished.ps1 -> POST /api/v1/downloads/finished). A hash already being handled is skipped.
 */

const fs = require('fs');
const path = require('path');
const config = require('../config');
const { isComplete } = require('./qbit-client');
const pipelineRecord = require('./pipeline-record');
const { rescanOf } = require('./library-service');

const IMPORTED_TAG = 'vm-imported';
const EXTRAS_TAG = 'vm-extras-imported';           // its extras are library songs (catalog_requested): cleanup need not wait for them
const CLEANUP_MS = 10 * 60 * 1000;
const EXTRAS_WAIT_MS = 4 * 24 * 60 * 60 * 1000;   // an imported torrent waits this long (from completion) for its extras
const REPOST_MS = 24 * 60 * 60 * 1000;            // extras still missing are posted again once a day
const AUDIO = /\.(mp3|flac|m4a|aac|ogg|opus|wav|wma|aiff?|ape|wv|alac)$/i;

/** True once the torrent has seeded to its own ratio or seeding-time limit (-1 / 0: none). */
function limitsReached(t) {
    const ratioDone = t.max_ratio > 0 && t.ratio >= t.max_ratio;
    const timeDone = t.max_seeding_time > 0 && t.seeding_time >= t.max_seeding_time * 60;
    return ratioDone || timeDone;
}

/**
 * Moves everything a staging folder holds into the library, keeping its <artist>\<album> layout (renames on the
 * same drive), the sidecars along; a file the library already has stays as it is there (the staged copy is dropped).
 * Returns `outputs` as library paths. The staging folder is removed.
 */
function publishStaged(stage, libraryRoot, outputs = []) {
    const moved = new Map();
    const walk = (dir) => {
        for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
            const from = path.join(dir, e.name);
            if (e.isDirectory()) { walk(from); continue; }
            if (/\.vwtmp\./.test(e.name)) continue;            // an encode that never finished
            const to = path.join(libraryRoot, path.relative(stage, from));
            fs.mkdirSync(path.dirname(to), { recursive: true });
            if (!fs.existsSync(to)) fs.renameSync(from, to);
            moved.set(path.resolve(from).toLowerCase(), to);
        }
    };
    if (fs.existsSync(stage)) walk(stage);
    fs.rmSync(stage, { recursive: true, force: true });
    const inStage = (o) => path.resolve(o).toLowerCase().startsWith(path.resolve(stage).toLowerCase() + path.sep);
    return outputs.map(o => moved.get(path.resolve(o).toLowerCase()) || (inStage(o) ? path.join(libraryRoot, path.relative(stage, o)) : o));
}

const LEFTOVER_LOOKBACK_MS = 60 * 24 * 60 * 60 * 1000;   // outcomes older than this are not swept (long gone already)

/** True when `p` is strictly inside `root` (case-insensitive, as on Windows). */
function isInside(p, root) {
    if (!p || !root) return false;
    const a = path.resolve(p).toLowerCase();
    const b = path.resolve(root).toLowerCase();
    return a !== b && a.startsWith(b + path.sep);
}

class FinishService {
    constructor({ qbit, compression, postDownloadProcessor = null, libraryService = null, libraryRoot = config.MUSIC_DIR, autoCleanup = false, songVectors = null, claim = null, select = null, origin = null, importExtras = true, outcomesPath = null, stagingRoot = null, removeAfterImport = false, downloadsDir = config.DOWNLOADS_DIR } = {}) {
        this.downloadsDir = downloadsDir;          // the only folder sweepLeftovers ever deletes in
        this.stagingRoot = stagingRoot;            // null: songs are written straight into the library
        this.removeAfterImport = removeAfterImport;
        this.qbit = qbit;
        this.claim = claim;               // (torrent) => Promise<boolean>: false skips the import (a lost race)
        this.select = select;             // (torrent, files) => { keep, extras } | null (null: import everything)
        this.origin = origin;             // (torrent) => { origin, request } | null: who the asked-for songs are for
        this.importExtras = importExtras; // extras into the library as catalog_requested (false: embedded only)
        this.compression = compression;
        this.postDownloadProcessor = postDownloadProcessor;
        this.libraryService = libraryService;
        this.libraryRoot = libraryRoot;
        // song vectors (CLaMP 3, through vault-raggae): a fetch to use, or false; the live server passes globalThis.fetch
        this.songVectors = songVectors;
        // every import, whoever called (the request poll leaves no line in the hook's log): one JSON line each, read by
        // the daily triage (scripts/triage.js) to tell an imported winner from one that never was
        this.outcomesPath = outcomesPath;
        this.inFlight = new Set();
        this.recent = [];
        if (autoCleanup) {
            this.cleanupTimer = setInterval(() => this.cleanup().catch(() => {}), CLEANUP_MS);
            if (this.cleanupTimer.unref) this.cleanupTimer.unref();
        }
    }

    async finish(hash) {
        const key = String(hash || '').toLowerCase();
        if (!/^[a-f0-9]{40}$|^[a-f0-9]{64}$/.test(key)) throw new Error('hash must be a torrent info-hash');
        if (this.inFlight.has(key)) return { hash: key, skipped: 'already being handled' };
        this.inFlight.add(key);
        try {
            const [torrent] = await this.qbit.torrents({ hashes: key });
            if (!torrent) return { hash: key, skipped: 'not in qBittorrent' };
            // the instance is shared with vault-streaming: its (video) torrents are not ours to touch
            if (torrent.category !== 'music') return { hash: key, skipped: `category "${torrent.category || ''}" is not music` };
            if (!isComplete(torrent)) return { hash: key, skipped: `not complete (${torrent.state})` };
            // a request races two releases (request-service.js): only the first to finish is imported
            if (this.claim && !(await this.claim(torrent))) return { hash: key, skipped: 'another release of the same request finished first' };

            const outcome = { hash: key, name: torrent.name, contentPath: torrent.content_path, imported: null, tagged: 0 };
            let sources = [torrent.content_path];
            let extras = [];
            if (this.select) {
                const split = await this.select(torrent, await this.audioFiles(torrent));
                if (split) {
                    sources = split.keep;
                    extras = split.extras;
                    outcome.extras = extras.length;
                }
            }
            const who = (this.origin && await Promise.resolve(this.origin(torrent)).catch(() => null)) || {};
            const asked = { origin: who.origin || pipelineRecord.DEFAULT_ORIGIN, request: who.request || null };
            const keepExtras = this.importExtras && extras.length > 0;
            const summary = await this._import(sources, keepExtras ? [] : extras, torrent.name, outcome, asked);
            const tags = [];
            if (summary.errors.length === 0 && summary.scanned > 0) tags.push(IMPORTED_TAG);
            if (keepExtras) {
                const x = await this._importExtras(extras, torrent.name, asked.request);
                outcome.extrasImported = x;
                if (x.errors === 0) tags.push(EXTRAS_TAG);
            }
            if (tags.length) await this.qbit.addTags(key, tags);
            // no seeding: gone with its files once its songs are in the library (extras only embedded wait for that)
            const extrasSettled = !extras.length || tags.includes(EXTRAS_TAG);
            if (this.removeAfterImport && tags.includes(IMPORTED_TAG) && extrasSettled) {
                try {
                    await this.qbit.remove([key], { deleteFiles: true });
                    outcome.removed = true;
                } catch (err) {
                    outcome.removeError = err.message;          // cleanup() tries again every 10 min
                }
            }
            return this._done(outcome);
        } finally {
            this.inFlight.delete(key);
        }
    }

    /**
     * Imports files no torrent hands over (Clean up torrents: a complete entry of .incomplete that no torrent
     * claims): the same pipeline as a finished torrent (compressed or copied into the library, tagged, scanned,
     * embedded), recorded with `loose: true`.
     */
    async importLoose(sources, { name, origin = pipelineRecord.DEFAULT_ORIGIN } = {}) {
        const outcome = { hash: null, loose: true, name, contentPath: sources[0] || null, imported: null, tagged: 0 };
        await this._import(sources, [], name, outcome, { origin, request: null });
        return this._done(outcome);
    }

    /** A torrent's extras into the library as catalog_requested: { scanned, errors, outputs }. */
    async _importExtras(extras, fallbackAlbum, request) {
        const summary = await this._staged(`extras-${Date.now()}`, extras, fallbackAlbum);
        this._recordOrigin(summary.outputs, { origin: 'catalog_requested', request });
        if (this.postDownloadProcessor && summary.outputs.length) await this.postDownloadProcessor.processFiles(summary.outputs);
        await rescanOf(this.libraryService);
        if (this.songVectors && summary.outputs.length) await this.queueSongVectors(summary.outputs, this.songVectors);
        return { scanned: summary.scanned, errors: summary.errors.length, outputs: summary.outputs.length };
    }

    _recordOrigin(files, { origin, request }) {
        for (const f of files) {
            if (!fs.existsSync(f)) continue;            // never a sidecar for a song that is not there
            try { pipelineRecord.setOrigin(f, origin, { request }); } catch (_) { /* a sidecar that cannot be written never fails the import */ }
        }
    }

    async _import(sources, extras, fallbackAlbum, outcome, asked = { origin: pipelineRecord.DEFAULT_ORIGIN, request: null }) {
        const summary = await this._staged(outcome.hash || `loose-${Date.now()}`, sources, fallbackAlbum);
        this._recordOrigin(summary.outputs, asked);
        outcome.origin = asked.origin;
        outcome.imported = {
            scanned: summary.scanned,
            compressed: summary.compressed,
            copied: summary.copied,
            skipped: summary.skipped,
            errors: summary.errors.length,
            bytesSaved: summary.bytesBefore - summary.bytesAfter,
        };
        if (this.postDownloadProcessor && summary.outputs.length) {
            const tagged = await this.postDownloadProcessor.processFiles(summary.outputs);
            outcome.tagged = tagged.processedCount;
        }
        await rescanOf(this.libraryService);
        if (this.songVectors && (summary.outputs.length || extras.length)) {
            outcome.songsQueued = await this.queueSongVectors(summary.outputs, this.songVectors, extras);
        }
        return summary;
    }

    /** importPaths, through the staging folder when there is one: every song processed first, then published. */
    async _staged(id, sources, fallbackAlbum) {
        if (!this.stagingRoot) return this.compression.importPaths(sources, { libraryRoot: this.libraryRoot, fallbackAlbum });
        const stage = path.join(this.stagingRoot, String(id).replace(/[^A-Za-z0-9._-]/g, '_'));
        const summary = await this.compression.importPaths(sources, { libraryRoot: stage, finalRoot: this.libraryRoot, fallbackAlbum });
        summary.outputs = publishStaged(stage, this.libraryRoot, summary.outputs);
        return summary;
    }

    _done(outcome) {
        outcome.finishedAt = new Date().toISOString();
        this.recent.unshift(outcome);
        this.recent.length = Math.min(this.recent.length, 50);
        this._record(outcome);
        return outcome;
    }

    _record(outcome) {
        if (!this.outcomesPath) return;
        try {
            fs.mkdirSync(path.dirname(this.outcomesPath), { recursive: true });
            fs.appendFileSync(this.outcomesPath, `${JSON.stringify(outcome)}
`);
        } catch (_) { /* a record that fails never fails the import */ }
    }

    /**
     * Asks vault-raggae to embed the new library files with CLaMP 3 (POST /v1/songs/ingest; plan
     * PLAN-20261201-MUSIC-TASTE). Never blocks or fails the import: a library file the media index has not seen yet,
     * or a gateway that does not answer, is picked up by the daily song backfill (library files only). `extras`:
     * songs of the torrent that are not imported (`in_library = false` there), sent while the torrent still has them;
     * cleanup() checks they were embedded before deleting the torrent and posts the missing ones again.
     * Returns the number accepted.
     */
    /** The torrent's audio files that are on disk: complete, wanted files from qBittorrent, else a walk of its folder. */
    async audioFiles(torrent) {
        if (this.qbit.files) {
            try {
                const files = await this.qbit.files(torrent.hash);
                if (files.length) {
                    return files.filter(f => f.priority !== 0 && f.progress >= 1 && AUDIO.test(f.name))
                        .map(f => path.join(torrent.save_path || '', f.name));
                }
            } catch (_) { /* the walk below */ }
        }
        return this.compression.collect([torrent.content_path], { skipHidden: false }).filter(f => AUDIO.test(f));
    }

    async queueSongVectors(paths, fetchImpl = globalThis.fetch, extras = []) {
        try {
            const r = await fetchImpl(`${config.RAGGAE_URL}/v1/songs/ingest`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-Raggae-Project': 'vault-music' },
                body: JSON.stringify(extras.length ? { paths, extras } : { paths }),
                signal: AbortSignal.timeout(15000),
            });
            if (!r.ok) return 0;
            const out = await r.json();
            return out.accepted || 0;
        } catch (_) {
            return 0;
        }
    }

    /** The songs of a torrent that were not imported (`select`'s extras), or [] when everything was. */
    async extrasOf(torrent) {
        if (!this.select) return [];
        const split = await this.select(torrent, await this.audioFiles(torrent));
        return split ? split.extras : [];
    }

    /**
     * Which of these extras are not in vault-raggae's song store yet (POST /v1/songs/embedded), or null when the
     * gateway cannot tell (down, or older than the route): then nothing is known to be embedded.
     */
    async missingExtras(extras, fetchImpl = this.songVectors) {
        if (!extras.length) return [];
        try {
            const r = await fetchImpl(`${config.RAGGAE_URL}/v1/songs/embedded`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-Raggae-Project': 'vault-music' },
                body: JSON.stringify({ paths: extras }),
                signal: AbortSignal.timeout(30000),
            });
            if (!r.ok) return null;
            const out = await r.json();
            return Array.isArray(out.missing) ? out.missing : null;
        } catch (_) {
            return null;
        }
    }

    /**
     * Deletes imported music torrents (and their files) that have seeded to their limits, once their extras are
     * embedded (plan PLAN-20261203-PIPELINE-TRIAGE, Part 3): a torrent whose extras are not all in the song store keeps
     * seeding, and the missing ones are posted again (once a day per torrent). After EXTRAS_WAIT_MS from its
     * completion it is deleted anyway (a file CLaMP 3 cannot read would keep it forever; vault-raggae records why in
     * GET /v1/songs/failures). Without song vectors (not the live server) nothing waits.
     */
    async cleanup(now = Date.now()) {
        if (!config.DELETE_AFTER_SEEDING && !this.removeAfterImport) return [];
        const done = (await this.qbit.torrents({ tag: IMPORTED_TAG }))
            .filter(t => t.category === 'music' && (this.removeAfterImport || limitsReached(t)));
        const go = [];
        this.waiting = this.waiting || new Map();       // hash -> { since, reposted, missing }
        for (const t of done) {
            const age = now - (t.completion_on || 0) * 1000;
            let missing = [];
            const extrasInLibrary = String(t.tags || '').split(',').map(s => s.trim()).includes(EXTRAS_TAG);
            if (this.songVectors && age < EXTRAS_WAIT_MS && !extrasInLibrary) {
                const extras = await this.extrasOf(t).catch(() => []);
                missing = extras.length ? await this.missingExtras(extras) : [];
                if (missing === null) missing = extras;
            }
            if (!missing.length) {
                go.push(t);
                this.waiting.delete(t.hash);
                continue;
            }
            const w = this.waiting.get(t.hash) || { since: now, reposted: 0 };
            w.missing = missing.length;
            if (now - w.reposted >= REPOST_MS) {
                w.reposted = now;
                await this.queueSongVectors([], this.songVectors, missing);
            }
            this.waiting.set(t.hash, w);
        }
        if (go.length) await this.qbit.remove(go.map(t => t.hash), { deleteFiles: true });
        const swept = await this.sweepLeftovers(now).catch(() => []);
        return [...go.map(t => t.name), ...swept];
    }

    /**
     * Files of imported torrents that qBittorrent removed on its own (share limit action "Remove" keeps them): every
     * imported outcome of the last LEFTOVER_LOOKBACK_MS whose hash qBittorrent no longer has (any category) and whose
     * content is still inside the downloads folder is deleted. Nothing outside downloadsDir is ever touched.
     */
    async sweepLeftovers(now = Date.now()) {
        if (!this.outcomesPath || !this.downloadsDir || !fs.existsSync(this.outcomesPath)) return [];
        const candidates = new Map();
        for (const line of fs.readFileSync(this.outcomesPath, 'utf8').split(/\r?\n/)) {
            if (!line.trim()) continue;
            let o;
            try { o = JSON.parse(line); } catch (_) { continue; }
            if (!o || !o.hash || o.loose || !o.contentPath) continue;
            if (!o.imported || !(o.imported.scanned > 0) || o.imported.errors) continue;   // only what reached the library (vm-imported)
            if (o.finishedAt && now - Date.parse(o.finishedAt) > LEFTOVER_LOOKBACK_MS) continue;
            if (isInside(o.contentPath, this.downloadsDir)) candidates.set(String(o.hash).toLowerCase(), o);
        }
        if (!candidates.size) return [];
        const present = new Set((await this.qbit.torrents({})).map(t => String(t.hash).toLowerCase()));
        const swept = [];
        for (const [hash, o] of candidates) {
            if (present.has(hash) || !fs.existsSync(o.contentPath)) continue;
            fs.rmSync(o.contentPath, { recursive: true, force: true });
            swept.push(o.name || path.basename(o.contentPath));
        }
        return swept;
    }
}

module.exports = { FinishService, limitsReached, publishStaged, isInside, IMPORTED_TAG, EXTRAS_TAG, EXTRAS_WAIT_MS };
