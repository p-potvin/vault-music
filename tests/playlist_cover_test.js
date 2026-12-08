/**
 * Playlist covers (Tue 08 Dec 2026): the chosen picture goes to vault-raggae's covers store (AVIF, no metadata,
 * embedded); the settings keep `cover:<id>`, never a path to the user's file.
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');
const { createAppRouter } = require('../src/routes/app');

(async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vm-cover-'));
    const sent = [];
    const id = 'a1b2c3d4e5f6a7b8c9d0';
    const fetchImpl = async (url, opts = {}) => {
        sent.push({ url, method: opts.method || 'GET', body: opts.body });
        if (opts.method === 'PUT') {
            if (Buffer.from(opts.body).toString() === 'not a picture') return new Response(JSON.stringify({ detail: 'not a picture: x' }), { status: 400 });
            return new Response(JSON.stringify({ id }), { status: 200 });
        }
        if (url.endsWith(`/v1/music/playlist-covers/${id}`)) return new Response(Buffer.from('AVIF'), { status: 200, headers: { 'content-type': 'image/avif' } });
        return new Response('', { status: 404 });
    };
    const app = express();
    app.use(express.json({ limit: '50mb' }));
    app.use('/api/v1', createAppRouter({ libraryService: { tracks: [], listTracks: () => ({ tracks: [] }) },
        settingsPath: path.join(root, 'shared.json'), raggaeUrl: 'http://raggae.test', fetchImpl }));
    const s = await new Promise((resolve) => { const x = app.listen(0, '127.0.0.1', () => resolve(x)); });
    const base = `http://127.0.0.1:${s.address().port}/api/v1/app`;
    const put = (body) => fetch(`${base}/playlist-cover`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

    let r = await put({ data: Buffer.from('JPEG bytes').toString('base64') });
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual(await r.json(), { id, value: `cover:${id}` });
    assert.strictEqual(sent[0].url, 'http://raggae.test/v1/music/playlist-covers');
    assert.strictEqual(Buffer.from(sent[0].body).toString(), 'JPEG bytes', 'the bytes are relayed as they are');
    assert.strictEqual((await put({})).status, 400);
    r = await put({ data: Buffer.from('not a picture').toString('base64') });
    assert.strictEqual(r.status, 400);
    assert.ok(/not a picture/.test((await r.json()).error));

    r = await fetch(`${base}/playlist-cover/${id}`);
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.headers.get('content-type'), 'image/avif');
    assert.ok(/immutable/.test(r.headers.get('cache-control')));
    assert.strictEqual(await r.text(), 'AVIF');
    assert.strictEqual((await fetch(`${base}/playlist-cover/${'0'.repeat(20)}`)).status, 404);
    assert.strictEqual((await fetch(`${base}/playlist-cover/..%2F..%2Fsecret`)).status, 400);

    const down = express();
    down.use(express.json());
    down.use('/api/v1', createAppRouter({ libraryService: { tracks: [], listTracks: () => ({ tracks: [] }) },
        settingsPath: path.join(root, 'shared2.json'), raggaeUrl: 'http://raggae.test', fetchImpl: async () => { throw new Error('fetch failed'); } }));
    const s2 = await new Promise((resolve) => { const x = down.listen(0, '127.0.0.1', () => resolve(x)); });
    r = await fetch(`http://127.0.0.1:${s2.address().port}/api/v1/app/playlist-cover`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ data: 'QUJD' }) });
    assert.strictEqual(r.status, 502, 'vault-raggae out of reach');
    s.close();
    s2.close();
    console.log('✓ playlist covers: relayed to the covers store, served back, never a path');
})().catch((err) => { console.error(err); process.exit(1); });
