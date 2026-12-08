const fs = require('fs');
const path = require('path');
const config = require('../config');
const { MetadataService } = require('./metadata-service');
const { rescanOf } = require('./library-service');

/**
 * MusicBrainz data for newly imported songs (the finish hook) through the library's own tagger
 * (metadata-service populateLibrary: album.json, album.nfo / artist.nfo, cover.jpg). It used to call a TagReader and
 * a track .nfo writer that never existed, so every finished download failed this step (operator, Fri 04 Dec 2026).
 */
class PostDownloadProcessor {
    constructor(options = {}) {
        this.downloadsDir = options.downloadsDir || config.DOWNLOADS_DIR;
        this.libraryService = options.libraryService || null;
        this.metadata = options.metadataService || new MetadataService();
        this.localMbDb = this.metadata.localDb;
    }

    /**
     * Scan downloads directory and populate MusicBrainz metadata for all audio files.
     */
    async processCompletedDownloads() {
        if (!fs.existsSync(this.downloadsDir)) {
            return { processedCount: 0, tracks: [] };
        }

        const audioFiles = [];
        const scan = (dir) => {
            const entries = fs.readdirSync(dir, { withFileTypes: true });
            for (const entry of entries) {
                const full = path.join(dir, entry.name);
                if (entry.isDirectory()) {
                    scan(full);
                } else if (entry.isFile()) {
                    const ext = path.extname(entry.name).toLowerCase();
                    if (config.SUPPORTED_AUDIO_EXT.has(ext)) {
                        audioFiles.push(full);
                    }
                }
            }
        };

        scan(this.downloadsDir);
        return this.processFiles(audioFiles);
    }

    /**
     * MusicBrainz data for the given audio files (metadata-service populateLibrary), waited for; then a library
     * rescan when any matched. `options` go to populateLibrary (downloadArt, writeNfo, writeJson, force).
     */
    async processFiles(audioFiles, options = {}) {
        const files = (audioFiles || []).filter(Boolean);
        if (!files.length) return { processedCount: 0, tracks: [] };
        const tracks = files.map(filePath => ({ filePath, artist: '', title: path.basename(filePath, path.extname(filePath)) }));
        const run = await this.metadata.populateLibrary(tracks, options);
        if (run.error) {
            // another tagging run is going: these files are left for the next one
            console.warn(`[post-download] ${run.error}: ${files.length} file(s) not tagged now`);
            return { processedCount: 0, tracks: [], error: run.error };
        }
        await this.metadata.running;
        const { matched, unmatched, coversDownloaded, nfosWritten } = this.metadata.status;
        if (this.libraryService && matched > 0) await rescanOf(this.libraryService);
        return { processedCount: matched, unmatched, coversDownloaded, nfosWritten, tracks: files };
    }
}

module.exports = { PostDownloadProcessor };
