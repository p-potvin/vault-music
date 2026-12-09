/**
 * DELETE /api/v1/tracks (operator, Wed 09 Dec 2026): songs deleted from the library go to the recycle bin (stubbed
 * here), leave every playlist, and the library is read again. Files outside the library folders, in dot folders, or
 * unknown ids are refused one by one; a remote library refuses the whole call.
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');
const { createLibraryRouter, inLibrary } = require('../src/routes/library');
const { ProfileService } = require('../src/services/profile-service');

async function serve(router) {
    const app = express();
    app.use(express.json());
    app.use('/api/v1', router);
    return new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
}

(async () => {
    const root = path.join(os.tmpdir(), `vm-del-${process.pid}`);
    assert.ok(inLibrary(path.join(root, 'A', 'B', 'x.m4a'), [root]));
    assert.ok(!inLibrary(path.join(root, '.downloads', 'x.m4a'), [root]), 'dot folders are not the library');
    assert.ok(!inLibrary(path.join(root + 'X', 'x.m4a'), [root]), 'a sibling folder with the same prefix is not inside');
    assert.ok(!inLibrary(path.join(root, '..', 'x.m4a'), [root]));

    const tracks = new Map([
        ['t1', { id: 't1', path: path.join(root, 'Artist', 'Album', '01 Song.m4a') }],
        ['t2', { id: 't2', path: path.join(root, '.downloads', 'Song.m4a') }],
        ['t3', { id: 't3', path: path.join(os.tmpdir(), 'elsewhere.m4a') }],
    ]);
    let rescans = 0;
    const library = { remote: false, getTrack: (id) => tracks.get(id) || null, rescan: async () => { rescans++; return {}; } };
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vm-del-profiles-'));
    const profiles = new ProfileService(path.join(dataDir, 'profiles.json'));
    const pl = profiles.createPlaylist({ name: 'Mix', trackIds: ['t1', 't9'] });
    const recycled = [];
    let s = await serve(createLibraryRouter(library, { profileService: profiles, roots: [root], recycleImpl: async (p) => { recycled.push(p); } }));
    const url = `http://127.0.0.1:${s.address().port}/api/v1/tracks`;

    let r = await fetch(url, { method: 'DELETE', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ids: ['t1', 't2', 't3', 'nope'] }) });
    let out = await r.json();
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual(out.deleted, ['t1']);
    assert.deepStrictEqual(recycled, [tracks.get('t1').path], 'only the library file goes to the recycle bin');
    assert.deepStrictEqual(out.failed.map(f => f.id), ['t2', 't3', 'nope']);
    assert.strictEqual(rescans, 1, 'the library is read again');
    {
        assert.deepStrictEqual(profiles.getPlaylist(pl.id).trackIds, ['t9'], 'the deleted song left the playlist');
        assert.strictEqual(out.playlists, 1);
    }

    r = await fetch(url, { method: 'DELETE', headers: { 'content-type': 'application/json' }, body: JSON.stringify({}) });
    assert.strictEqual(r.status, 400, 'no ids');
    s.close();

    s = await serve(createLibraryRouter({ ...library, remote: true }, { roots: [root], recycleImpl: async () => { throw new Error('must not run'); } }));
    r = await fetch(`http://127.0.0.1:${s.address().port}/api/v1/tracks`, { method: 'DELETE', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ids: ['t1'] }) });
    assert.strictEqual(r.status, 409, 'a remote library cannot delete');
    s.close();

    s = await serve(createLibraryRouter(library, { roots: [root], recycleImpl: async () => { throw new Error('access denied'); } }));
    r = await fetch(`http://127.0.0.1:${s.address().port}/api/v1/tracks`, { method: 'DELETE', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ids: ['t1'] }) });
    out = await r.json();
    assert.strictEqual(r.status, 500, 'nothing deleted, all failed');
    assert.strictEqual(out.failed[0].error, 'access denied');
    s.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    console.log('✓ library delete: recycle bin, playlists cleaned, rescan; dot folders / outside / unknown refused; remote 409');
    console.log('\nALL LIBRARY DELETE TESTS PASSED');
})().catch((err) => { console.error(err); process.exit(1); });
