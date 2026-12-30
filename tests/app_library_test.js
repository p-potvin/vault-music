/**
 * The song list an app loads (src/services/app-library.js, michael, Sat 26 Dec 2026): the user's own songs with their
 * plays in one compressed answer; the other songs on the disk only where an answer names them.
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const express = require('express');
const { AppLibrary, normKey } = require('../src/services/app-library');
const { compactJson } = require('../src/middleware/compact-json');
const { createAppRouter } = require('../src/routes/app');
const { createRequestsRouter } = require('../src/routes/requests');
const { RequestService } = require('../src/services/request-service');
const { People } = require('../src/services/people');
const { ProfileService } = require('../src/services/profile-service');
const { createProfilesRouter } = require('../src/routes/profiles');
const songStore = require('../desktop/src/song-store');
const { localize } = require('../desktop/src/library');

(async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vm-own-'));
    const song = (id, title, artist, album, origin) => {
        const file = path.join(root, `${id}.m4a`);
        fs.writeFileSync(file, 'x');
        return { id, title, artist, album, albumId: `al-${album}`, origin, filePath: file, fileName: `${id}.m4a`, streamUrl: `/api/v1/stream/${id}`, coverUrl: null, duration: 100 };
    };
    const tracks = [
        song('asked', 'Asked', 'Ann', 'A', 'user_requested'),
        song('fav', 'Fav', 'Ann', 'A', 'tastes_build_requested'),
        song('listed', 'Listed', 'Bob', 'B', 'catalog_requested'),
        song('apple', 'On My Phone (Remastered)', 'Cy', 'C', 'tastes_build_requested'),
        song('heard', 'Heard', 'Di', 'D', 'tastes_build_requested'),
        song('taste', 'Taste', 'Ed', 'E', 'tastes_build_requested'),
        song('mate', 'Album Mate', 'Ed', 'E', 'tastes_build_requested'),
    ];
    const by = Object.fromEntries(tracks.map(t => [t.id, t]));
    const origins = JSON.stringify(tracks.map(t => t.origin));
    const libraryService = { lastScanTime: 1, tracks, albums: new Map(), listTracks: () => ({ tracks }), getTrack: (id) => by[id], onScanned() {} };
    const raggaeTracks = async () => new Map(tracks.map(t => [t.filePath.toLowerCase(), { vw_id: `VW${t.id}`, title: t.title, artist: t.artist, album: t.album }]));
    const settingsPath = path.join(root, 'shared.json');
    fs.writeFileSync(settingsPath, JSON.stringify({ favorites: [by.fav.filePath] }));
    const people = new People({ dir: path.join(root, 'people'), libraryService, raggaeUrl: 'http://gw', fetchImpl: async () => ({ ok: false, status: 404, json: async () => ({}) }) });
    people.data.owner = ['100.64.0.1'];
    let appleReads = 0;
    const appleMusic = { getSnapshotStatus: () => ({ hasSnapshot: true }), readSnapshotStats: () => ({ libraryModified: 'm1', tracks: [{ title: 'On My Phone', artist: 'Cy' }] }),
        scanSnapshotPlaylists: async () => { appleReads++; return { playlists: [{ tracks: [{ title: 'Elsewhere', artist: 'Zed' }] }] }; } };
    songStore.bump(by.heard.filePath, 'play');
    songStore.bump(by.asked.filePath, 'skip');

    const profiles = new ProfileService(path.join(root, 'profiles.json'));
    const pcList = profiles.createPlaylist({ name: 'Mine', trackIds: ['listed', 'gone'] });
    const appLibrary = new AppLibrary({ libraryService, people, settingsPath, raggaeTracks, artDir: root, appleMusic, profileService: profiles });
    const added = [];
    const requestService = Object.assign(Object.create(RequestService.prototype), { requests: [], _save() {}, _pump() {} });
    const queue = requestService.add;
    requestService.add = function (v, o) { added.push(v); return queue.call(this, v, o); };
    const app = express();
    app.use(express.json());
    const api = express.Router();
    api.use(compactJson);
    api.use('/names', appLibrary.middleware());
    api.use('/releases', appLibrary.middleware({ releases: true }));
    let answer = null;
    api.get(['/names', '/releases'], (req, res) => res.status(answer.status || 200).json(answer.body));
    api.get('/big', (req, res) => res.json({ text: 'ab'.repeat(20000) }));
    api.use(createAppRouter({ libraryService, people, settingsPath, raggaeTracks, artDir: root, appLibrary }));
    api.use(createRequestsRouter({ requestService, libraryService, people, finishService: {}, compression: {} }));
    api.use('/profiles', createProfilesRouter(profiles, libraryService, { people }));
    app.use('/api/v1', api);
    const s = await new Promise(r => { const x = app.listen(0, '127.0.0.1', () => r(x)); });
    const base = `http://127.0.0.1:${s.address().port}/api/v1`;
    const as = (ip) => async (route, body) => (await fetch(`${base}${route}`, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', ...(ip ? { 'x-forwarded-for': ip } : {}) }, body: body ? JSON.stringify(body) : undefined })).json();
    const owner = as(null), guest = as('100.64.0.9');
    const ids = (l) => (l || []).map(i => i.id).sort();

    // the owner's own: asked for, favourite, in a playlist, in their Apple Music library
    let r = await owner('/app/library?mine=1');
    assert.deepStrictEqual(ids(r.items), ['apple', 'asked', 'fav', 'listed']);
    assert.ok(r.items.every(i => i.mine === true));
    assert.deepStrictEqual(ids(r.here), ['heard'], 'played, but not theirs: known, and marked');
    assert.strictEqual(r.here[0].mine, false);
    assert.strictEqual(r.here[0].listening.plays, 1, 'the plays come with the song');
    assert.strictEqual(r.items.find(i => i.id === 'asked').listening.skips, 1);
    assert.strictEqual(r.items.find(i => i.id === 'fav').listening, undefined);
    // a play counts at once, and what other programs write is seen
    await owner('/app/plays', { path: by.fav.filePath, kind: 'play' });
    songStore.setPlayback(by.apple.filePath, { startAt: 3 });
    r = await owner('/app/library?mine=1');
    assert.strictEqual(r.items.find(i => i.id === 'fav').listening.plays, 1);
    assert.deepStrictEqual(r.items.find(i => i.id === 'apple').playback, { startAt: 3 });
    assert.strictEqual(appleReads, 1, 'the Apple Music library is read once per change');
    // apps from before 1.54.0 ask without `mine=1`: the same songs, never the whole disk
    assert.deepStrictEqual(await owner('/app/library'), r);

    // what an answer names: only songs that are here and not theirs, by any of its keys
    answer = { body: { sections: [{ items: [{ vw_id: 'VWtaste' }, { vw_id: 'VWasked' }, { vw_id: 'VWnowhere' }] }] } };
    r = await owner('/names');
    assert.deepStrictEqual(ids(r.here), ['taste']);
    assert.deepStrictEqual(r.sections, answer.body.sections, 'the answer itself is as it was');
    answer = { body: { items: [{ kind: 'album', title: 'E', artist: 'Ed', vw_ids: ['VWtaste'] }] } };
    assert.deepStrictEqual(ids((await owner('/names')).here), ['mate', 'taste'], "an album's square brings the album");
    answer = { body: { tracks: [{ id: 'mate' }, { title: 'Taste', artist: 'ed' }] } };
    assert.deepStrictEqual(ids((await owner('/names')).here), ['mate', 'taste']);
    answer = { body: { results: [{ title: 'E', subtitle_or_artist: 'Ed' }] } };
    assert.deepStrictEqual(ids((await owner('/releases')).here), ['mate', 'taste'], 'a release of the catalog that is here');
    answer = { body: { items: [{ vw_id: 'VWasked' }] } };
    assert.strictEqual((await owner('/names')).here, undefined);
    answer = { status: 404, body: { error: 'no', vw_id: 'VWtaste' } };
    assert.deepStrictEqual(await owner('/names'), answer.body, 'an error stays as it is');

    // someone else's device: nothing of the owner's, then what they keep; the owner's marks are not touched
    r = await guest('/app/library?mine=1');
    assert.deepStrictEqual(ids(r.items), []);
    assert.deepStrictEqual(ids((await guest('/app/library')).items), []);
    assert.deepStrictEqual(ids(r.here), [], "the owner's playlists are not theirs");
    r = await guest('/requests', { kind: 'track', artist: 'Ed', title: 'Taste' });
    assert.deepStrictEqual([r.inLibrary, ids(r.promoted)], [true, ['taste']]);
    assert.strictEqual(added.length, 0);
    assert.deepStrictEqual(ids((await guest('/app/library?mine=1')).items), ['taste']);
    assert.ok(!ids((await owner('/app/library?mine=1')).items).includes('taste'), 'not the owner\'s');
    await guest('/requests', { kind: 'track', artist: 'New', title: 'Song' });
    assert.strictEqual(added.length, 1);
    assert.strictEqual(JSON.stringify(tracks.map(t => t.origin)), origins, 'no origin mark was changed');
    assert.ok(tracks.every(t => fs.existsSync(t.filePath)), 'no file was touched');

    // requests: they see and change their own, the owner all
    await owner('/requests', { kind: 'track', artist: 'Own', title: 'Er' });
    const [hers, all] = [await guest('/requests'), await owner('/requests')];
    assert.deepStrictEqual([hers.requests.map(q => q.title), hers.total, all.total], [['Song'], 1, 2]);
    const own = all.requests.find(q => q.title === 'Er').id;
    assert.ok((await guest(`/requests/${own}`)).error && (await guest(`/requests/${own}/retry`, { kind: 'track', artist: 'X', title: 'Y' })).error);
    assert.ok((await guest(`/requests/${hers.requests[0].id}`)).request && (await owner(`/requests/${hers.requests[0].id}`)).request);
    await guest('/requests', { kind: 'track', artist: 'Own', title: 'Er' });
    assert.strictEqual((await guest('/requests')).total, 2, 'asked for by both: one download, in both lists');

    // playlists: each their own; someone else's cannot be read, changed or deleted
    const names = async (who) => (await who('/profiles/playlists/all')).map(p => p.name);
    assert.deepStrictEqual([await names(owner), await names(guest)], [['Mine'], []]);
    const made = await guest('/profiles/playlists', { name: 'Hers', trackIds: ['listed'] });
    assert.deepStrictEqual([await names(owner), await names(guest), await names(as('100.64.0.1')), await names(as('100.64.0.8'))], [['Mine'], ['Hers'], ['Mine'], []]);
    assert.ok(ids((await guest('/app/library?mine=1')).items).includes('listed'), 'songs of their playlist are theirs');
    const call = async (ip, method, id) => (await fetch(`${base}/profiles/playlists/${id}`, { method, headers: { 'content-type': 'application/json', ...(ip ? { 'x-forwarded-for': ip } : {}) }, body: method === 'PUT' ? '{"name":"No"}' : undefined })).status;
    for (const m of ['GET', 'PUT', 'DELETE']) assert.deepStrictEqual([await call('100.64.0.9', m, pcList.id), await call(null, m, made.id)], [404, 404]);
    assert.deepStrictEqual([await names(owner), await call('100.64.0.9', 'DELETE', made.id), await names(guest)], [['Mine'], 200, []]);
    const old = profiles.createPlaylist({ name: 'Old', ownerDeviceId: 'ios-hers' });
    delete old.personId;
    people.other({ headers: { 'x-device-id': 'ios-hers', 'x-forwarded-for': '100.64.0.9' }, socket: {} });
    assert.deepStrictEqual([await names(owner), await names(guest)], [['Mine'], ['Old']], 'one from before says only which device made it');

    // Keep: by id, nothing downloaded; a person's own list, or the owner's mark
    const queued = added.length;
    assert.deepStrictEqual(await guest('/requests/keep', { ids: ['mate', 'nowhere'] }), { kept: ['mate'] });
    assert.deepStrictEqual(ids((await guest('/app/library?mine=1')).items), ['mate', 'taste']);
    assert.strictEqual(by.mate.origin, 'tastes_build_requested');
    assert.deepStrictEqual(await owner('/requests/keep', { ids: ['mate', 'taste', 'asked'] }), { kept: ['mate', 'taste', 'asked'] });
    assert.ok(['mate', 'taste'].every(id => by[id].origin === 'user_requested'));
    assert.ok(ids((await owner('/app/library?mine=1')).items).includes('mate'));
    assert.ok((await owner('/requests/keep', { ids: [] })).error);
    assert.strictEqual(added.length, queued, 'nothing is queued');

    // compressed when large and the caller takes it, the same JSON either way
    const raw = (accept) => new Promise((resolve, reject) => http.get(`${base}/big`, { headers: accept ? { 'accept-encoding': accept } : {} }, (res) => {
        let n = 0; res.on('data', d => { n += d.length; }); res.on('end', () => resolve([res.headers['content-encoding'], n]));
    }).on('error', reject));
    assert.deepStrictEqual((await raw(null))[0], undefined);
    const [how, size] = await raw('gzip, br');
    assert.ok(how === 'br' && size < 2000, `${how} ${size}`);
    assert.strictEqual((await raw('gzip'))[0], 'gzip');
    assert.strictEqual((await owner('/big')).text.length, 40000);

    // the desktop app: files that are on its PC play from the disk
    const [a, b] = localize([{ id: '1', path: by.asked.filePath, src: '/s/1', coverUrl: '/c' }, { id: '2', path: path.join(root, 'none.m4a'), src: '/s/2', coverUrl: null }], 'http://pc:1/');
    assert.deepStrictEqual([a.local, a.src, a.coverUrl], [true, null, 'http://pc:1/c']);
    assert.deepStrictEqual([b.local, b.sidecar, b.src], [false, false, 'http://pc:1/s/2']);

    // the renderer's normKey, letter for letter
    const util = fs.readFileSync(path.join(__dirname, '..', 'desktop', 'renderer', 'js', 'util.js'), 'utf8');
    const theirs = new Function(`return ${/window\.normKey = ([\s\S]*?\.trim\(\));/.exec(util)[1]}`)();
    for (const n of ['A$AP Rocky & Friends', "Guns N' Roses", 'Béyoncé (Live) [HD]', '東京事変', '!!!']) assert.strictEqual(normKey(n), theirs(n), n);

    s.close();
    fs.rmSync(root, { recursive: true, force: true });
    console.log('ALL SONG LIST TESTS PASSED');
})().catch((err) => { console.error(err); process.exit(1); });
