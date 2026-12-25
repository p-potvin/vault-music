#!/usr/bin/env node
/** An album opened whole (src/services/album-tracks.js): the edition, which songs are owned, musicbrainz.org's answer kept. */
const assert = require('assert');
const { AlbumTracks, ownedOf } = require('../src/services/album-tracks');

const T = (n, title, length, rec, artist = 'Drake') => ({ disc: 1, n, title, artist, length, recording_mbid: rec });
const S = (id, title, duration, recordingMbid = null, artist = 'Drake') => ({ id, title, duration, recordingMbid, artist });
(async () => {
    const tracks = [T(1, 'Rusty Intro', 62, 'r1'), T(2, 'WNBA', 178, 'r2'), T(3, 'Classic', 179, 'r3'), T(4, 'Cold Shoulder', 207, 'r4', 'Drake feat. Don Toliver')];
    const owned = ownedOf(tracks, [S('a', 'Rusty Intro', 62.3, 'other'), S('b', 'WNBA (Live)', 178, null), S('c', 'Classic', 240, 'r3'), S('d', 'Cold Shoulder (feat. Don Toliver)', 207.2, null, 'Drake/Don Toliver')]);
    assert.deepStrictEqual([...owned].map(([t, s]) => [t.n, s.id]), [[1, 'a'], [4, 'd']], 'a live take, and a file far too long for its recording, are not the song');

    // the reference: a bootleg of that name, the official edition of that name, the plain edition
    const rel = (id, name, status) => ({ id, gid: `g${id}`, name, status, y: 2026, m: 10, d: 2, rg: 'rg', type: 'Album', artist: 'Drake' });
    const songsOf = { 1: ['WNBA'], 2: ['Rusty Intro', 'WNBA', 'Classic'], 3: ['Classic'] };
    const read = async (sql, params) => (sql.includes('FROM medium')
        ? params.flatMap(id => songsOf[id].map((name, i) => ({ rel: id, disc: 1, format: 'Digital Media', n: i + 1, name, tl: 100000, rec: `${id}-${i}`, artist: 'Drake' })))
        : sql.includes('NOCASE') ? [rel(1, 'HABIBTI (FOMO)', 'Bootleg'), rel(2, 'HABIBTI (FOMO)', 'Official'), { ...rel(3, 'HABIBTI (FOMO)', 'Official'), artist: 'Someone' }] : []);
    const lib = { tracks: [S('w', 'WNBA', 100)] };
    let out = await new AlbumTracks({ read, library: lib }).open({ title: 'HABIBTI (FOMO)', artist: 'Drake/Don Toliver', ids: ['w'] });
    assert.strictEqual(out.album.gid, 'g2');
    assert.deepStrictEqual(out.tracks.map(t => t.id), [null, 'w', null]);

    let asked = 0;
    const client = { host: 'mb', async _getJson() { asked++; return { releases: [{ id: 'x', title: 'New', status: 'Official', media: [{ position: 1, tracks: [{ position: 1, title: 'One', length: 1000, recording: { id: 'q' } }] }] }] }; } };
    const at = new AlbumTracks({ read: async () => [], client, library: lib });
    const rg = 'b942e690-bcc2-4bb2-a1b7-a779b20ad406';
    out = await at.open({ rg });
    assert.deepStrictEqual([out.source, out.tracks[0].title], ['musicbrainz.org', 'One']);
    await at.open({ rg });
    assert.strictEqual(asked, 1, 'kept');
    assert.strictEqual(await new AlbumTracks({ read: async () => [], library: lib }).open({ rg }), null);
    console.log('✓ album tracks: the right edition, owned songs by recording, then title and length; remote answers kept');
})().catch((err) => { console.error(err); process.exit(1); });
