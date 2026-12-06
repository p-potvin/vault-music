/**
 * GET /api/v1/search/catalog and /api/v1/search/songs: the sidebar search's catalog and meaning legs relayed to
 * vault-raggae (Thu 03 Dec 2026).
 */
const assert = require('assert');
const express = require('express');
const { createSearchRouter } = require('../src/routes/search');

async function serve(router) {
    const app = express();
    app.use('/api/v1', router);
    return new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
}

(async () => {
    const asked = [];
    const okFetch = async (url) => { asked.push(url); return { ok: true, status: 200, json: async () => ({ results: [{ title: 'T' }] }) }; };
    let s = await serve(createSearchRouter({ fetchImpl: okFetch, raggaeUrl: 'http://gw' }));
    let base = `http://127.0.0.1:${s.address().port}/api/v1/search`;
    let r = await fetch(`${base}/catalog?q=sad%20piano&mode=hybrid&limit=500`);
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual((await r.json()).results, [{ title: 'T' }]);
    assert.strictEqual(asked[0], 'http://gw/v1/catalog/search?q=sad+piano&category=music&mode=hybrid&limit=100', 'hybrid, music only, limit capped');
    await fetch(`${base}/catalog?q=x&mode=meaning`);
    assert.ok(asked[1].includes('mode=semantic'), 'meaning is the semantic leg');
    await fetch(`${base}/catalog?q=x&mode=bogus`);
    assert.ok(asked[2].includes('mode=fts'), 'anything else is words');
    r = await fetch(`${base}/catalog?q=`);
    assert.strictEqual(r.status, 400, 'no words: 400');
    await fetch(`${base}/songs?q=rainy%20night`);
    assert.strictEqual(asked[3], 'http://gw/v1/songs/search?q=rainy+night&k=60');
    // phase 7 filters: passed on with words; with no words, a browse (no model)
    await fetch(`${base}/catalog?q=discovery&year_min=2001&year_max=2001&genre=house&limit=10`);
    assert.strictEqual(asked[4], 'http://gw/v1/catalog/search?q=discovery&category=music&mode=fts&limit=10&year_min=2001&year_max=2001&genre=house');
    r = await fetch(`${base}/catalog?year_min=abc&genre=rock`);
    assert.strictEqual(r.status, 200);
    assert.strictEqual(asked[5], 'http://gw/v1/catalog/browse?category=music&sort=votes&limit=40&genre=rock', 'filters only: browse, a bad year dropped');
    // step 3: lyrics and like:
    await fetch(`${base}/lyrics?q=cold%20night&exact=1`);
    assert.strictEqual(asked[6], 'http://gw/v1/music/lyrics/find?q=cold+night&exact=true&limit=5000');
    assert.strictEqual((await fetch(`${base}/lyrics?q=`)).status, 400);
    await fetch(`${base}/similar/01M95HXH23EYG9HMD573TJ66ZT?k=500`);
    assert.strictEqual(asked[7], 'http://gw/v1/songs/01M95HXH23EYG9HMD573TJ66ZT/similar?k=200');
    assert.strictEqual((await fetch(`${base}/similar/..%2Fadmin`)).status, 400, 'only a song id goes into the path');
    s.close();

    s = await serve(createSearchRouter({ fetchImpl: async () => { throw new Error('ECONNREFUSED'); } }));
    base = `http://127.0.0.1:${s.address().port}/api/v1/search`;
    r = await fetch(`${base}/songs?q=x`);
    assert.strictEqual(r.status, 503, 'gateway down: 503');
    s.close();
    console.log('✓ search relay: catalog modes mapped, music only, limits capped; songs by sound; 503 when the gateway is down');
    console.log('\nALL SEARCH RELAY TESTS PASSED');
})().catch((err) => { console.error(err); process.exit(1); });
