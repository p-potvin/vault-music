/**
 * Remote library (operator, Fri 04 Dec 2026): another tailnet device plays Clopeux-Desktop's songs through vault-raggae
 * (/v1/music/tracks, /v1/music/stream with byte ranges, /v1/music/art) and keeps its own history and taste; tag edits
 * are refused. A fake vault-raggae runs on a local port.
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');
const { LibraryService } = require('../src/services/library-service');
const { createStreamRouter } = require('../src/routes/stream');
const { createHistoryRouter } = require('../src/routes/history');
const { createTasteRouter } = require('../src/routes/taste');
const { createTagsRouter } = require('../src/routes/tags');

const AUDIO = Buffer.from(Array.from({ length: 1000 }, (_, i) => i % 256));
const VID = 'ABCDEF1234567890';

function listen(app) {
    return new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
}

(async () => {
    // the fake vault-raggae on Clopeux-Desktop
    const seen = [];
    const gw = express();
    gw.use((req, res, next) => { seen.push(`${req.method} ${req.path}`); next(); });
    gw.get('/v1/music/tracks', (req, res) => res.json({ items: [
        { vw_id: VID, path: 'G:\\Music\\NOFX\\Punk in Drublic\\01. Linoleum.flac', title: 'Linoleum', artist: 'NOFX', album: 'Punk in Drublic', track: '1', year: 1994, duration: 130, art: true },
        { vw_id: 'ZZZZZZZZZZ12', path: 'G:\\Music\\NOFX\\Punk in Drublic\\02. Leave It Alone.flac', title: 'Leave It Alone', artist: 'NOFX', album: 'Punk in Drublic', track: '2' },
        { vw_id: 'bad id', path: 'x' },
        { vw_id: 'DOWNLOADING12', path: 'G:\\Music\\.downloads\\Some Torrent\\01.flac', title: 'Half done' },
    ] }));
    gw.get('/v1/music/stream/:id', (req, res) => {
        if (req.params.id !== VID) return res.status(404).json({ detail: 'not a library song' });
        res.setHeader('Content-Type', 'audio/flac');
        res.setHeader('Accept-Ranges', 'bytes');
        const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '');
        if (!m) return res.end(AUDIO);
        const a = +m[1]; const b = m[2] ? +m[2] : AUDIO.length - 1;
        res.status(206).setHeader('Content-Range', `bytes ${a}-${b}/${AUDIO.length}`);
        res.end(AUDIO.subarray(a, b + 1));
    });
    gw.get('/v1/music/art/:id', (req, res) => { res.setHeader('Content-Type', 'image/jpeg'); res.end(Buffer.from('JPEG')); });
    gw.use((req, res) => res.status(599).json({ error: `unexpected ${req.method} ${req.path}` }));
    const gs = await listen(gw);
    const raggaeUrl = `http://127.0.0.1:${gs.address().port}`;

    const lib = new LibraryService('Z:\\nowhere', ['Z:\\nowhere'], { remote: true, raggaeUrl });
    const scan = await lib.scanRemote();
    assert.strictEqual(scan.totalTracks, 2, 'the bad id and the .downloads song are skipped');
    const t = lib.getTrack(VID);
    assert.ok(t && t.remote && t.title === 'Linoleum' && t.streamUrl === `/api/v1/stream/${VID}`);
    assert.strictEqual(lib.albums.size, 1);
    const album = lib.getAlbum(t.albumId);
    assert.deepStrictEqual(album.tracks.map(x => x.title), ['Linoleum', 'Leave It Alone']);
    assert.strictEqual(album.artVwId, VID);
    assert.strictEqual(lib.listTracks({ query: 'linol' }).tracks.length, 1, 'search works on the remote list');
    // the app's list (GET /api/v1/app/library): these songs have no path here (Thu 24 Dec 2026: it answered 500)
    const shown = require('../desktop/src/library').mergeLibrary(lib.listTracks({}).tracks, new Map(), { browser: true });
    const one = shown.find(x => x.title === 'Linoleum');
    assert.strictEqual(one.path, `remote:${VID}`);
    assert.strictEqual(one.vw_id, VID);
    assert.strictEqual(one.sidecar, false, 'its sidecar is on the PC');
    console.log('✓ remote library: songs, albums and search from vault-raggae');

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vm-remote-'));
    const historyPath = path.join(tmp, 'history-local.jsonl');
    const app = express();
    app.use(express.json());
    const forbidden = async () => { throw new Error('the PC must not be written'); };
    app.use('/api/v1', createHistoryRouter({ remote: true, localPath: historyPath, fetchImpl: forbidden }));
    app.use('/api/v1', createTasteRouter({ remote: true, fetchImpl: forbidden }));
    app.use('/api/v1', createTagsRouter({ libraryService: lib, tagEditor: { read: forbidden, write: forbidden }, fetchImpl: forbidden }));
    app.use('/api/v1', createStreamRouter(lib, { raggaeUrl }));
    const s = await listen(app);
    const base = `http://127.0.0.1:${s.address().port}/api/v1`;

    let r = await fetch(`${base}/stream/${VID}`);
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.headers.get('content-type'), 'audio/flac');
    assert.ok(Buffer.from(await r.arrayBuffer()).equals(AUDIO));
    r = await fetch(`${base}/stream/${VID}`, { headers: { Range: 'bytes=10-19' } });
    assert.strictEqual(r.status, 206);
    assert.strictEqual(r.headers.get('content-range'), 'bytes 10-19/1000');
    assert.ok(Buffer.from(await r.arrayBuffer()).equals(AUDIO.subarray(10, 20)));
    r = await fetch(`${base}/stream/ZZZZZZZZZZ12`);
    assert.strictEqual(r.status, 404, 'vault-raggae 404 passed on');
    r = await fetch(`${base}/art/${t.albumId}`);
    assert.strictEqual(r.status, 200);
    assert.strictEqual(await r.text(), 'JPEG');
    r = await fetch(`${base}/download/${VID}`);
    assert.ok(/attachment/.test(r.headers.get('content-disposition')));
    await r.arrayBuffer();
    console.log('✓ remote library: audio relayed with byte ranges, art and downloads');

    const ev = { at: '2026-12-04T07:00:00Z', kind: 'play', vw_id: VID };
    r = await fetch(`${base}/history`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ events: [ev, ev] }) });
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual(await r.json(), { recorded: 2, local: true });
    assert.strictEqual(fs.readFileSync(historyPath, 'utf8').trim().split('\n').length, 2);
    r = await fetch(`${base}/taste/pages/for_you`);
    assert.deepStrictEqual((await r.json()).items, []);
    r = await fetch(`${base}/taste/not-for-me`);
    assert.deepStrictEqual((await r.json()).library_hidden, {});
    r = await fetch(`${base}/tracks/${VID}/tags`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tags: { title: 'x' } }) });
    assert.strictEqual(r.status, 409, 'the PC\'s files are read-only from here');
    assert.ok(!seen.some(x => !x.startsWith('GET ') && !x.startsWith('HEAD ')), `only reads reached the PC: ${seen.join(', ')}`);
    assert.ok(!seen.some(x => /history|taste|refresh/.test(x)), 'no history or taste call reached the PC');
    console.log('✓ remote library: history kept here, no taste, tag edits refused, only reads reach the PC');

    s.close();
    gs.close();
    fs.rmSync(tmp, { recursive: true, force: true });
    console.log('\nALL REMOTE LIBRARY TESTS PASSED');
})().catch((err) => { console.error(err); process.exit(1); });
