const express = require('express');
const config = require('../config');
const { tailnetOnly } = require('../middleware/tailnet-only');

/**
 * The music pages built on the taste profile (vault-raggae docs/PLAN-20261201-MUSIC-TASTE.md, steps 7-8): For You,
 * Discover and New Releases, read from vault-raggae's gateway on this PC (app/music/taste.py there). Loopback /
 * tailnet only, like the history they come from.
 *
 *   GET /api/v1/taste                        the profile: clusters, anti-taste per genre / decade / language
 *   GET /api/v1/taste/pages/:page?limit=40   for_you | discover | new_releases
 *   GET /api/v1/taste/not-for-me             the active Not for me marks and the library songs they hide from
 *                                            generated content ({ marks, library_hidden: { vw_id: [targets] } });
 *                                            marks are set and lifted as history events (not_for_me / _clear)
 */
const PAGES = new Set(['for_you', 'discover', 'new_releases']);

function createTasteRouter({ fetchImpl = globalThis.fetch, raggaeUrl = config.RAGGAE_URL, profile = 'default', remote = config.LIBRARY_MODE === 'remote' } = {}) {
    const router = express.Router();

    if (remote) {
        // remote library: Clopeux-Desktop's taste profile is its own; this device has none (yet)
        router.get('/taste', tailnetOnly, (req, res) => res.json({ profile: null, remote: true }));
        router.get('/taste/not-for-me', tailnetOnly, (req, res) => res.json({ marks: [], library_hidden: {}, remote: true }));
        router.get('/taste/pages/:page', tailnetOnly, (req, res) => {
            if (!PAGES.has(String(req.params.page || ''))) return res.status(404).json({ error: 'page: for_you, discover or new_releases' });
            res.json({ page: req.params.page, items: [], remote: true });
        });
        return router;
    }

    const relay = async (res, url) => {
        try {
            const r = await fetchImpl(url, {
                headers: { 'X-Raggae-Project': 'vault-music' },
                signal: AbortSignal.timeout(90000),           // New Releases reads the reference cold in ~20 s
            });
            const out = await r.json().catch(() => ({}));
            res.status(r.ok ? 200 : (r.status === 404 ? 404 : 502)).json(out);
        } catch (err) {
            res.status(503).json({ error: `vault-raggae did not answer: ${err.message}` });
        }
    };

    router.get('/taste', tailnetOnly, (req, res) => relay(res, `${raggaeUrl}/v1/taste/${profile}`));

    router.get('/taste/not-for-me', tailnetOnly, (req, res) => relay(res, `${raggaeUrl}/v1/history/not-for-me`));

    router.get('/taste/pages/:page', tailnetOnly, (req, res) => {
        const page = String(req.params.page || '');
        if (!PAGES.has(page)) return res.status(404).json({ error: 'page: for_you, discover or new_releases' });
        const limit = Math.max(1, Math.min(200, parseInt(req.query.limit, 10) || 40));
        return relay(res, `${raggaeUrl}/v1/taste/${profile}/page/${page}?limit=${limit}`);
    });

    return router;
}

module.exports = { createTasteRouter, PAGES };
