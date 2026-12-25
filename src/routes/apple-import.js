const express = require('express');
const { rateLimit } = require('express-rate-limit');
const { tailnetOnly } = require('../middleware/tailnet-only');

/**
 * Import from Apple Music (src/services/people.js): a device sends the library of the Apple Music app on it. Nothing is
 * downloaded, no Apple account or password is involved. Every route is about the calling device (`x-device-id`).
 *
 *   GET    /api/v1/apple-import                    { role, import: summary | null, playlists, stats }
 *   POST   /api/v1/apple-import                    { source, songs: n, playlists: n, separate? } -> { id, chunk, next }
 *   PUT    /api/v1/apple-import/:id/:kind/:from    kind songs | playlists: { items: [...] } -> { next }: where to go on
 *   POST   /api/v1/apple-import/:id/finish         the summary; 409 with `next` while parts are missing
 *   DELETE /api/v1/apple-import                    takes this device's import back
 */
function createAppleImportRouter({ people }) {
    const router = express.Router();
    router.use('/apple-import', tailnetOnly, rateLimit({ windowMs: 60 * 1000, limit: 600, standardHeaders: 'draft-7', legacyHeaders: false }));
    const guard = (fn) => (req, res) => {
        try { return res.json(fn(req)); } catch (err) {
            if (!err.status) console.warn(`[apple-import] ${err.message}`);
            return res.status(err.status || 500).json({ error: err.message, ...(err.progress ? { next: err.progress.next } : {}) });
        }
    };
    router.get('/apple-import', guard((req) => {
        const { role, person } = people.whois(req);
        return { role, import: person ? people.summary(person) : null, playlists: person ? people.playlists(person) : [], stats: person ? people.stats(person) : [] };
    }));
    router.post('/apple-import', guard(req => people.begin(req, req.body || {})));
    router.put('/apple-import/:id/:kind/:from', guard(req => people.part(req, req.params.id, req.params.kind, Number(req.params.from), (req.body || {}).items)));
    router.post('/apple-import/:id/finish', guard(req => people.finish(req, req.params.id)));
    router.delete('/apple-import', guard(req => ({ removed: people.forget(req) })));
    return router;
}

module.exports = { createAppleImportRouter };
