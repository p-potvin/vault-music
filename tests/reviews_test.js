/** Manual Reviews: the reports' findings for a person, what each is shown with, and what was answered (Sun 27 Dec 2026). */
const assert = require('assert');
const express = require('express');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Reviews, KINDS } = require('../src/services/reviews');
const { ReviewDetails } = require('../src/services/review-details');
const { AppLibrary } = require('../src/services/app-library');
const { createReviewsRouter } = require('../src/routes/reviews');

const serve = async (options) => {
    const app = express();
    app.use(express.json());
    app.use('/api/v1', createReviewsRouter(options));
    const s = await new Promise(r => { const x = app.listen(0, '127.0.0.1', () => r(x)); });
    const url = `http://127.0.0.1:${s.address().port}/api/v1/reviews`;
    return { close: () => s.close(), get: async (q = '') => (await fetch(url + q)).json(),
        post: (body) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) };
};
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vm-reviews-'));
const write = (n, findings) => fs.writeFileSync(path.join(dir, n), JSON.stringify({ findings }));
const marksPath = path.join(dir, 'm', 'reviews.json');

async function answers() {
    write('2026-12-01.json', [{ kind: 'tag-mismatch', path: 'G:\\old.m4a', reason: 'title "a" vs "b"' }]);
    write('2026-12-24.json', [
        { kind: 'tag-mismatch', path: 'G:\\A\\1.m4a', reason: 'title "a" vs "b"; duration 3:00 vs 4:00' },
        { kind: 'tag-mismatch', path: 'G:\\A\\2.m4a', reason: 'title "c" vs "d"; duration 0:20 vs 4:00' },
        { kind: 'orphan', path: 'G:\\x', reason: 'not for a person' }]);
    write('versions.json', [{ kind: 'clip', path: 'G:\\A\\2.m4a', reason: '20 s vs 240 s' }, { kind: 'duplicate', path: 'G:\\A\\3.m4a', reason: 'copy', result: 'sent to the recycle bin' }]);
    write('tag-cache.json', []);
    const { get, post, close } = await serve({ reviews: new Reviews({ reportDir: dir, marksPath }) });

    let d = await get();
    assert.deepStrictEqual(d.items.map(i => [i.kind, i.path]), [['clip', 'G:\\A\\2.m4a'], ['tag-mismatch', 'G:\\A\\1.m4a']], 'the last report; one question a song; done findings out');
    assert.deepStrictEqual(d.kinds.map(k => k.answers.map(a => a.key)), [['replace', 'keep'], ['fix', 'keep']], 'each kind has its own answers');
    const tag = d.items[1].id;
    assert.strictEqual((await (await post({ ids: [tag, 'nope'], answer: 'fix' })).json()).marked, 1);
    assert.deepStrictEqual((await get()).states, { open: 1, change: 1, keep: 0 });
    assert.strictEqual((await get('?state=change')).items[0].answer, 'fix');
    assert.strictEqual((await get('?state=wrong')).total, 1, 'the lists of an older app');
    assert.strictEqual((await get('?kind=tag-mismatch')).total, 0);
    assert.strictEqual((await post({ ids: [tag], answer: 'replace' })).status, 400, 'not an answer of this kind');
    assert.strictEqual((await post({ ids: [tag], state: 'done' })).status, 409, 'Right and Wrong are not taken any more');
    assert.strictEqual((await post({ ids: [tag] })).status, 400);
    assert.strictEqual((await post({ ids: [], answer: 'keep' })).status, 400);
    await post({ ids: [tag], answer: null });
    assert.strictEqual((await get()).total, 2, 'taken back');
    await post({ ids: [tag], answer: 'keep' });
    write('2026-12-25.json', [{ kind: 'tag-mismatch', path: 'G:\\A\\1.m4a', reason: 'title "a" vs "c"' }]);
    d = await get();
    assert.ok(d.items.some(i => i.reason === 'title "a" vs "c"'), 'a finding that changed is asked again');
    close();
    assert.deepStrictEqual((await new Reviews({ reportDir: path.join(dir, 'none'), marksPath: path.join(dir, 'x.json') }).list()).items, [], 'no reports here: empty');
    for (const [kind, k] of Object.entries(KINDS)) assert.ok(k.label && k.about && k.answers.some(a => a.key === 'keep') && k.answers.every(a => a.says), `${kind}: every answer says what it does`);
    console.log('✓ reviews: each kind its own answers, taken back, asked again when a finding changes');
}

async function firstMarks() {
    fs.rmSync(path.join(dir, '2026-12-25.json'));
    write('2026-12-24.json', []);
    const own = (n, s) => ({ kind: 'live-own', path: `G:\\L\\${n}.m4a`, reason: `live; "${n}" is ${s}` });
    write('versions.json', [{ kind: 'clip', path: 'G:\\A\\1.m4a', reason: 'r' }, { kind: 'clip', path: 'G:\\A\\2.m4a', reason: 'r' },
        { kind: 'folder-release', path: 'G:\\B', reason: 'r' }, { kind: 'duplicate', path: 'G:\\A\\3.m4a', keep: 'G:\\A\\4.m4a', reason: 'r' },
        own('a', 'in the Apple Music library: its studio version is wanted'), own('b', 'not in the Apple Music library')]);
    const reviews = new Reviews({ reportDir: dir, marksPath });
    const [clip1, clip2, folder, copy, liveA, liveB] = reviews.findings().map(f => f.id);
    const old = Object.fromEntries([[clip1, 'done'], [clip2, 'wrong'], [folder, 'done'], [copy, 'done'], [liveA, 'done'], [liveB, 'done']].map(([id, state]) => [id, { state, at: '2026-12-26' }]));
    fs.writeFileSync(marksPath, JSON.stringify(old));
    const said = async (state) => Object.fromEntries((await reviews.list({ state })).items.map(i => [i.id, i.answer || i.was]));
    assert.deepStrictEqual(await said('keep'), { [clip1]: 'keep' });
    assert.deepStrictEqual(await said('change'), { [clip2]: 'replace', [folder]: 'fix', [liveA]: 'replace' });
    assert.deepStrictEqual(await said('open'), { [copy]: 'Right', [liveB]: 'Right' }, 'not clear: asked again, with the first mark');
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(marksPath)), old, 'reading rewrites nothing');
    reviews.mark([copy], 'remove-path');
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(marksPath))[copy].state, 'done', 'the first mark is kept beside the answer');
    reviews.mark([clip1], null);
    assert.strictEqual((await said('open'))[clip1], 'Right', 'a carried answer can be taken back');
    console.log('✓ reviews: the first Right / Wrong marks carried over where they are clear');
}

async function songs() {
    const disc = path.join(dir, 'music', 'Disc');
    fs.mkdirSync(disc, { recursive: true });
    const p = (n) => path.join(disc, n);
    fs.writeFileSync(p('album.json'), JSON.stringify({ album: 'Disc', artist: 'Band', musicbrainz: { releaseMbid: 'REL-1', releaseGroupMbid: 'grp-1' },
        tracks: [{ file: 'a.m4a', recordingMbid: 'rec-1' }, { file: 'b.m4a', recordingMbid: 'rec-1' }, { file: 'taste.m4a', recordingMbid: 'rec-2' }] }));
    const song = (n, over = {}) => ({ id: n, title: n, artist: 'Band', album: 'Disc', albumId: 'd', filePath: p(`${n}.m4a`), fileName: `${n}.m4a`, fileSize: 10, duration: 200, ...over });
    const tracks = [song('a', { title: 'One' }), song('b', { title: 'Two', origin: 'tastes_build_requested' }), song('taste', { origin: 'tastes_build_requested' }), song('listed', { origin: 'tastes_build_requested' }), song('extra', { origin: 'catalog_requested' })];
    const settingsPath = path.join(dir, 'settings.json');
    fs.writeFileSync(settingsPath, JSON.stringify({ favorites: [p('a.m4a').toUpperCase()] }));
    const appLibrary = new AppLibrary({ libraryService: { tracks, lastScanTime: 1 }, settingsPath, raggaeTracks: async () => new Map(), profileService: { listPlaylists: () => [{ name: 'Mix', trackIds: ['listed', 'gone'] }] } });
    write('versions.json', [
        { kind: 'shared-recording', path: p('b.m4a'), keep: p('a.m4a'), recordingMbid: 'rec-1', reason: 'r' },
        { kind: 'single-recording', path: p('listed.m4a'), recordingMbid: 'rec-1', tracks: [{ file: 'listed.m4a', to: 'rec-3' }], reason: 'r' },
        { kind: 'other-version', path: p('taste.m4a'), recordingMbid: 'rec-2', reason: 'r' }, { kind: 'clip', path: p('extra.m4a'), reason: 'r' },
        { kind: 'other-version', path: p('moved.m4a'), reason: 'r' }, { kind: 'duplicate', path: p('a.m4a'), keep: p('moved.m4a'), reason: 'r' }]);
    let down = false;
    const read = async (sql, ids) => {
        if (down) throw new Error('down');
        const rows = /AS release/.test(sql) ? [{ gid: 'rec-1', release: 'rel-0', title: 'Best Of', grp: 'grp-0', type: 'Album', year: 1990, status: 'Official' }, { gid: 'rec-1', release: 'rel-1', title: 'Disc', grp: 'grp-1', type: 'Album', year: 1995, status: 'Official' }]
            : /FROM recordings/.test(sql) ? [{ gid: 'rec-1', title: 'One', length: 200000, artist: 'Band' }, { gid: 'rec-2', title: 'Other', length: 300000, artist: 'Band' }] : [{ gid: 'rel-1', title: 'Disc', artist: 'Band', year: 1995, tracks: 3 }];
        return rows.filter(r => ids.includes(r.gid));
    };
    const reviews = new Reviews({ reportDir: dir, marksPath: path.join(dir, 'songs.json'), details: new ReviewDetails({ read }) });
    const { get, close } = await serve({ reviews, appLibrary });
    let d = await get();
    assert.deepStrictEqual(d.items.map(i => path.basename(i.path)), ['b.m4a', 'listed.m4a'], 'the user\'s own songs only (one of two is enough), and files that are still there');
    assert.strictEqual(d.left, 2, 'the songs fetched for the taste pages are counted, not asked');
    const [shared, single] = d.items;
    assert.deepStrictEqual(shared.files.map(f => [f.role, f.title, f.mine, f.favorite, f.off]), [['path', 'Two', false, false, ['title']], ['keep', 'One', true, true, []]], 'both files, and which one differs');
    assert.deepStrictEqual([shared.match.title, shared.match.album, shared.match.year, shared.match.more, shared.match.duration], ['One', 'Disc', 1995, 1, 200], 'the entry under the album the folder is linked to');
    assert.deepStrictEqual(single.files[0].playlists, ['Mix']);
    assert.deepStrictEqual([single.suggested.mbid, single.suggested.gone], ['rec-3', true]);

    write('versions.json', [{ kind: 'folder-no-release', path: disc, reason: 'r' }, { kind: 'other-version', path: p('a.m4a'), recordingMbid: 'rec-1', reason: 'r' }, { kind: 'clip', path: p('a.m4a'), recordingMbid: 'rec-1', reason: 'r' }]);
    d = await get();
    assert.deepStrictEqual(d.items.map(i => i.kind), ['clip', 'folder-no-release'], 'a folder that is off speaks for the matches of its songs');
    const f = d.items[1];
    assert.deepStrictEqual([f.album.title, f.album.tracks, f.songs.length, f.album.fits], ['Disc', 3, 5, 2]);
    assert.deepStrictEqual(f.songs.filter(s => s.match).map(s => [s.id, s.match.title, s.match.shared, s.match.off]), [['a', 'One', true, []], ['b', 'One', true, ['title']], ['taste', 'Other', false, ['title', 'duration']]]);
    close();

    down = true;
    const quiet = await serve({ reviews: new Reviews({ reportDir: dir, marksPath: path.join(dir, 'songs.json'), details: new ReviewDetails({ read }) }), appLibrary });
    const warn = console.warn;
    console.warn = () => {};
    d = await quiet.get();
    console.warn = warn;
    quiet.close();
    assert.ok(d.items[0].match.unread && d.items[0].files[0].title === 'One', 'without the MusicBrainz copy the files are still shown');
    console.log('✓ reviews: the user\'s own songs, with both files, the match, the suggestion and a folder\'s songs');
}

(async () => {
    await answers();
    await firstMarks();
    await songs();
    fs.rmSync(dir, { recursive: true, force: true });
    console.log('\nALL REVIEW TESTS PASSED');
})().catch((err) => { console.error(err); process.exit(1); });
