const express = require('express');
const { tailnetOnly } = require('../middleware/tailnet-only');
const { KINDS, STATES } = require('../services/reviews');

const OLD = { done: 'keep', wrong: 'change' };        // the lists an app from before 0.41.0 asks for

/**
 * Manual Reviews (src/services/reviews.js). Loopback / tailnet only: the findings carry file paths.
 *
 *   GET  /api/v1/reviews?kind=&state=open|change|keep&limit=50&offset=0&songs=<id,id: only what is about these songs>
 *        { kinds: [{ kind, label, about, answers: [{ key, label, says, on? }], count }], states, left, total, items }
 *   POST /api/v1/reviews  { ids: [..], answer: one of the kind's, or null to ask again }      { marked }
 *
 * `appLibrary`: whose songs are asked about; without it, all of the reports' findings.
 */
function createReviewsRouter({ reviews, appLibrary = null }) {
    const router = express.Router();
    router.get('/reviews', tailnetOnly, async (req, res) => {
        const state = OLD[req.query.state] || (STATES.includes(req.query.state) ? req.query.state : 'open');
        const kind = Object.hasOwn(KINDS, String(req.query.kind || '')) ? String(req.query.kind) : null;
        const songs = req.query.songs ? new Set(String(req.query.songs).split(',').slice(0, 400)) : null;
        try {
            res.json(await reviews.list({ state, kind, songs, limit: Math.max(1, Math.min(200, parseInt(req.query.limit, 10) || 50)), offset: Math.max(0, parseInt(req.query.offset, 10) || 0) },
                appLibrary ? await appLibrary.forReviews(req) : null));
        } catch (err) {
            console.error(`[reviews] ${err.stack}`);
            res.status(500).json({ error: 'the reviews could not be read' });
        }
    });
    router.post('/reviews', tailnetOnly, async (req, res) => {
        const { ids, answer, state } = req.body || {};
        if (!Array.isArray(ids) || !ids.length || ids.length > 1000) return res.status(400).json({ error: 'ids: 1 to 1000 findings' });
        // Right and Wrong meant other things from one kind to the next: not taken any more
        if (answer === undefined && state !== undefined) return res.status(409).json({ error: 'the answers have changed: update the app, or use the web app' });
        if (answer !== null && typeof answer !== 'string') return res.status(400).json({ error: 'answer: one of the kind\'s answers, or null' });
        const library = appLibrary ? await appLibrary.forReviews(req).catch(() => null) : null;
        try { return res.json({ marked: reviews.mark(ids.map(String), answer, library) }); } catch (err) { return res.status(400).json({ error: err.message }); }
    });
    return router;
}

module.exports = { createReviewsRouter };
