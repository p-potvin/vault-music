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
 * requested songs are imported (request-service splitFiles; the whole torrent when nothing matches). The other
 * completed songs are posted to CLaMP 3 (vault-raggae's songs_extra) when song vectors are on (the live server),
 * once, with no retry and no backfill, and leave with the torrent at cleanup (operator, Tue 01 Dec 2026). Files a
 * track request set to "do not download" never reach the disk, so they are not extras.
 *
 * Once an imported torrent reaches its share limits (qBittorrent's ratio / seeding time; it then stops), cleanup()
 * deletes it with its files (DELETE_AFTER_SEEDING): the library copy is the one kept.
 *
 * Called by the request poll and by qBittorrent itself ("Run external program on torrent finished" ->
 * service/on-torrent-finished.ps1 -> POST /api/v1/downloads/finished). A hash already being handled is skipped.
 */

const fs = require('fs');
const path = require('path');
const config = require('../config');
const { isComplete } = require('./qbit-client');

const IMPORTED_TAG = 'vm-imported';
const CLEANUP_MS = 10 * 60 * 1000;
const AUDIO = /.(mp3|flac|m4a|aac|ogg|opus|wav|wma|aiff?|ape|wv|alac)$/i;

/** True once the torrent has seeded to its own ratio or seeding-time limit (-1 / 0: none). */
function limitsReached(t) {
    const ratioDone = t.max_ratio > 0 && t.ratio >= t.max_ratio;
    const timeDone = t.max_seeding_time > 0 && t.seeding_time >= t.max_seeding_time * 60;
    return ratioDone || timeDone;
}

class FinishService {
    constructor({ qbit, compression, postDownloadProcessor = null, libraryService = null, libraryRoot = config.MUSIC_DIR, autoCleanup = false, songVectors = null, claim = null, select = null, outcomesPath = null } = {}) {
        this.qbit = qbit;
        this.claim = claim;               // (torrent) => Promise<boolean>: false skips the import (a lost race)
        this.select = select;             // (torrent, files) => { keep, extras } | null (null: import everything)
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
            const summary = await this.compression.importPaths(sources, {
                libraryRoot: this.libraryRoot,
                fallbackAlbum: torrent.name,
            });
            outcome.imported = {
                scanned: summary.scanned,
                compressed: summary.compressed,
                copied: summary.copied,
                skipped: summary.skipped,
                errors: summary.errors.length,
                bytesSaved: summary.bytesBefore - summary.bytesAfter,
            };
            if (summary.errors.length === 0 && summary.scanned > 0) await this.qbit.addTags(key, [IMPORTED_TAG]);

            if (this.postDownloadProcessor && summary.outputs.length) {
                const tagged = await this.postDownloadProcessor.processFiles(summary.outputs);
                outcome.tagged = tagged.processedCount;
            }
            if (this.libraryService) this.libraryService.scanLibrary();
            if (this.songVectors && (summary.outputs.length || extras.length)) {
                outcome.songsQueued = await this.queueSongVectors(summary.outputs, this.songVectors, extras);
            }

            outcome.finishedAt = new Date().toISOString();
            this.recent.unshift(outcome);
            this.recent.length = Math.min(this.recent.length, 50);
            this._record(outcome);
            return outcome;
        } finally {
            this.inFlight.delete(key);
        }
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
     * songs of the torrent that are not imported (songs_extra there), sent once, while the torrent still has them;
     * if this post fails they are not retried and no backfill covers them (cleanup deletes them unembedded).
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

    /** Deletes imported music torrents (and their files) that have seeded to their limits. */
    async cleanup() {
        if (!config.DELETE_AFTER_SEEDING) return [];
        const done = (await this.qbit.torrents({ tag: IMPORTED_TAG }))
            .filter(t => t.category === 'music' && limitsReached(t));
        if (done.length) await this.qbit.remove(done.map(t => t.hash), { deleteFiles: true });
        return done.map(t => t.name);
    }
}

module.exports = { FinishService, limitsReached, IMPORTED_TAG };
