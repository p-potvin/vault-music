#!/usr/bin/env node
/** The tag trial's relay (src/routes/tag-trial.js): marks checked, hidden without a trial, never from another device's library. */
const assert = require('assert');
const express = require('express');
const { createTagTrialRouter } = require('../src/routes/tag-trial');

const serve = (o) => new Promise((resolve) => { const a = express(); a.use(express.json()); a.use('/api/v1', createTagTrialRouter({ raggaeUrl: 'http://gw', ...o })); const s = a.listen(0, '127.0.0.1', () => resolve(s)); });
(async () => {
    const calls = [];
    let answer = [200, { ok: 1 }];
    const fetchImpl = async (url, o) => { calls.push([o.method, url, o.body && JSON.parse(o.body)]); return { ok: answer[0] < 400, status: answer[0], json: async () => answer[1] }; };
    let s = await serve({ fetchImpl, remote: false });
    const put = async (id, body) => { const r = await fetch(`http://127.0.0.1:${s.address().port}/api/v1/tag-trial/${id}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); return [r.status, await r.json()]; };
    const get = async () => (await fetch(`http://127.0.0.1:${s.address().port}/api/v1/tag-trial`)).json();
    const id = '01M95HXH23EYG9HMD573TJ66ZT';
    await put(id, { tag: 'rage', verdict: 'wrong', done: true, other: 1 });
    await put(id, { text: ' cloud rap ', verdict: null });
    assert.deepStrictEqual(calls, [['PUT', `http://gw/v1/music/tags/trial/${id}`, { tag: 'rage', verdict: 'wrong', done: true }], ['PUT', `http://gw/v1/music/tags/trial/${id}`, { text: 'cloud rap', verdict: null }]]);
    assert.deepStrictEqual([(await put(id, { tag: 'rage', verdict: 'maybe' }))[0], (await put(id, {}))[0], (await put('..%2Fx', { done: true }))[0], calls.length], [400, 400, 400, 2]);
    answer = [404, { detail: 'Not Found' }];
    assert.deepStrictEqual(await get(), { trial: null, songs: [] }, 'no such route yet: no trial');
    answer = [400, { detail: { code: 'bad_mark', message: 'No such tag' } }];
    assert.deepStrictEqual(await put(id, { tag: 'x', verdict: 'right' }), [400, { error: 'No such tag' }]);
    s.close();
    s = await serve({ fetchImpl, remote: true });
    const n = calls.length;
    assert.deepStrictEqual([await get(), (await put(id, { done: true }))[0], calls.length], [{ trial: null, songs: [] }, 409, n]);
    s.close();
    console.log('✓ tag trial: marks passed on, none from another device\'s library, hidden without a trial');
})().catch((err) => { console.error(err); process.exit(1); });
