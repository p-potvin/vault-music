const express = require('express');

function createMetadataRouter(metadataService, libraryService) {
    const router = express.Router();

    /**
     * Get current status of metadata processor and local DB.
     */
    router.get('/status', (req, res) => {
        res.json(metadataService.getStatus());
    });

    /**
     * The MusicBrainz recording a library track matches in the local reference (vault-raggae), read only: nothing
     * is written next to the file. The desktop app's Song Info shows it. `title`, `artist`, `album`, `track` in the
     * query replace the library's tags (the app has vault-raggae's, often better than "Unknown Artist").
     */
    router.get('/lookup/:trackId', async (req, res) => {
        const track = libraryService.getTrack(req.params.trackId);
        if (!track) return res.status(404).json({ error: 'Track not found' });
        const db = metadataService.localDb;
        if (!db || !db.isAvailable) return res.status(503).json({ error: 'The MusicBrainz reference is offline' });
        const q = (k) => (typeof req.query[k] === 'string' && req.query[k].trim() ? req.query[k].trim().slice(0, 300) : null);
        try {
            const match = await db.searchRecording({
                title: q('title') || track.title, artist: q('artist') || track.artist, album: q('album') || track.album,
                track: parseInt(q('track') || track.trackNumber, 10) || undefined,
            });
            res.json({ trackId: track.id, match: match || null });
        } catch (err) {
            res.status(502).json({ error: err.message });
        }
    });

    /**
     * Match a single track path or track ID.
     */
    router.post('/match-track', async (req, res) => {
        const { trackId, filePath } = req.body;
        let targetPath = filePath;

        if (trackId && !targetPath) {
            const track = libraryService.getTrack(trackId);
            if (!track) return res.status(404).json({ error: 'Track not found' });
            if (track.remote) return res.status(409).json({ error: "Read-only: this song is in Clopeux-Desktop's library (remote library)", readOnly: true });
            targetPath = track.filePath;
        }

        if (!targetPath) {
            return res.status(400).json({ error: 'trackId or filePath is required' });
        }

        try {
            const result = await metadataService.matchSingleTrack(targetPath);
            res.json(result);
        } catch (err) {
            res.status(500).json({ error: err.message });
        }
    });

    /**
     * Trigger batch population of library tracks with MusicBrainz metadata and artwork.
     */
    router.post('/populate', (req, res) => {
        const { downloadArt = true, writeNfo = true, writeJson = true, limit = 0, force = false } = req.body;
        let tracks = libraryService.tracks;

        if (tracks.length === 0) {
            libraryService.scanLibrary();
            tracks = libraryService.tracks;
        }

        if (limit > 0 && limit < tracks.length) {
            tracks = tracks.slice(0, limit);
        }

        const run = metadataService.populateLibrary(tracks, { downloadArt, writeNfo, writeJson, force: !!force });
        res.json(run);
    });

    return router;
}

module.exports = { createMetadataRouter };
