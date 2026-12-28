#!/usr/bin/env node
/** Editions are albums of their own, and copies inside one album are told apart (michael, Mon 28 Dec 2026). */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { AppLibrary, normKey } = require('../src/services/app-library');
const { AlbumTracks } = require('../src/services/album-tracks');
const { Reviews } = require('../src/services/reviews');
const albumNameKey = require('../desktop/renderer/js/album-name')(normKey);

function names() {
    const same = (...list) => assert.strictEqual(new Set(list.map(albumNameKey)).size, 1, list.join(' = '));
    const apart = (...list) => assert.strictEqual(new Set(list.map(albumNameKey)).size, list.length, list.join(' ≠ '));
    same('X (Deluxe)', 'X [Deluxe Edition]', 'X - Deluxe Version', 'x (deluxe edition) (Explicit)');
    same('X', 'X (Explicit Version)', 'X (CD 2)', 'X [320kbps]', 'X (feat. Y)', 'X (Album Version)');
    same('X (25th Anniversary Edition)', 'X (25 Year Anniversary)');
    same('X (Taylor’s Version)', 'X (Taylors Version)', "X (Taylor's Version)");
    apart('X', 'X (Deluxe)', 'X (Live)', 'X (Remastered)', 'X (2012 Remastered)', 'X (Instrumentals)', 'X (10th Anniversary Edition)', 'X (25th Anniversary Edition)');
    assert.strictEqual(albumNameKey('Live - Forever'), 'live forever', 'a title that holds one of the words');
    assert.strictEqual(albumNameKey(undefined), '');
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vm-editions-'));
const song = (id, album, title, over = {}) => ({ id, title, artist: 'Band', album, albumId: album, duration: 200, fileSize: 10, recordingMbid: `rec-${title}`,
    filePath: path.join(dir, album, `${id} ${title}.m4a`), fileName: `${id} ${title}.m4a`, ...over });
const taste = { origin: 'tastes_build_requested' };

async function copies() {
    const tracks = [song('01', 'Disc', 'One', taste), song('02', 'Disc', 'One'), song('03', 'Disc', 'Two'), song('04', 'Disc', 'Two', { fileSize: 5 }), song('05', 'Disc (Deluxe)', 'One'), song('06', 'Disc', 'One (Live)')];
    const reviews = new Reviews({ reportDir: dir, marksPath: path.join(dir, 'reviews.json') });
    const lists = [{ name: 'Mix', trackIds: ['04'] }];
    const app = new AppLibrary({ libraryService: { tracks, lastScanTime: 1, listTracks: () => ({ tracks }) }, reviews, settingsPath: path.join(dir, 's.json'), raggaeTracks: async () => new Map(),
        artDir: dir, listening: () => ({}), profileService: { listPlaylists: () => lists } });
    const read = async () => { const r = await app.list({}); return Object.fromEntries([...r.items, ...r.here].filter(i => i.copyOf).map(i => [i.id, [i.copyOf, Boolean(i.copyReview)]])); };
    // the user's own is shown before a fetched one, the one a playlist holds before the bigger; another edition is no copy
    tracks[0].origin = 'user_requested'; tracks[0].fileSize = 1;
    assert.deepStrictEqual(await read(), { '01': ['02', true], '03': ['04', true] });

    // both are asked about in Manual Reviews with no report, and only these when asked for these songs
    const library = await app.forReviews({});
    let d = await reviews.list({ kind: 'duplicate' }, library);
    assert.strictEqual(d.total, 2);
    d = await reviews.list({ songs: new Set(['04']) }, library);
    assert.deepStrictEqual(d.items.map(i => path.basename(i.path)), ['04 Two.m4a']);
    // a report that asks about the same pair, the other way round, is not doubled
    fs.writeFileSync(path.join(dir, 'versions.json'), JSON.stringify({ findings: [{ kind: 'duplicate', path: tracks[2].filePath, keep: tracks[3].filePath, reason: 'r' }] }));
    d = await reviews.list({ songs: new Set(['04']) }, library);
    assert.deepStrictEqual(d.items.map(i => [path.basename(i.path), i.reason]), [['03 Two.m4a', 'r']]);

    // answered: the one to remove is the one hidden, and nothing is left to review; "Keep both" shows both
    reviews.mark([d.items[0].id], 'remove-keep', library);
    assert.deepStrictEqual((await read())['04'], ['03', false]);
    const [one] = (await reviews.list({ songs: new Set(['01']) }, library)).items;
    assert.strictEqual(reviews.mark([one.id], 'keep', library), 1);
    assert.deepStrictEqual(await read(), { '04': ['03', false] });
}

async function lookup() {
    const T = (n) => Array.from({ length: n }, (_, i) => `Song ${i + 1}`);
    const editions = { 1: T(4), 2: T(6), 3: T(30) };
    const read = async (sql, params) => (sql.includes('FROM medium')
        ? params.flatMap(id => editions[id].map((name, i) => ({ rel: id, disc: 1, format: 'Digital Media', n: i + 1, name, tl: 200000, rec: `rec-${name}`, artist: 'Band' })))
        : sql.includes('NOCASE') ? Object.keys(editions).map(id => ({ id: +id, gid: `g${id}`, name: 'Disc', status: 'Official', type: 'Album', artist: 'Band' })) : []);
    // every song three times: still this album, each shown once, from its own files
    const mine = T(4).flatMap((t, i) => [0, 1, 2].map(k => song(`${i}${k}`, 'Disc', t)));
    const other = song('x', 'Disc (Deluxe)', 'Song 5');
    const at = new AlbumTracks({ read, library: { tracks: [song('y', 'Else', 'Song 1'), ...mine, other] } });
    let out = await at.open({ title: 'Disc', artist: 'Band', ids: mine.map(s => s.id) });
    assert.deepStrictEqual([out.album.gid, out.tracks.map(t => t.id)], ['g1', ['00', '10', '20', '30']]);
    // the same songs under "(Deluxe)": the next longer edition, with what the library has of it from anywhere
    out = await at.open({ title: 'Disc (Deluxe)', artist: 'Band', ids: ['00', '10'] });
    assert.strictEqual(out && out.album.gid, 'g2');
    assert.strictEqual(out.tracks[4].id, 'x');
}

(async () => {
    try { names(); await copies(); await lookup(); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
    console.log('✓ album editions: kept apart; copies hidden, asked about and answered; the lookup counts a song once');
})().catch((err) => { console.error(err); process.exit(1); });
