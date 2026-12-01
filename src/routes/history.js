const express = require('express');
const config = require('../config');
const { tailnetOnly } = require('../middleware/tailnet-only');

/**
 * Listening history (vault-raggae docs/PLAN-20261201-MUSIC-TASTE.md, step 5): the desktop app and the web UI send
 * their events here; they are passed on to vault-raggae's gateway on this PC (POST /v1/history/events), which keeps
 * only the fields it lists (no names, paths or addresses) and the per-day rollups. Loopback / tailnet only.
 *
 *   POST /api/v1/history   { events: [ { at, kind, vw_id, listened_s, length_s, context, shuffle, repeat, device,
 *                                       session, source }, ... ] }
 */
function createHistoryRouter({ fetchImpl = globalThis.fetch, raggaeUrl = config.RAGGAE_URL } = {}) {
    const router = express.Router();

    router.post('/history', tailnetOnly, async (req, res) => {
        const events = req.body && req.body.events;
        if (!Array.isArray(events) || !events.length) return res.status(400).json({ error: 'events: a non-empty list' });
        try {
            const r = await fetchImpl(`${raggaeUrl}/v1/history/events`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-Raggae-Project': 'vault-music' },
                body: JSON.stringify({ events }),
                signal: AbortSignal.timeout(20000),
            });
            const out = await r.json().catch(() => ({}));
            res.status(r.ok ? 200 : 502).json(out);
        } catch (err) {
            // the client keeps its queue and sends again later
            res.status(503).json({ error: `vault-raggae did not answer: ${err.message}` });
        }
    });

    return router;
}

module.exports = { createHistoryRouter };
