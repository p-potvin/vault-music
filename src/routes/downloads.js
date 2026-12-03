const express = require('express');
const { tailnetOnly } = require('../middleware/tailnet-only');

function createDownloadsRouter(downloadService, options = {}) {
    const router = express.Router();
    const appleMusicLocalService = options.appleMusicLocalService;
    const localReconstructor = options.localReconstructor;
    const postDownloadProcessor = options.postDownloadProcessor;
    const libraryService = options.libraryService;

    /**
     * Get list of available indexers (Jackett + Lidarr).
     */
    router.get('/indexers', async (req, res) => {
        try {
            const indexers = await downloadService.getIndexers();
            res.json(indexers);
        } catch (err) {
            res.status(500).json({ error: err.message });
        }
    });

    /**
     * Search releases / indexers via Jackett and Lidarr.
     */
    router.get('/search', async (req, res) => {
        const { q, indexer, category, filterMusic, timeout } = req.query;
        if (!q) {
            return res.status(400).json({ error: 'Query parameter "q" is required' });
        }

        try {
            const results = await downloadService.searchTorrents(q, {
                indexer: indexer || 'all',
                category: category !== undefined ? category : 3000,
                filterMusic: filterMusic === 'true' || filterMusic === true,
                timeout: timeout ? parseInt(timeout, 10) : 15000
            });
            res.json(results);
        } catch (err) {
            res.status(500).json({ error: err.message });
        }
    });

    /**
     * Send magnet URL or torrent link to local qBittorrent.
     */
    router.post('/add', async (req, res) => {
        const { magnetUrl, torrentUrl, savePath, category } = req.body;
        if (!magnetUrl && !torrentUrl) {
            return res.status(400).json({ error: 'magnetUrl or torrentUrl is required' });
        }

        try {
            const result = await downloadService.addDownload({
                magnetUrl,
                torrentUrl,
                savePath,
                category: category || 'music'
            });
            res.json(result);
        } catch (err) {
            res.status(500).json({ error: err.message });
        }
    });

    /**
     * Get active download queue from local qBittorrent & OVH Lidarr.
     */
    router.get('/queue', async (req, res) => {
        const { category } = req.query;
        try {
            const result = await downloadService.getDownloadQueue({ category });
            res.json(result);
        } catch (err) {
            res.status(500).json({ error: err.message });
        }
    });

    /**
     * Lidarr System Status.
     */
    router.get('/lidarr/status', async (req, res) => {
        try {
            const status = await downloadService.lidarrService.getStatus();
            res.json(status);
        } catch (err) {
            res.status(500).json({ error: err.message });
        }
    });

    /**
     * Lidarr Music (Artist / Album) Search.
     */
    router.get('/lidarr/search', async (req, res) => {
        const { q } = req.query;
        if (!q) return res.status(400).json({ error: 'Query parameter "q" is required' });
        try {
            const results = await downloadService.lidarrService.searchMusic(q);
            res.json(results);
        } catch (err) {
            res.status(500).json({ error: err.message });
        }
    });

    /**
     * Grab Release via Lidarr API.
     */
    router.post('/lidarr/grab', async (req, res) => {
        const { guid, indexerId, downloadUrl, title } = req.body;
        if (!guid && !downloadUrl) {
            return res.status(400).json({ error: 'guid or downloadUrl is required' });
        }

        try {
            const result = await downloadService.lidarrService.grabRelease({
                guid,
                indexerId,
                downloadUrl,
                title
            });
            res.json(result);
        } catch (err) {
            res.status(500).json({ error: err.message });
        }
    });

    // =========================================================================
    // Apple Music Local Safe Reconstructor & 35 GB Storage Guardrail Routes
    // =========================================================================

    /**
     * Get current 35GB storage quota status for G:\Music
     */
    router.get('/storage-status', (req, res) => {
        if (!localReconstructor) {
            return res.status(500).json({ error: 'Local download reconstructor not configured' });
        }
        res.json(localReconstructor.getLibraryStorageUsage());
    });

    /**
     * Safely snapshot Apple Music library to G:\Music\AppleMusic_Backup and scan playlists.
     */
    router.post('/apple-music-local/backup-and-scan', async (req, res) => {
        if (!appleMusicLocalService) {
            return res.status(500).json({ error: 'Apple Music Local Service not configured' });
        }
        try {
            const snapshotResult = await appleMusicLocalService.createSafeSnapshot();
            const scanResult = await appleMusicLocalService.scanSnapshotPlaylists();
            let stats = null;
            try {
                const s = appleMusicLocalService.readSnapshotStats({ refresh: true });
                stats = s.success ? { played: s.played, favorites: s.favorites, plays: s.plays, libraryTracks: s.libraryTracks }
                    : { error: s.error };
            } catch (err) {
                stats = { error: err.message };
            }
            res.json({
                snapshot: snapshotResult,
                playlists: scanResult.playlists || [],
                totalPlaylists: scanResult.totalPlaylists || 0,
                stats,
            });
        } catch (err) {
            res.status(500).json({ error: err.message });
        }
    });

    /**
     * Plays, skips, last play and favourite state of the Apple Music tracks that were played or are favourites,
     * from the snapshot's library database (no data export needed).
     */
    // the operator's listening history: loopback / tailnet only, never through the public gateway
    router.get('/apple-music-local/stats', tailnetOnly, (req, res) => {
        if (!appleMusicLocalService) {
            return res.status(500).json({ error: 'Apple Music Local Service not configured' });
        }
        try {
            const s = appleMusicLocalService.readSnapshotStats();
            if (!s.success) return res.status(404).json({ error: s.error });
            res.json(s);
        } catch (err) {
            res.status(500).json({ error: err.message });
        }
    });

    /**
     * Get existing snapshot status and scanned Apple Music playlists.
     */
    router.get('/apple-music-local/playlists', async (req, res) => {
        if (!appleMusicLocalService) {
            return res.status(500).json({ error: 'Apple Music Local Service not configured' });
        }
        try {
            const snapshotStatus = appleMusicLocalService.getSnapshotStatus();
            if (!snapshotStatus.hasSnapshot) {
                return res.json({ hasSnapshot: false, playlists: [], totalPlaylists: 0 });
            }
            const scanResult = await appleMusicLocalService.scanSnapshotPlaylists();
            res.json({
                hasSnapshot: true,
                snapshot: snapshotStatus,
                playlists: scanResult.playlists || [],
                totalPlaylists: scanResult.totalPlaylists || 0
            });
        } catch (err) {
            res.status(500).json({ error: err.message });
        }
    });

    /**
     * Match a single Apple Music playlist against Jackett with low-quality priority.
     */
    router.post('/apple-music-local/match-playlist', async (req, res) => {
        const { playlist, maxTracks } = req.body;
        if (!playlist) {
            return res.status(400).json({ error: 'Playlist object is required' });
        }
        if (!localReconstructor) {
            return res.status(500).json({ error: 'Local reconstructor not configured' });
        }

        try {
            const limit = Number.isInteger(maxTracks) && maxTracks > 0 ? Math.min(maxTracks, 50) : 25;
            const matchResult = await localReconstructor.matchPlaylistTracks(playlist, { maxTracks: limit });
            res.json(matchResult);
        } catch (err) {
            res.status(500).json({ error: err.message });
        }
    });

    /**
     * Queue matched releases to local qBittorrent with 35 GB cap and lossless confirmation checks.
     */
    router.post('/apple-music-local/queue-download', async (req, res) => {
        const { releases, allowLossless } = req.body;
        if (!Array.isArray(releases) || releases.length === 0) {
            return res.status(400).json({ error: 'Releases array is required' });
        }
        if (!localReconstructor) {
            return res.status(500).json({ error: 'Local reconstructor not configured' });
        }

        try {
            const results = [];
            for (const rel of releases) {
                const qRes = await localReconstructor.queueDownload(rel, allowLossless === true);
                results.push({
                    title: rel.title || rel.name,
                    quality: rel.quality,
                    ...qRes
                });
            }

            const successCount = results.filter(r => r.success).length;
            const blockedCount = results.filter(r => r.guardrailBlocked || r.confirmationRequired).length;

            res.json({
                total: releases.length,
                successCount,
                blockedCount,
                results
            });
        } catch (err) {
            res.status(500).json({ error: err.message });
        }
    });

    /**
     * Report which Jackett indexers carry the music tag.
     */
    router.get('/apple-music-local/music-indexers', (req, res) => {
        if (!localReconstructor) {
            return res.status(500).json({ error: 'Local reconstructor not configured' });
        }
        res.json({ tag: 'music', indexers: localReconstructor.resolveTaggedIndexers('music') });
    });

    /**
     * Suggest albums from a playlist that have tracks missing from the library.
     */
    router.post('/apple-music-local/suggestions', (req, res) => {
        const { playlist, maxAlbums } = req.body;
        if (!playlist || !Array.isArray(playlist.tracks)) {
            return res.status(400).json({ error: 'Playlist object with tracks is required' });
        }
        if (!localReconstructor) {
            return res.status(500).json({ error: 'Local reconstructor not configured' });
        }

        try {
            const limit = Number.isInteger(maxAlbums) && maxAlbums > 0 ? Math.min(maxAlbums, 50) : 10;
            const libraryTracks = libraryService ? libraryService.tracks : [];
            res.json({
                success: true,
                ...localReconstructor.buildSuggestions(playlist, libraryTracks, { maxAlbums: limit }),
            });
        } catch (err) {
            res.status(500).json({ error: err.message });
        }
    });

    /**
     * Find releases for a bounded list of suggested albums.
     */
    router.post('/apple-music-local/match-albums', async (req, res) => {
        const { albums, maxAlbums, tag } = req.body;
        if (!Array.isArray(albums) || albums.length === 0) {
            return res.status(400).json({ error: 'Albums array is required' });
        }
        if (!localReconstructor) {
            return res.status(500).json({ error: 'Local reconstructor not configured' });
        }

        try {
            const sanitizedAlbums = albums
                .filter(item => item && typeof item === 'object')
                .map(item => ({
                    artist: String(item.artist || '').trim().slice(0, 200),
                    album: String(item.album || '').trim().slice(0, 200),
                    totalTracks: Number.isInteger(item.totalTracks) && item.totalTracks > 0 ? item.totalTracks : 10,
                    albumIdx: Number.isInteger(item.albumIdx) ? item.albumIdx : null,
                }))
                .filter(item => item.artist && item.album)
                .slice(0, 50);

            if (sanitizedAlbums.length === 0) {
                return res.status(400).json({ error: 'Valid albums array with artist and album is required' });
            }

            const limit = Number.isInteger(maxAlbums) && maxAlbums > 0 ? Math.min(maxAlbums, 10) : 10;
            const result = await localReconstructor.matchAlbums(sanitizedAlbums, {
                maxAlbums: limit,
                tag: typeof tag === 'string' && tag.trim() ? tag.trim().slice(0, 50) : 'music',
            });
            res.json({ success: true, ...result });
        } catch (err) {
            res.status(500).json({ error: err.message });
        }
    });

    /**
     * Cancel a queued torrent on the isolated qBittorrent instance.
     */
    router.post('/cancel', async (req, res) => {
        const { hash, deleteFiles } = req.body;
        if (!hash || typeof hash !== 'string') {
            return res.status(400).json({ error: 'hash is required' });
        }
        const trimmedHash = hash.trim();
        if (!/^[a-f0-9]{40}$/i.test(trimmedHash) && !/^[a-z2-7]{32}$/i.test(trimmedHash)) {
            return res.status(400).json({ error: 'Invalid torrent hash format' });
        }
        if (!localReconstructor) {
            return res.status(500).json({ error: 'Local reconstructor not configured' });
        }

        try {
            res.json(await localReconstructor.cancelDownload(trimmedHash, { deleteFiles: deleteFiles === true }));
        } catch (err) {
            res.status(500).json({ error: err.message });
        }
    });
    /**
     * Post-download MusicBrainz processor: tags newly downloaded tracks and adds them to library.
     */
    router.post('/post-process', async (req, res) => {
        if (!postDownloadProcessor) {
            return res.status(500).json({ error: 'Post-download processor not configured' });
        }
        try {
            const result = await postDownloadProcessor.processCompletedDownloads();
            res.json(result);
        } catch (err) {
            res.status(500).json({ error: err.message });
        }
    });

    return router;
}

module.exports = { createDownloadsRouter };
