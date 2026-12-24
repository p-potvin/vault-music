const express = require('express');
const fs = require('fs');
const path = require('path');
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
/**
 * The events as the gateway's store takes them. It refuses a source it does not list, and the iOS app's
 * (`vault-music-ios`, `device: ios`) is not on that list: every play, skip and Not for me from the phone was dropped.
 * They are stored as the web app's from a phone, the two values the store has for that.
 */
const forStore = (e) => (e && e.source === 'vault-music-ios' ? { ...e, source: 'vault-music-web', device: 'phone' } : e);

function createHistoryRouter({ fetchImpl = globalThis.fetch, raggaeUrl = config.RAGGAE_URL, remote = config.LIBRARY_MODE === 'remote', localPath = config.LOCAL_HISTORY_PATH, marks = null } = {}) {
    const router = express.Router();

    router.post('/history', tailnetOnly, async (req, res) => {
        const events = req.body && req.body.events;
        if (!Array.isArray(events) || !events.length) return res.status(400).json({ error: 'events: a non-empty list' });
        if (remote) {
            // remote library: this device's own history, kept here; Clopeux-Desktop's history and taste never see it
            try {
                fs.mkdirSync(path.dirname(localPath), { recursive: true });
                fs.appendFileSync(localPath, events.map(e => JSON.stringify(e)).join('\n') + '\n');
                return res.json({ recorded: events.length, local: true });
            } catch (err) {
                return res.status(500).json({ error: err.message });
            }
        }
        try {
            const r = await fetchImpl(`${raggaeUrl}/v1/history/events`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-Raggae-Project': 'vault-music' },
                body: JSON.stringify({ events: events.map(forStore) }),
                signal: AbortSignal.timeout(20000),
            });
            const out = await r.json().catch(() => ({}));
            if (out && out.refused) console.warn(`[history] vault-raggae refused ${out.refused} of ${events.length} event(s)`);
            if (r.ok && marks) marks.note(events);           // a mark or a skip counts in the next radio
            res.status(r.ok ? 200 : 502).json(out);
        } catch (err) {
            // the client keeps its queue and sends again later
            res.status(503).json({ error: `vault-raggae did not answer: ${err.message}` });
        }
    });

    return router;
}

module.exports = { createHistoryRouter, forStore };
