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
 * Once an imported torrent reaches its share limits (qBittorrent's ratio / seeding time; it then stops), cleanup()
 * deletes it with its files (DELETE_AFTER_SEEDING): the library copy is the one kept.
 *
 * Called by the request poll and by qBittorrent itself ("Run external program on torrent finished" ->
 * service/on-torrent-finished.ps1 -> POST /api/v1/downloads/finished). A hash already being handled is skipped.
 */

const config = require('../config');
const { isComplete } = require('./qbit-client');

const IMPORTED_TAG = 'vm-imported';
const CLEANUP_MS = 10 * 60 * 1000;

/** True once the torrent has seeded to its own ratio or seeding-time limit (-1 / 0: none). */
function limitsReached(t) {
    const ratioDone = t.max_ratio > 0 && t.ratio >= t.max_ratio;
    const timeDone = t.max_seeding_time > 0 && t.seeding_time >= t.max_seeding_time * 60;
    return ratioDone || timeDone;
}

class FinishService {
    constructor({ qbit, compression, postDownloadProcessor = null, libraryService = null, libraryRoot = config.MUSIC_DIR, autoCleanup = false, songVectors = null } = {}) {
        this.qbit = qbit;
        this.compression = compression;
        this.postDownloadProcessor = postDownloadProcessor;
        this.libraryService = libraryService;
        this.libraryRoot = libraryRoot;
        // song vectors (CLaMP 3, through vault-raggae): a fetch to use, or false; the live server passes globalThis.fetch
        this.songVectors = songVectors;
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

            const outcome = { hash: key, name: torrent.name, contentPath: torrent.content_path, imported: null, tagged: 0 };
            const summary = await this.compression.importPaths([torrent.content_path], {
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
            if (this.songVectors && summary.outputs.length) outcome.songsQueued = await this.queueSongVectors(summary.outputs, this.songVectors);

            outcome.finishedAt = new Date().toISOString();
            this.recent.unshift(outcome);
            this.recent.length = Math.min(this.recent.length, 50);
            return outcome;
        } finally {
            this.inFlight.delete(key);
        }
    }

    /**
     * Asks vault-raggae to embed the new library files with CLaMP 3 (POST /v1/songs/ingest; plan
     * PLAN-20261201-MUSIC-TASTE). Never blocks or fails the import: a file the media index has not seen yet, or a
     * gateway that does not answer, is picked up by the daily song backfill. Returns the number accepted.
     */
    async queueSongVectors(paths, fetchImpl = globalThis.fetch) {
        try {
            const r = await fetchImpl(`${config.RAGGAE_URL}/v1/songs/ingest`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-Raggae-Project': 'vault-music' },
                body: JSON.stringify({ paths }),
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
