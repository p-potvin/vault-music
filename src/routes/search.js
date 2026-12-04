const express = require('express');
const config = require('../config');
const { tailnetOnly } = require('../middleware/tailnet-only');

/**
 * The desktop sidebar's search (operator, Thu 03 Dec 2026): the library's words are matched in the app; meaning and
 * the whole catalog are vault-raggae's, relayed here. Loopback / tailnet only.
 *
 *   GET /api/v1/search/catalog?q=&mode=words|meaning|hybrid&limit=40
 *        the music reference (MusicBrainz releases): /v1/catalog/search?category=music, mode fts | semantic | hybrid
 *   GET /api/v1/search/songs?q=&k=60
 *        library songs whose sound is nearest the words (CLaMP 3, /v1/songs/search): { hits: [{ vw_id, path, score }] }
 */
const MODES = { words: 'fts', meaning: 'semantic', hybrid: 'hybrid' };

function createSearchRouter({ fetchImpl = globalThis.fetch, raggaeUrl = config.RAGGAE_URL } = {}) {
    const router = express.Router();

    const relay = async (res, url, timeout) => {
        try {
            const r = await fetchImpl(url, { headers: { 'X-Raggae-Project': 'vault-music' }, signal: AbortSignal.timeout(timeout) });
            const out = await r.json().catch(() => ({}));
            res.status(r.ok ? 200 : (r.status === 503 ? 503 : 502)).json(out);
        } catch (err) {
            res.status(503).json({ error: `vault-raggae did not answer: ${err.message}` });
        }
    };

    router.get('/search/catalog', tailnetOnly, (req, res) => {
        const q = String(req.query.q || '').trim();
        if (!q) return res.status(400).json({ error: 'q: the words to look for' });
        const mode = MODES[req.query.mode] || 'fts';
        const limit = Math.max(1, Math.min(100, parseInt(req.query.limit, 10) || 40));
        const qs = new URLSearchParams({ q, category: 'music', mode, limit: String(limit) });
        return relay(res, `${raggaeUrl}/v1/catalog/search?${qs}`, 60000);
    });

    // the sound model starts on demand (up to ~40 s the first time)
    router.get('/search/songs', tailnetOnly, (req, res) => {
        const q = String(req.query.q || '').trim();
        if (!q) return res.status(400).json({ error: 'q: the words to look for' });
        const k = Math.max(1, Math.min(200, parseInt(req.query.k, 10) || 60));
        return relay(res, `${raggaeUrl}/v1/songs/search?${new URLSearchParams({ q, k: String(k) })}`, 120000);
    });

    return router;
}

module.exports = { createSearchRouter, MODES };
