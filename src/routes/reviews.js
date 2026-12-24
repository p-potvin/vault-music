const express = require('express');
const { tailnetOnly } = require('../middleware/tailnet-only');

/**
 * Manual Reviews (src/services/reviews.js). Loopback / tailnet only: the findings carry file paths.
 *
 *   GET  /api/v1/reviews?kind=&state=open|done|wrong&limit=50&offset=0   { kinds: [{ kind, label, count }], total, items }
 *   POST /api/v1/reviews  { ids: [..], state: done | wrong | open }      { marked }
 */
function createReviewsRouter({ reviews }) {
    const router = express.Router();
    router.get('/reviews', tailnetOnly, (req, res) => {
        const state = ['open', 'done', 'wrong'].includes(req.query.state) ? req.query.state : 'open';
        res.json(reviews.list({ state, kind: req.query.kind ? String(req.query.kind) : null,
            limit: Math.max(1, Math.min(200, parseInt(req.query.limit, 10) || 50)), offset: Math.max(0, parseInt(req.query.offset, 10) || 0) }));
    });
    router.post('/reviews', tailnetOnly, (req, res) => {
        const { ids, state } = req.body || {};
        if (!Array.isArray(ids) || !ids.length || ids.length > 1000) return res.status(400).json({ error: 'ids: 1 to 1000 findings' });
        try { return res.json({ marked: reviews.mark(ids.map(String), state) }); } catch (err) { return res.status(400).json({ error: err.message }); }
    });
    return router;
}

module.exports = { createReviewsRouter };
