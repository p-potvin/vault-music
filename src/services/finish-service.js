/**
 * What happens to a music torrent (qBittorrent category `music`) once its files are on disk, whoever added it (a
 * request, the Search & Download tab); other categories (vault-streaming's) are left alone:
 *
 *   1. it is removed from qBittorrent, files kept (COMPRESS_REMOVE_TORRENT): compressed files no longer match it;
 *   2. its audio is compressed to AAC 128k (COMPRESS_ENABLED, compression-service.js);
 *   3. MusicBrainz tags (.nfo) for new files and a library rescan (post-download-processor.js).
 *
 * Called by the request poll and by qBittorrent itself ("Run external program on torrent finished" ->
 * service/on-torrent-finished.ps1 -> POST /api/v1/downloads/finished). A hash already being handled is skipped.
 */

const config = require('../config');

class FinishService {
    constructor({ qbit, compression, postDownloadProcessor = null, libraryService = null } = {}) {
        this.qbit = qbit;
        this.compression = compression;
        this.postDownloadProcessor = postDownloadProcessor;
        this.libraryService = libraryService;
        this.inFlight = new Set();
        this.recent = [];
    }

    async finish(hash) {
        const key = String(hash || '').toLowerCase();
        if (!/^[a-f0-9]{40}$|^[a-f0-9]{64}$/.test(key)) throw new Error('hash must be a torrent info-hash');
        if (this.inFlight.has(key)) return { hash: key, skipped: 'already being handled' };
        this.inFlight.add(key);
        try {
            const [torrent] = await this.qbit.torrents({ hashes: key });
            if (!torrent) return { hash: key, skipped: 'not in qBittorrent' };
            // the instance is shared with vault-streaming: its (video) torrents are not ours to remove or touch
            if (torrent.category !== 'music') return { hash: key, skipped: `category "${torrent.category || ''}" is not music` };
            const contentPath = torrent.content_path;
            const outcome = { hash: key, name: torrent.name, contentPath, removed: false, compression: null, tagged: 0 };

            if (config.COMPRESS_ENABLED) {
                if (config.COMPRESS_REMOVE_TORRENT) {
                    await this.qbit.remove(key, { deleteFiles: false });
                    outcome.removed = true;
                }
                const summary = await this.compression.compressPaths([contentPath]);
                outcome.compression = {
                    scanned: summary.scanned,
                    compressed: summary.compressed,
                    skipped: summary.skipped,
                    errors: summary.errors.length,
                    bytesSaved: summary.bytesSaved,
                };
            }

            if (this.postDownloadProcessor) {
                const tagged = await this.postDownloadProcessor.processCompletedDownloads();
                outcome.tagged = tagged.processedCount;
            }
            if (this.libraryService) this.libraryService.scanLibrary();

            outcome.finishedAt = new Date().toISOString();
            this.recent.unshift(outcome);
            this.recent.length = Math.min(this.recent.length, 50);
            return outcome;
        } finally {
            this.inFlight.delete(key);
        }
    }
}

module.exports = { FinishService };
