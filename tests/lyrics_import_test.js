#!/usr/bin/env node
/** Lyrics files (src/routes/tags.js relay): this library's songs only, vault-raggae's reasons passed on; word-by-word fill. */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const express = require('express');
const { createTagsRouter } = require('../src/routes/tags');

(async () => {
    const calls = [];
    let answer = { status: 200, body: { lines: 2 } };
    const fetchImpl = async (url, o) => { calls.push([o.method, url, o.body && JSON.parse(o.body)]); return { ok: answer.status < 400, status: answer.status, json: async () => answer.body }; };
    const libraryService = { getTrack: (id) => ({ mine: { id, filePath: 'x' }, theirs: { id, remote: true } })[id] || null };
    const app = express();
    app.use(express.json());
    app.use('/api/v1', createTagsRouter({ libraryService, tagEditor: {}, fetchImpl, raggaeUrl: 'http://gw' }));
    const s = await new Promise(r => { const x = app.listen(0, '127.0.0.1', () => r(x)); });
    const send = async (id, body, method = 'PUT') => {
        const r = await fetch(`http://127.0.0.1:${s.address().port}/api/v1/tracks/${id}/lyrics/import`, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        return [r.status, await r.json()];
    };
    const vwId = '01M95HXH23EYG9HMD573TJ66ZT';
    assert.deepStrictEqual(await send('mine', { vwId, name: 'a.lrc', data: 'eA==' }), [200, { lines: 2 }]);
    assert.deepStrictEqual(calls[0], ['PUT', `http://gw/v1/music/tracks/${vwId}/lyrics/import`, { name: 'a.lrc', data: 'eA==' }]);
    assert.strictEqual((await send('theirs', { vwId, data: 'eA==' }))[0], 409, "another device's library is read-only");
    assert.strictEqual((await send('mine', { vwId: '../x', data: 'eA==' }))[0], 400);
    assert.strictEqual(calls.length, 1, 'refused here, never asked');
    answer = { status: 422, body: { detail: { code: 'does_not_fit', message: 'Too long' } } };
    assert.deepStrictEqual(await send('mine', { vwId, data: 'eA==' }), [422, { code: 'does_not_fit', message: 'Too long', error: 'Too long' }]);
    answer = { status: 404, body: { detail: 'Not Found' } };
    const [status, body] = await send('mine', { vwId }, 'DELETE');
    assert.deepStrictEqual([status, body.code], [501, 'no_route'], 'a gateway without the route says so');
    s.close();
    console.log('✓ lyrics files: this library only, the reason passed on');

    const window = { addEventListener() {} };
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../desktop/renderer/js/lyrics.js'), 'utf8'), { window, document: { addEventListener() {} }, el: () => null, console });
    const L = window.LyricsPanel;
    const words = [[1, 1.5, 'one'], [2, null, 'two']];
    const [line] = L.withWords(L.parseLrc('[00:01.00]one two'), [words]);
    assert.strictEqual(line.words, words);
    assert.deepStrictEqual([0.5, 1.25, 1.8, 2.5, 3].map(t => L.wordFill(words, t, 3)), [0, 0.25, 0.5, 0.75, 1], 'stops between the words');
    assert.strictEqual(L.stageLines([line], 10).find(l => l.text).words, words);
    console.log('✓ word-by-word lyrics fill as each word is sung');
})().catch((err) => { console.error(err); process.exit(1); });
