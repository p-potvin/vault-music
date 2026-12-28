const express = require('express');
const { tailnetOnly } = require('../middleware/tailnet-only');

/**
 * POST /api/v1/album-tracks { rg_mbid?, release_mbid?, title?, artist?, ids? }   an album's whole song list
 *   (src/services/album-tracks.js), `ids`: its songs in the library, if any. { source, album: { title, artist, type, date,
 *   rg_mbid, gid, … }, tracks: [{ disc, n, title, artist, length, recording_mbid, id: the library's copy or null }] }
 *   404: neither the MusicBrainz reference nor musicbrainz.org knows it. Loopback / tailnet only.
 * GET /api/v1/artist-catalog?name=   an artist's albums, EPs and singles, owned or not (src/services/artist-catalog.js);
 * { artist: null, groups: [] } when the reference has nobody of that name; `songs`: the library's songs with them.
 */
function createAlbumsRouter({ albumTracks, artistCatalog = null }) {
    const router = express.Router();
    const text = (v) => (typeof v === 'string' ? v.trim().slice(0, 300) : '');
    router.post('/album-tracks', tailnetOnly, async (req, res) => {
        const b = req.body || {};
        const ids = Array.isArray(b.ids) ? b.ids.filter(x => typeof x === 'string').slice(0, 500) : [];
        const ask = { rg: text(b.rg_mbid), release: text(b.release_mbid), title: text(b.title), artist: text(b.artist), ids };
        if (!ask.rg && !ask.release && !(ask.title && ask.artist)) return res.status(400).json({ error: 'rg_mbid, release_mbid, or title and artist' });
        try {
            const out = await albumTracks.open(ask);
            return out ? res.json(out) : res.status(404).json({ error: 'MusicBrainz has no song list for this album' });
        } catch (err) {
            return res.status(503).json({ error: `MusicBrainz did not answer: ${err.message}` });
        }
    });
    router.get('/artist-catalog', tailnetOnly, async (req, res) => {
        const name = text(req.query.name);
        if (!name) return res.status(400).json({ error: 'name' });
        try {
            const got = (artistCatalog && await artistCatalog.open(name)) || { artist: null, groups: [] };
            return res.json({ ...got, songs: artistCatalog ? artistCatalog.songs(name).slice(0, 2000).map(t => ({ id: t.id })) : [] });
        } catch (err) {
            return res.status(503).json({ error: `The catalog did not answer: ${err.message}` });
        }
    });
    return router;
}

module.exports = { createAlbumsRouter };
