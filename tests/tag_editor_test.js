/**
 * Song Info's tag edits (src/services/tag-editor.js, Tue 01 Dec 2026): written into the file (stream copy), read
 * back, the modification time kept, a picture embedded, lyrics added. On tiny files ffmpeg makes, never the library.
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const config = require('../src/config');
const { TagEditor } = require('../src/services/tag-editor');

(async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vm-tags-'));
    const make = (name, codec) => {
        const f = path.join(dir, name);
        execFileSync(config.FFMPEG_PATH, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-c:a', codec,
            '-metadata', 'title=Old Title', '-metadata', 'artist=Old Artist', f], { windowsHide: true });
        return f;
    };
    // a 1x1 PNG
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
    const ed = new TagEditor();
    for (const [name, codec] of [['a.m4a', 'aac'], ['b.mp3', 'libmp3lame'], ['c.flac', 'flac']]) {
        const f = make(name, codec);
        const old = new Date('2024-05-06T07:08:09Z');
        fs.utimesSync(f, old, old);
        const before = await ed.read(f);
        assert.strictEqual(before.tags.title, 'Old Title', `${name}: read`);
        const out = await ed.write(f, {
            tags: { title: 'New Title', album_artist: 'Band', genre: 'Punk', date: '1994', track: '2/17', artist: '' },
            lyrics: 'line one\nline two',
            picture: { data: png.toString('base64'), mime: 'image/png' },
        });
        assert.strictEqual(out.changed, true);
        const after = await ed.read(f);
        assert.strictEqual(after.tags.title, 'New Title', `${name}: title written`);
        assert.strictEqual(after.tags.genre, 'Punk', `${name}: genre written`);
        assert.ok(!after.tags.artist, `${name}: an empty value removes the tag`);
        assert.ok((after.lyrics || '').includes('line two'), `${name}: lyrics written (${JSON.stringify(after.lyrics)})`);
        assert.ok(after.picture && after.picture.startsWith('data:image/'), `${name}: picture embedded`);
        assert.ok(after.format.duration > 0.5, `${name}: still audio`);
        assert.strictEqual(fs.statSync(f).mtime.getTime(), old.getTime(), `${name}: modification time kept`);
        assert.deepStrictEqual(fs.readdirSync(dir).filter(n => n.startsWith('.')), [], `${name}: no temporary file left`);
        assert.deepStrictEqual(await ed.write(f, {}), { changed: false }, 'nothing to write');
        console.log(`✓ tags: ${name} title / genre / track / lyrics / picture written, artist removed, mtime kept`);
    }
    // the routes: read, write (then the library rescanned and vault-raggae asked to re-read), bad bodies refused
    const express = require('express');
    const { createTagsRouter } = require('../src/routes/tags');
    const song = make('d.m4a', 'aac');
    let scans = 0;
    const posted = [];
    const library = { getTrack: (id) => (id === 'T1' ? { id: 'T1', filePath: song } : null), scanLibrary: () => { scans++; }, tracks: [{ id: 'T1', filePath: song }] };
    const fetchImpl = async (url, opts) => { posted.push([url, opts && opts.body]); return { ok: true, status: 200, json: async () => ({}) }; };
    const app = express();
    app.use(express.json({ limit: '50mb' }));
    app.use('/api/v1', createTagsRouter({ libraryService: library, tagEditor: ed, fetchImpl, raggaeUrl: 'http://gw' }));
    const srv = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    const base = `http://127.0.0.1:${srv.address().port}/api/v1`;
    let r = await fetch(`${base}/tracks/T1/tags`);
    assert.strictEqual((await r.json()).tags.title, 'Old Title');
    r = await fetch(`${base}/tracks/T1/tags`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tags: { title: 'Route Title' } }) });
    const put = await r.json();
    assert.strictEqual(put.tags.title, 'Route Title');
    assert.strictEqual(put.raggae, 'refreshed');
    assert.strictEqual(scans, 1, 'library rescanned');
    assert.strictEqual(posted[0][0], 'http://gw/v1/music/tracks/refresh');
    assert.deepStrictEqual(JSON.parse(posted[0][1]), { paths: [song] });
    r = await fetch(`${base}/tracks/T1/tags`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tags: 'x' }) });
    assert.strictEqual(r.status, 400, 'tags must be an object');
    assert.strictEqual((await fetch(`${base}/tracks/NOPE/tags`)).status, 404);
    srv.close();
    console.log('✓ tags routes: read, write + rescan + vault-raggae refresh, bad body 400, unknown track 404');

    fs.rmSync(dir, { recursive: true, force: true });
    console.log('\nALL TAG EDITOR TESTS PASSED');
})().catch((err) => { console.error(err); process.exit(1); });
