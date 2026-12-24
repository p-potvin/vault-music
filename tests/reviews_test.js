/** Manual Reviews: the reports' findings for a person, and what was said of them (Thu 24 Dec 2026). */
const assert = require('assert');
const express = require('express');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Reviews } = require('../src/services/reviews');
const { createReviewsRouter } = require('../src/routes/reviews');

(async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vm-reviews-'));
    const write = (n, findings) => fs.writeFileSync(path.join(dir, n), JSON.stringify({ findings }));
    write('2026-12-01.json', [{ kind: 'tag-mismatch', path: 'G:\\old.m4a', reason: 'title "a" vs "b"' }]);
    write('2026-12-24.json', [
        { kind: 'tag-mismatch', path: 'G:\\A\\1.m4a', reason: 'title "a" vs "b"; duration 3:00 vs 4:00' },
        { kind: 'tag-mismatch', path: 'G:\\A\\2.m4a', reason: 'duration 0:20 vs 4:00' },
        { kind: 'orphan', path: 'G:\\x', reason: 'not for a person' }]);
    write('versions.json', [{ kind: 'clip', path: 'G:\\A\\2.m4a', reason: '20 s vs 240 s' }, { kind: 'duplicate', path: 'G:\\A\\3.m4a', reason: 'copy', result: 'sent to the recycle bin' }]);
    write('tag-cache.json', []);
    const app = express();
    app.use(express.json());
    app.use('/api/v1', createReviewsRouter({ reviews: new Reviews({ reportDir: dir, marksPath: path.join(dir, 'm', 'reviews.json') }) }));
    const s = await new Promise(r => { const x = app.listen(0, '127.0.0.1', () => r(x)); });
    const url = `http://127.0.0.1:${s.address().port}/api/v1/reviews`;
    const get = async (q = '') => (await fetch(url + q)).json();
    const post = (body) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

    let d = await get();
    assert.deepStrictEqual(d.items.map(i => [i.kind, i.path]), [['tag-mismatch', 'G:\\A\\1.m4a'], ['clip', 'G:\\A\\2.m4a']], 'the last report; a length once; done findings out');
    assert.deepStrictEqual(d.kinds.map(k => k.count), [1, 1]);
    assert.strictEqual((await (await post({ ids: [d.items[0].id, 'nope'], state: 'wrong' })).json()).marked, 1);
    assert.strictEqual((await get()).total, 1);
    assert.strictEqual((await get('?state=wrong')).items[0].path, 'G:\\A\\1.m4a');
    assert.strictEqual((await get('?kind=tag-mismatch')).total, 0);
    assert.strictEqual((await post({ ids: [d.items[0].id], state: 'maybe' })).status, 400);
    assert.strictEqual((await post({ ids: [] })).status, 400);
    await post({ ids: [d.items[0].id], state: 'open' });
    assert.strictEqual((await get()).total, 2, 'taken back');
    await post({ ids: [d.items[0].id], state: 'done' });
    write('2026-12-25.json', [{ kind: 'tag-mismatch', path: 'G:\\A\\1.m4a', reason: 'title "a" vs "c"' }]);
    d = await get();
    assert.ok(d.items.some(i => i.reason === 'title "a" vs "c"'), 'a finding that changed is asked again');
    s.close();
    assert.deepStrictEqual(new Reviews({ reportDir: path.join(dir, 'none'), marksPath: path.join(dir, 'x.json') }).list().items, [], 'no reports here: empty');
    fs.rmSync(dir, { recursive: true, force: true });
    console.log('✓ reviews: listed by kind, marked right or wrong, asked again when they change');
    console.log('\nALL REVIEW TESTS PASSED');
})().catch((err) => { console.error(err); process.exit(1); });
