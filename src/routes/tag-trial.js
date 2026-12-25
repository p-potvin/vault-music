const express = require('express');
const config = require('../config');
const { tailnetOnly } = require('../middleware/tailnet-only');

/**
 * The tag trial (Tools > Tag Trial): vault-raggae proposes precise tags for about 100 songs, a person marks them right or
 * wrong. vault-raggae keeps the marks and takes them from this PC only. The gate is that of a tag edit: loopback /
 * tailnet, and never another device's library.
 *
 *   GET /api/v1/tag-trial              the songs, their tags and marks; { trial: null } when there is no trial (or the
 *                                      gateway has no such route yet): the screen is hidden then
 *   GET /api/v1/tag-trial/vocabulary   the tags that exist, for "+ Missing"
 *   PUT /api/v1/tag-trial/:vwId        { tag | text, verdict } and / or { done }: the song as it is then
 */
function createTagTrialRouter({ fetchImpl = globalThis.fetch, raggaeUrl = config.RAGGAE_URL, remote = config.LIBRARY_MODE === 'remote' } = {}) {
    const router = express.Router();
    const ask = async (res, route, { method = 'GET', body = null, none = null } = {}) => {
        try {
            const r = await fetchImpl(`${raggaeUrl}/v1/music/tags/${route}`, { method, signal: AbortSignal.timeout(20000),
                headers: { 'X-Raggae-Project': 'vault-music', ...(body ? { 'Content-Type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
            const out = await r.json().catch(() => ({}));
            if (r.ok) return res.json(out);
            if (r.status === 404 && none) return res.json(none);
            const d = out.detail;
            return res.status([400, 404].includes(r.status) ? r.status : 502).json({ error: (d && d.message) || (typeof d === 'string' ? d : `vault-raggae: HTTP ${r.status}`) });
        } catch (err) {
            return res.status(503).json({ error: `vault-raggae did not answer: ${err.message}` });
        }
    };
    const NONE = { trial: null, songs: [] };
    router.get('/tag-trial', tailnetOnly, (req, res) => (remote ? res.json(NONE) : ask(res, 'trial', { none: NONE })));
    router.get('/tag-trial/vocabulary', tailnetOnly, (req, res) => ask(res, 'vocabulary', { none: { groups: [], tags: [] } }));
    router.put('/tag-trial/:vwId', tailnetOnly, (req, res) => {
        if (remote) return res.status(409).json({ error: "this library is another device's: mark on the PC that holds it" });
        const id = String(req.params.vwId || '');
        if (!/^[0-9A-Za-z]{10,40}$/.test(id)) return res.status(400).json({ error: 'vwId: a song id' });
        const b = req.body || {};
        const body = {};
        if (typeof b.tag === 'string' || typeof b.text === 'string') {
            if (![null, 'right', 'wrong', 'missing'].includes(b.verdict)) return res.status(400).json({ error: 'verdict: right, wrong, missing or null' });
            if (typeof b.tag === 'string') body.tag = b.tag; else body.text = b.text.trim().slice(0, 80);
            body.verdict = b.verdict;
        }
        if (typeof b.done === 'boolean') body.done = b.done;
        if (!Object.keys(body).length) return res.status(400).json({ error: 'a mark, or done' });
        return ask(res, `trial/${id}`, { method: 'PUT', body });
    });
    return router;
}

module.exports = { createTagTrialRouter };
