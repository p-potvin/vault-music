const express = require('express');
const config = require('../config');
const { tailnetOnly } = require('../middleware/tailnet-only');

/**
 * The desktop sidebar's search (operator, Thu 03 Dec 2026): the library's words are matched in the app; meaning and
 * the whole catalog are vault-raggae's, relayed here. Loopback / tailnet only.
 *
 *   GET /api/v1/search/catalog?q=&mode=words|meaning|hybrid&limit=40&year_min=&year_max=&genre=
 *        the music reference (MusicBrainz releases): /v1/catalog/search?category=music, mode fts | semantic | hybrid.
 *        With no q but a filter (phase 7: `cat: y:2002 g:rock`): /v1/catalog/browse, most voted first, no model.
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
        const filters = {};
        for (const k of ['year_min', 'year_max']) {
            const v = parseInt(req.query[k], 10);
            if (Number.isFinite(v)) filters[k] = String(v);
        }
        if (String(req.query.genre || '').trim()) filters.genre = String(req.query.genre).trim().slice(0, 100);
        if (!q && !Object.keys(filters).length) return res.status(400).json({ error: 'q: the words to look for (or a filter: year_min, year_max, genre)' });
        const mode = MODES[req.query.mode] || 'fts';
        const limit = Math.max(1, Math.min(100, parseInt(req.query.limit, 10) || 40));
        if (!q) {
            // filters only: no words, no model (the plan's zero-inference bypass)
            const qs = new URLSearchParams({ category: 'music', sort: 'votes', limit: String(limit), ...filters });
            return relay(res, `${raggaeUrl}/v1/catalog/browse?${qs}`, 60000);
        }
        const qs = new URLSearchParams({ q, category: 'music', mode, limit: String(limit), ...filters });
        return relay(res, `${raggaeUrl}/v1/catalog/search?${qs}`, 60000);
    });

    // the sound model starts on demand (up to ~40 s the first time)
    router.get('/search/songs', tailnetOnly, (req, res) => {
        const q = String(req.query.q || '').trim();
        if (!q) return res.status(400).json({ error: 'q: the words to look for' });
        const k = Math.max(1, Math.min(200, parseInt(req.query.k, 10) || 60));
        return relay(res, `${raggaeUrl}/v1/songs/search?${new URLSearchParams({ q, k: String(k) })}`, 120000);
    });

    // phase 7 step 3, `l:`: library songs whose stored lyrics hold the words (or, exact, the phrase)
    router.get('/search/lyrics', tailnetOnly, (req, res) => {
        const q = String(req.query.q || '').trim();
        if (!q) return res.status(400).json({ error: 'q: the words to look for' });
        const qs = new URLSearchParams({ q: q.slice(0, 200), exact: req.query.exact === '1' || req.query.exact === 'true' ? 'true' : 'false', limit: '5000' });
        return relay(res, `${raggaeUrl}/v1/music/lyrics/find?${qs}`, 30000);
    });

    // phase 7 step 3, `like:`: the library songs nearest one in sound (its stored CLaMP 3 vector; no model to start)
    router.get('/search/similar/:vwId', tailnetOnly, (req, res) => {
        const vwId = String(req.params.vwId || '');
        if (!/^[0-9A-Za-z]{8,40}$/.test(vwId)) return res.status(400).json({ error: 'vwId: a song id' });
        const k = Math.max(1, Math.min(200, parseInt(req.query.k, 10) || 100));
        return relay(res, `${raggaeUrl}/v1/songs/${vwId}/similar?k=${k}`, 30000);
    });

    return router;
}

module.exports = { createSearchRouter, MODES };
