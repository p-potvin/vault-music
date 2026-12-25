/**
 * GET /api/v1/taste and /api/v1/taste/pages/:page: vault-raggae's taste profile and lists relayed (plan
 * PLAN-20261201-MUSIC-TASTE steps 7-8, Tue 01 Dec 2026).
 */
const assert = require('assert');
const express = require('express');
const { createTasteRouter } = require('../src/routes/taste');

async function serve(router) {
    const app = express();
    app.use('/api/v1', router);
    return new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
}

(async () => {
    const asked = [];
    const okFetch = async (url) => { asked.push(url); return { ok: true, status: 200, json: async () => ({ page: 'for_you', items: [{ vw_id: 'S1' }] }) }; };
    let s = await serve(createTasteRouter({ fetchImpl: okFetch, raggaeUrl: 'http://gw', remote: false }));
    let base = `http://127.0.0.1:${s.address().port}/api/v1/taste`;
    let r = await fetch(`${base}/pages/for_you?limit=500`);
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual((await r.json()).items, [{ vw_id: 'S1' }]);
    assert.strictEqual(asked[0], 'http://gw/v1/taste/default/page/for_you?limit=200', 'limit capped at 200');
    r = await fetch(`${base}/pages/everything`);
    assert.strictEqual(r.status, 404, 'unknown page');
    r = await fetch(base);
    assert.strictEqual(asked[1], 'http://gw/v1/taste/default');
    r = await fetch(`${base}/not-for-me`);
    assert.strictEqual(r.status, 200);
    assert.strictEqual(asked[2], 'http://gw/v1/history/not-for-me', 'Not for me marks from the history');
    r = await fetch(`${base}/pages/discover/view`);
    assert.strictEqual(r.status, 200);
    assert.strictEqual(asked[3], 'http://gw/v1/taste/default/pages/discover/view', 'one visit: 5 drawn sections');
    r = await fetch(`${base}/pages/new_releases/sections`);
    assert.strictEqual(asked[4], 'http://gw/v1/taste/default/pages/new_releases', 'the whole build');
    r = await fetch(`${base}/pages/discover/everything`);
    assert.strictEqual(r.status, 404, 'unknown part');
    await fetch(`${base}/pages/discover/view?songs=true`);
    assert.strictEqual(asked[5], 'http://gw/v1/taste/default/pages/discover/view?songs=true', 'song rows for an app that asks');
    assert.strictEqual(asked.length, 6, 'an unknown part asks nothing');
    s.close();

    s = await serve(createTasteRouter({ fetchImpl: okFetch, raggaeUrl: 'http://gw', remote: true }));
    r = await fetch(`http://127.0.0.1:${s.address().port}/api/v1/taste/pages/for_you/view`);
    assert.deepStrictEqual(await r.json(), { page: 'for_you', sections: [], remote: true }, 'a remote library has no sections');
    s.close();

    s = await serve(createTasteRouter({ fetchImpl: async () => { throw new Error('ECONNREFUSED'); }, remote: false }));
    base = `http://127.0.0.1:${s.address().port}/api/v1/taste`;
    r = await fetch(`${base}/pages/discover`);
    assert.strictEqual(r.status, 503, 'gateway down: 503');
    s.close();
    console.log('✓ taste relay: lists, sections (view / whole build) and profile passed on from the gateway; unknown page 404; 503 when it is down');
    console.log('\nALL TASTE RELAY TESTS PASSED');
})().catch((err) => { console.error(err); process.exit(1); });
