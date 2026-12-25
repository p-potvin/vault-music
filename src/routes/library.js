const express = require('express');
const path = require('path');
const config = require('../config');
const { rescanOf } = require('../services/library-service');
const { recycle } = require('../services/triage-actions');
const { tailnetOnly } = require('../middleware/tailnet-only');
const { findDuplicates } = require('../services/duplicates');

/** Inside one of the library folders, and not in a dot folder (.downloads, .incomplete are not the library). */
function inLibrary(file, roots) {
    const f = path.resolve(String(file || '')).toLowerCase();
    return roots.some((r) => {
        const root = path.resolve(r).toLowerCase() + path.sep;
        return f.startsWith(root) && !/(^|[\\/])\./.test(f.slice(root.length));
    });
}

function createLibraryRouter(libraryService, { profileService = null, roots = config.MUSIC_DIRS, recycleImpl = recycle } = {}) {
    const router = express.Router();

    // Find duplicates (Downloads tab): only lists; a copy is removed by its own click, DELETE /tracks below
    router.get('/library/duplicates', tailnetOnly, (req, res) => {
        const groups = findDuplicates(libraryService.tracks);
        res.json({ groups, songs: groups.reduce((n, g) => n + g.songs.length - 1, 0) });
    });

    router.get('/tracks', (req, res) => {
        const { query, artist, album, downloaded, page, limit, sort, order } = req.query;
        const data = libraryService.listTracks({
            query,
            artist,
            album,
            downloaded: downloaded === 'true' || downloaded === true,
            page: page ? parseInt(page, 10) : 1,
            limit: limit ? parseInt(limit, 10) : 100,
            sort: sort || 'title',
            order: order || 'asc'
        });
        res.json(data);
    });

    router.get('/tracks/:id', (req, res) => {
        const track = libraryService.getTrack(req.params.id);
        if (!track) return res.status(404).json({ error: 'Track not found' });
        res.json(track);
    });

    router.get('/albums', (req, res) => {
        const { query, page, limit } = req.query;
        const data = libraryService.listAlbums({
            query,
            page: page ? parseInt(page, 10) : 1,
            limit: limit ? parseInt(limit, 10) : 100
        });
        res.json(data);
    });

    router.get('/albums/:id', (req, res) => {
        const album = libraryService.getAlbum(req.params.id);
        if (!album) return res.status(404).json({ error: 'Album not found' });
        res.json(album);
    });

    router.get('/artists', (req, res) => {
        const { query, page, limit } = req.query;
        const data = libraryService.listArtists({
            query,
            page: page ? parseInt(page, 10) : 1,
            limit: limit ? parseInt(limit, 10) : 100
        });
        res.json(data);
    });

    router.get('/artists/:name', (req, res) => {
        const artistName = decodeURIComponent(req.params.name);
        const artist = libraryService.getArtist(artistName);
        if (!artist) return res.status(404).json({ error: 'Artist not found' });
        const tracks = libraryService.listTracks({ artist: artist.name, limit: 1000 }).tracks;
        const albumList = (artist.albums || []).map(id => libraryService.getAlbum(id)).filter(Boolean);
        res.json({ ...artist, albums: albumList, tracks });
    });

    /**
     * Deletes songs from the library (operator, Wed 09 Dec 2026: "removed from existence", after the desktop app's
     * confirmation): each file goes to the Windows recycle bin, leaves every playlist and the index (no rescan:
     * `removeTracks`; a stand-in without it is rescanned). The answer's `lastScan` lets the deleting app skip its reload.
     * Body { ids: [trackId] }. Loopback / tailnet only; a remote library (another device's) cannot delete.
     */
    router.delete('/tracks', tailnetOnly, async (req, res) => {
        if (libraryService.remote) return res.status(409).json({ error: "this library is another device's: delete songs on the PC that holds them" });
        const ids = [...new Set([].concat((req.body && req.body.ids) || []).map(String))].slice(0, 2000);
        if (!ids.length) return res.status(400).json({ error: 'ids is required' });
        const deleted = [];
        const failed = [];
        for (const id of ids) {
            const t = libraryService.getTrack(id);
            if (!t) { failed.push({ id, error: 'not in the library' }); continue; }
            // a library track's file is `filePath` (Tue 15 Dec 2026: reading `path` refused every delete with a 500)
            const file = t.filePath || t.path;
            if (!inLibrary(file, roots)) { failed.push({ id, error: 'outside the library folders' }); continue; }
            try {
                await recycleImpl(file);
                deleted.push(id);
            } catch (err) {
                failed.push({ id, error: err.message });
            }
        }
        const playlists = deleted.length && profileService ? profileService.removeTrackEverywhere(deleted) : 0;
        if (deleted.length) {
            if (typeof libraryService.removeTracks === 'function') libraryService.removeTracks(deleted);
            else await rescanOf(libraryService).catch(() => {});
        }
        res.status(deleted.length || !failed.length ? 200 : 500).json({ deleted, failed, playlists, lastScan: libraryService.lastScanTime || null });
    });

    router.post('/scan', async (req, res) => {
        const result = await rescanOf(libraryService);
        res.json({ message: 'Library scanned successfully', ...result });
    });

    return router;
}

module.exports = { createLibraryRouter, inLibrary };
