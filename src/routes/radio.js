const express = require('express');
const { tailnetOnly } = require('../middleware/tailnet-only');

/**
 * GET /api/v1/radio/:vwId?k=50  the songs that follow one (src/services/radio.js): nearest in sound, nudged by the
 *   taste profile, without what was turned down. { seed, taste, tracks: [{ vw_id, score, sound }], left_out }
 *   404: that song has no sound vector yet. Loopback / tailnet only.
 */
function createRadioRouter({ radio }) {
    const router = express.Router();
    router.get('/radio/:vwId', tailnetOnly, async (req, res) => {
        const vwId = String(req.params.vwId || '');
        if (!/^[0-9A-Za-z]{8,40}$/.test(vwId)) return res.status(400).json({ error: 'vwId: a song id' });
        const k = Math.max(1, Math.min(100, parseInt(req.query.k, 10) || 50));
        try {
            return res.json(await radio.from(vwId, k));
        } catch (err) {
            if (err.status === 404) return res.status(404).json({ error: 'no sound vector for this song yet' });
            return res.status(503).json({ error: `vault-raggae did not answer: ${err.message}` });
        }
    });
    return router;
}

module.exports = { createRadioRouter };
