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
        ['t1', { id: 't1', filePath: path.join(root, 'Artist', 'Album', '01 Song.m4a') }],
        ['t2', { id: 't2', filePath: path.join(root, '.downloads', 'Song.m4a') }],
        ['t3', { id: 't3', filePath: path.join(os.tmpdir(), 'elsewhere.m4a') }],
    ]);
    let rescans = 0;
    const dropped = [];
    const library = { remote: false, lastScanTime: 1, getTrack: (id) => tracks.get(id) || null, rescan: async () => { rescans++; return {}; },
        removeTracks(ids) { dropped.push(...ids); this.lastScanTime = 2; return ids.length; } };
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
    assert.deepStrictEqual(recycled, [tracks.get('t1').filePath], 'only the library file goes to the recycle bin');
    assert.deepStrictEqual(out.failed.map(f => f.id), ['t2', 't3', 'nope']);
    assert.strictEqual(rescans, 0, 'no rescan: the songs leave the index in place');
    assert.deepStrictEqual(dropped, ['t1']);
    assert.strictEqual(out.lastScan, 2, 'the deleting app is told the new lastScan');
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

    // LibraryService.removeTracks: the index follows without a scan
    const { LibraryService } = require('../src/services/library-service');
    const svc = new LibraryService(root, [root], { remote: false, durationsPath: path.join(os.tmpdir(), `vm-del-dur-${process.pid}.json`) });
    const mk = (id, artist, album, albumArtist) => ({ id, artist, title: id, album });
    const a1 = { id: 'A1', title: 'One', artist: 'Band', tracks: [mk('s1', 'Band'), mk('s2', 'Guest')], trackCount: 2 };
    const a2 = { id: 'A2', title: 'Two', artist: 'Band', tracks: [mk('s3', 'Band')], trackCount: 1 };
    svc.tracks = [...a1.tracks, ...a2.tracks];
    svc.tracksById = new Map(svc.tracks.map(t => [t.id, t]));
    svc.albums = new Map([['A1', a1], ['A2', a2]]);
    svc.lastScanTime = 5;
    assert.strictEqual(svc.removeTracks(['s2', 's3', 'zz']), 2);
    assert.deepStrictEqual(svc.tracks.map(t => t.id), ['s1']);
    assert.ok(!svc.tracksById.has('s3'));
    assert.deepStrictEqual([...svc.albums.keys()], ['A1'], 'an emptied album leaves');
    assert.strictEqual(svc.albums.get('A1').trackCount, 1);
    assert.deepStrictEqual([...svc.artists.values()].map(a => [a.name, a.trackCount]), [['Band', 1]], 'the guest artist leaves with its only song');
    assert.ok(svc.lastScanTime > 5, 'other devices reload the list');
    assert.strictEqual(svc.removeTracks(['nope']), 0);
    console.log('✓ library delete: recycle bin, playlists cleaned, index updated in place (no rescan); dot folders / outside / unknown refused; remote 409');
    console.log('\nALL LIBRARY DELETE TESTS PASSED');
})().catch((err) => { console.error(err); process.exit(1); });
