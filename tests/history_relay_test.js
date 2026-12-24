/**
 * POST /api/v1/history: events passed on to vault-raggae's gateway; 503 (the client keeps its queue) when it is down.
 * (vault-raggae PLAN-20261201-MUSIC-TASTE step 5, Tue 01 Dec 2026)
 */
const assert = require('assert');
const express = require('express');
const { createHistoryRouter } = require('../src/routes/history');

async function serve(router) {
    const app = express();
    app.use(express.json());
    app.use('/api/v1', router);
    return new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
}

(async () => {
    const sent = [];
    const okFetch = async (url, opts) => { sent.push([url, JSON.parse(opts.body)]); return { ok: true, json: async () => ({ stored: 1, duplicates: 0, refused: 0 }) }; };
    let s = await serve(createHistoryRouter({ fetchImpl: okFetch, raggaeUrl: 'http://gw', remote: false }));
    let base = `http://127.0.0.1:${s.address().port}/api/v1/history`;
    const ev = { at: '2026-12-01T05:41:00Z', kind: 'play', vw_id: 'S1', source: 'vault-music-desktop' };
    let r = await fetch(base, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ events: [ev] }) });
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual(await r.json(), { stored: 1, duplicates: 0, refused: 0 });
    assert.strictEqual(sent[0][0], 'http://gw/v1/history/events');
    assert.deepStrictEqual(sent[0][1], { events: [ev] });
    // the iOS app's events: the store refuses its source, so they go as a phone's (Thu 24 Dec 2026)
    const phone = { at: '2026-12-24T05:41:00Z', kind: 'skip', vw_id: 'S1', context: 'for_you', device: 'ios', source: 'vault-music-ios' };
    await fetch(base, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ events: [phone] }) });
    assert.deepStrictEqual(sent[1][1].events, [{ ...phone, device: 'phone', source: 'vault-music-web' }]);
    // where a song was played from: skips count in the taste profile in generated content only
    const { contextOf } = require('../desktop/renderer/js/history-event');
    for (const [key, want] of [['gen:radio:S1', 'generated'], ['taste:discover:x', 'discover'], ['for_you', 'for_you'], ['find', 'search'],
        ['search', 'search'], ['queue', 'other'], ['pl:1', 'playlist'], ['favorites', 'playlist'], ['all', 'library']]) assert.strictEqual(contextOf(key), want, key);
    r = await fetch(base, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ events: [] }) });
    assert.strictEqual(r.status, 400, 'an empty batch is refused');
    s.close();

    s = await serve(createHistoryRouter({ fetchImpl: async () => { throw new Error('ECONNREFUSED'); }, remote: false }));
    base = `http://127.0.0.1:${s.address().port}/api/v1/history`;
    r = await fetch(base, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ events: [ev] }) });
    assert.strictEqual(r.status, 503, 'gateway down: 503, the client keeps its queue');
    s.close();
    console.log('✓ history relay: events passed on to the gateway; 503 when it is down');
    console.log('\nALL HISTORY RELAY TESTS PASSED');
})().catch((err) => { console.error(err); process.exit(1); });
