const express = require('express');
const config = require('../config');
const { tailnetOnly } = require('../middleware/tailnet-only');
const { rescanOf } = require('../services/library-service');

/**
 * A library song's tags for the desktop app's Song Info (operator, Tue 01 Dec 2026):
 *
 *   GET /api/v1/tracks/:id/tags    the file's tags, lyrics, embedded picture and stream details (src/services/tag-editor.js)
 *   PUT /api/v1/tracks/:id/tags    { tags?, lyrics?, picture?: { data: <base64>, mime } } written into the file (ffmpeg stream
 *                                  copy, modification time kept), then the library rescanned and vault-raggae asked
 *                                  to re-read the song's tags (POST /v1/music/tracks/refresh). Tailnet only.
 *   PUT / DELETE /api/v1/tracks/:id/lyrics/import   { vwId, name, data: <base64>, wordsOnly? } a lyrics file for the song, or
 *                                  the undo (vault-raggae keeps it; the music file is not touched)
 *   GET /api/v1/lyrics-imports     what was imported, and what the watched folder left aside
 *   GET /api/v1/tracks/:id/credits the song's credits for the end of the lyrics (src/services/credits-service.js)
 */
function createTagsRouter({ libraryService, tagEditor, credits = null, fetchImpl = globalThis.fetch, raggaeUrl = config.RAGGAE_URL } = {}) {
    const router = express.Router();

    const trackOf = (req, res) => {
        const track = libraryService.getTrack(req.params.id);
        if (!track) { res.status(404).json({ error: 'Track not found' }); return null; }
        if (track.remote) {
            // the file is on Clopeux-Desktop: another device plays it, it does not edit it
            res.status(409).json({ error: "Read-only: this song is in Clopeux-Desktop's library (remote library)", readOnly: true });
            return null;
        }
        return track;
    };

    router.get('/tracks/:id/tags', tailnetOnly, async (req, res) => {
        const track = trackOf(req, res);
        if (!track) return;
        try {
            res.json({ trackId: track.id, path: track.filePath, ...(await tagEditor.read(track.filePath)) });
        } catch (err) {
            res.status(500).json({ error: err.message });
        }
    });

    router.get('/tracks/:id/credits', tailnetOnly, async (req, res) => {
        if (!credits) return res.status(503).json({ error: 'credits not available' });
        const track = trackOf(req, res);
        if (!track) return;
        try {
            res.json({ trackId: track.id, ...(await credits.credits(track)) });
        } catch (err) {
            res.status(500).json({ error: err.message });
        }
    });

    // the lyrics vault-raggae found for a library song (its lyrics step: LRCLIB), by the song's vw_id
    router.get('/lyrics/:vwId', tailnetOnly, async (req, res) => {
        const id = String(req.params.vwId || '');
        if (!/^[0-9A-Za-z]{10,40}$/.test(id)) return res.status(400).json({ error: 'vwId: the media index id' });
        try {
            const r = await fetchImpl(`${raggaeUrl}/v1/music/tracks/${id}/lyrics`, {
                headers: { 'X-Raggae-Project': 'vault-music' }, signal: AbortSignal.timeout(15000),
            });
            const out = await r.json().catch(() => ({}));
            res.status(r.ok ? 200 : (r.status === 404 ? 404 : 502)).json(out);
        } catch (err) {
            res.status(503).json({ error: `vault-raggae did not answer: ${err.message}` });
        }
    });

    // ── Lyrics files (.lrc, word-by-word ones too): kept by vault-raggae, which takes them from this PC only ──
    const imports = async (res, method, route, body = null) => {
        try {
            const r = await fetchImpl(`${raggaeUrl}${route}`, { method, signal: AbortSignal.timeout(60000),
                headers: { 'X-Raggae-Project': 'vault-music', ...(body ? { 'Content-Type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
            const out = await r.json().catch(() => ({}));
            if (r.ok) return res.json(out);
            const d = out.detail;
            // FastAPI's own "Not Found" is a gateway without the route; the route's 404 names the song
            if (r.status === 404 && (!d || d === 'Not Found')) return res.status(501).json({ error: 'vault-raggae on this PC does not take lyrics files yet: it needs an update', code: 'no_route' });
            const why = d && typeof d === 'object' ? { ...d, error: d.message || d.code } : { error: typeof d === 'string' ? d : `vault-raggae: HTTP ${r.status}` };
            return res.status([400, 404, 409, 422].includes(r.status) ? r.status : 502).json(why);
        } catch (err) {
            return res.status(503).json({ error: `vault-raggae did not answer: ${err.message}` });
        }
    };
    const vwOf = (req, res) => {
        const id = String((req.body && req.body.vwId) || '');
        if (/^[0-9A-Za-z]{10,40}$/.test(id)) return id;
        res.status(400).json({ error: 'vwId: the media index id' });
        return null;
    };

    // the same gate as an edit of the song's tags: the tailnet, and never another device's library
    router.put('/tracks/:id/lyrics/import', tailnetOnly, (req, res) => {
        if (!trackOf(req, res)) return null;
        const id = vwOf(req, res);
        if (!id) return null;
        const { name, data, wordsOnly } = req.body;
        if (typeof data !== 'string' || !data || data.length > 700 * 1024) return res.status(400).json({ error: 'data: the lyrics file, base64, 512 KB at most' });
        return imports(res, 'PUT', `/v1/music/tracks/${id}/lyrics/import`, { name: String(name || 'lyrics.lrc').slice(0, 200), data, ...(wordsOnly === true ? { words_only: true } : {}) });
    });
    router.delete('/tracks/:id/lyrics/import', tailnetOnly, (req, res) => {
        if (!trackOf(req, res)) return null;
        const id = vwOf(req, res);
        return id && imports(res, 'DELETE', `/v1/music/tracks/${id}/lyrics/import`);
    });
    router.get('/lyrics-imports', tailnetOnly, (req, res) => imports(res, 'GET', '/v1/music/lyrics/imports'));

    router.put('/tracks/:id/tags', tailnetOnly, async (req, res) => {
        const track = trackOf(req, res);
        if (!track) return;
        const b = req.body || {};
        if (b.tags !== undefined && (typeof b.tags !== 'object' || Array.isArray(b.tags))) return res.status(400).json({ error: 'tags: an object' });
        if (b.lyrics !== undefined && b.lyrics !== null && typeof b.lyrics !== 'string') return res.status(400).json({ error: 'lyrics: a string or null' });
        if (b.picture !== undefined && (!b.picture || typeof b.picture.data !== 'string')) return res.status(400).json({ error: 'picture: { data: <base64>, mime }' });
        const file = track.filePath;
        try {
            const out = await tagEditor.write(file, { tags: b.tags || {}, lyrics: b.lyrics === undefined ? null : b.lyrics, picture: b.picture });
            let raggae = null;
            if (out.changed) {
                await rescanOf(libraryService);
                try {
                    const r = await fetchImpl(`${raggaeUrl}/v1/music/tracks/refresh`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json', 'X-Raggae-Project': 'vault-music' },
                        body: JSON.stringify({ paths: [file] }),
                        signal: AbortSignal.timeout(30000),
                    });
                    raggae = r.ok ? 'refreshed' : `HTTP ${r.status}`;
                } catch (err) {
                    raggae = `not reached: ${err.message}`;      // its daily pass reads the new tags anyway
                }
            }
            const now = libraryService.tracks.find(t => t.filePath === file) || track;
            res.json({ trackId: now.id, changed: out.changed, raggae, ...(await tagEditor.read(file)) });
        } catch (err) {
            res.status(500).json({ error: err.message });
        }
    });

    return router;
}

module.exports = { createTagsRouter };
