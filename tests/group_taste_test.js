/** New Releases nudged by the other apps' shared taste, and untouched without it (Thu 24 Dec 2026). */
const assert = require('assert');
const { GroupTaste } = require('../src/services/group-taste');

const rel = (id, score, genres = []) => ({ kind: 'release', rg_mbid: id, artist: `Artist ${id}`, title: id, date: '2026-12-01', genres, score });
const page = () => ({ page: 'new_releases', sections: [{ title: 'One', items: [rel('a', 0.4, ['rock']), rel('b', 0.35), rel('c', 0.3)] }, { title: 'Two', items: [rel('c', 0.3)] }] });
const titles = (p) => p.sections.map(s => [s.title, s.items.map(i => i.title).join('')]);

(async () => {
    let calls = [];
    let clock = 0;
    const answer = (status, results) => async (url, opts) => { calls.push([url, JSON.parse(opts.body)]); return { ok: status === 200, status, json: async () => ({ results }) }; };

    let g = new GroupTaste({ raggaeUrl: 'http://gw', fetchImpl: answer(200, [{ id: 'a', score: -0.5 }, { id: 'b', score: 0.2 }, { id: 'c', score: -1, filtered: true }]) });
    assert.deepStrictEqual(titles(await g.page(page())), [['One', 'ba']], 'nudged; a filtered release and its empty row go');
    assert.strictEqual(calls[0][0], 'http://gw/v1/taste-groups/general/score');
    const body = calls[0][1];
    assert.strictEqual(body.exclude_app, 'vault-music');
    assert.ok(body.anti_weight >= 0 && body.anti_weight <= 2);
    assert.deepStrictEqual(body.candidates.map(c => c.id), ['a', 'b', 'c'], 'each release once');
    assert.deepStrictEqual(body.candidates[0], { id: 'a', kind: 'music', genres: ['rock'], year: 2026, people: ['Artist a'] });

    g = new GroupTaste({ raggaeUrl: 'http://gw', fetchImpl: answer(200, [{ id: 'a', score: 0 }, { id: 'b', score: 0 }]) });
    const p = page();
    assert.strictEqual(await g.page(p), p, 'nothing to say: the page as built');

    calls = [];
    g = new GroupTaste({ raggaeUrl: 'http://gw', fetchImpl: answer(404), now: () => clock });
    assert.deepStrictEqual(titles(await g.page(page())), titles(page()), 'no route: as built');
    await g.page(page());
    assert.strictEqual(calls.length, 1, 'not asked again at once');
    clock = 11 * 60 * 1000;
    await g.page(page());
    assert.strictEqual(calls.length, 2, 'asked again later');

    g = new GroupTaste({ raggaeUrl: 'http://gw', fetchImpl: async () => { throw new Error('timeout'); } });
    assert.deepStrictEqual(titles(await g.page(page())), titles(page()), 'gateway away: as built');

    calls = [];
    g = new GroupTaste({ raggaeUrl: 'http://gw', fetchImpl: answer(200, []) });
    await g.page({ sections: [{ title: 'Big', items: Array.from({ length: 700 }, (_, i) => rel(`r${i}`, 0)) }] });
    assert.strictEqual(calls[0][1].candidates.length, 500, 'at most what the route takes');
    console.log('✓ shared taste: nudges new releases, drops filtered ones, falls back to the page as built');
    console.log('\nALL SHARED TASTE TESTS PASSED');
})().catch((err) => { console.error(err); process.exit(1); });
