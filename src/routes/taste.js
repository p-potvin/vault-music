const express = require('express');
const config = require('../config');
const { tailnetOnly } = require('../middleware/tailnet-only');

/**
 * The music pages built on the taste profile (vault-raggae docs/PLAN-20261201-MUSIC-TASTE.md, steps 7-8): For You,
 * Discover and New Releases, read from vault-raggae's gateway on this PC (app/music/taste.py there). Loopback /
 * tailnet only, like the history they come from.
 *
 *   GET /api/v1/taste                        the profile: clusters, anti-taste per genre / decade / language
 *   GET /api/v1/taste/pages/:page?limit=40   for_you | discover | new_releases (the old ranked list)
 *   GET /api/v1/taste/pages/:page/view       one visit: 5 of the page's built sections, 8 items each (Listen Now rows)
 *   GET /api/v1/taste/pages/:page/sections   the page's whole build: every section with all its items ("See all")
 *        both: ?songs=true adds the rows of songs (sections with kind "songs")
 *   GET /api/v1/taste/not-for-me             the active Not for me marks and the library songs they hide from
 *                                            generated content ({ marks, library_hidden: { vw_id: [targets] } });
 *                                            marks are set and lifted as history events (not_for_me / _clear)
 */
const PAGES = new Set(['for_you', 'discover', 'new_releases']);
const PARTS = new Set(['view', 'sections']);

function createTasteRouter({ fetchImpl = globalThis.fetch, raggaeUrl = config.RAGGAE_URL, profile = 'default', remote = config.LIBRARY_MODE === 'remote', marks = null, groupTaste = null, people = null } = {}) {
    const router = express.Router();

    if (remote) {
        // remote library: Clopeux-Desktop's taste profile is its own; this device has none (yet)
        router.get('/taste', tailnetOnly, (req, res) => res.json({ profile: null, remote: true }));
        router.get('/taste/not-for-me', tailnetOnly, (req, res) => res.json({ marks: [], library_hidden: {}, remote: true }));
        router.get('/taste/pages/:page', tailnetOnly, (req, res) => {
            if (!PAGES.has(String(req.params.page || ''))) return res.status(404).json({ error: 'page: for_you, discover or new_releases' });
            res.json({ page: req.params.page, items: [], remote: true });
        });
        router.get('/taste/pages/:page/:part', tailnetOnly, (req, res) => {
            if (!PAGES.has(String(req.params.page || '')) || !PARTS.has(req.params.part)) return res.status(404).json({ error: 'page: for_you, discover or new_releases; then view or sections' });
            res.json({ page: req.params.page, sections: [], remote: true });
        });
        return router;
    }

    // someone else's device gets the pages of their own profile, and nothing of the owner's; none until vault-raggae
    // has their import (an unknown profile would be built from the owner's history by a gateway before contract D)
    if (people) router.use(['/taste'], tailnetOnly, async (req, res, next) => {
        const p = people.other(req);
        if (!p) return next();
        const m = /^\/pages\/([a-z_]+)(?:\/(view|sections))?\/?$/.exec(req.path);
        const empty = req.path.startsWith('/not-for-me') ? { marks: [], library_hidden: {} } : m ? { page: m[1], items: [], sections: [], person: true } : { profile: null, person: true };
        if (p.taste !== 'live' || (m && !PAGES.has(m[1])) || (m && !m[2])) return res.json(empty);
        const songs = req.query.songs === 'true' ? '?songs=true' : '';
        const route = req.path.startsWith('/not-for-me') ? `/v1/history/not-for-me?profile=${p.id}` : m ? `/v1/taste/${p.id}/pages/${m[1]}${m[2] === 'view' ? '/view' : ''}${songs}` : `/v1/taste/${p.id}`;
        try {
            const r = await fetchImpl(`${raggaeUrl}${route}`, { headers: { 'X-Raggae-Project': 'vault-music' }, signal: AbortSignal.timeout(90000) });
            return res.json(r.ok ? await r.json() : empty);
        } catch (_) { return res.json(empty); }
    });

    const relay = async (res, url, shape = null) => {
        try {
            const r = await fetchImpl(url, {
                headers: { 'X-Raggae-Project': 'vault-music' },
                signal: AbortSignal.timeout(90000),           // New Releases reads the reference cold in ~20 s
            });
            let out = await r.json().catch(() => ({}));
            if (r.ok && shape) out = await shape(out);
            res.status(r.ok ? 200 : (r.status === 404 ? 404 : 502)).json(out);
        } catch (err) {
            res.status(503).json({ error: `vault-raggae did not answer: ${err.message}` });
        }
    };

    // Not for me marks and skips made since the page was built (taste-marks.js)
    const shape = async (out) => { if (!marks) return out; await marks.get(); return marks.page(out); };

    router.get('/taste', tailnetOnly, (req, res) => relay(res, `${raggaeUrl}/v1/taste/${profile}`));

    router.get('/taste/not-for-me', tailnetOnly, (req, res) => relay(res, `${raggaeUrl}/v1/history/not-for-me`));

    router.get('/taste/pages/:page', tailnetOnly, (req, res) => {
        const page = String(req.params.page || '');
        if (!PAGES.has(page)) return res.status(404).json({ error: 'page: for_you, discover or new_releases' });
        const limit = Math.max(1, Math.min(200, parseInt(req.query.limit, 10) || 40));
        return relay(res, `${raggaeUrl}/v1/taste/${profile}/page/${page}?limit=${limit}`, shape);
    });

    // the sections the gateway builds (vault-raggae app/music/sections.py; operator, Wed 09 Dec 2026: the pages as
    // Listen Now rows). A page not built yet answers 404 from the gateway, passed on.
    router.get('/taste/pages/:page/:part', tailnetOnly, (req, res) => {
        const page = String(req.params.page || '');
        const part = String(req.params.part || '');
        if (!PAGES.has(page) || !PARTS.has(part)) return res.status(404).json({ error: 'page: for_you, discover or new_releases; then view or sections' });
        // rows of songs only for an app that says it can draw them: an older one would make one-song albums of them
        const songs = req.query.songs === 'true' ? '?songs=true' : '';
        return relay(res, `${raggaeUrl}/v1/taste/${profile}/pages/${page}${part === 'view' ? '/view' : ''}${songs}`,
            // new releases: what the other apps' shared taste says of them too (group-taste.js)
            async (out) => { const seen = await shape(out); return page === 'new_releases' && groupTaste ? groupTaste.page(seen) : seen; });
    });

    return router;
}

module.exports = { createTasteRouter, PAGES };
