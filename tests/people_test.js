#!/usr/bin/env node
/** People beside the owner (src/services/people.js): an Apple Music import in parts, matched, updated, kept apart; nothing of
 *  theirs in the owner's history, settings or plays; sent to vault-raggae only under their own profile. */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');
const { callerAddress } = require('../src/middleware/tailnet-only');
const { People } = require('../src/services/people');
const { TailnetNames } = require('../src/services/tailnet-names');
const { createAppleImportRouter } = require('../src/routes/apple-import');
const { createHistoryRouter } = require('../src/routes/history');
const { createTasteRouter } = require('../src/routes/taste');
const { createAppRouter } = require('../src/routes/app');

(async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vm-people-'));
    const T = (id, title, artist, album, duration) => ({ id, title, artist, album, duration, filePath: `G:\\Music\\${id}.m4a` });
    const libraryService = { lastScanTime: 1, tracks: [T('a', 'One', 'Ann', 'Hits', 200), T('b', 'One', 'Ann', 'First', 201), T('c', 'Two (Live)', 'Bob', 'X', 100), T('d', 'Three', 'Cy', 'Y', 300)], onScanned() {}, listTracks() { return { tracks: this.tracks }; } };
    const calls = [];
    let live = false;
    const fetchImpl = async (url, o = {}) => {
        const body = o.body && JSON.parse(o.body);
        calls.push([o.method || 'GET', url.replace('http://gw', ''), body]);
        const ok = live || !url.includes('/taste/p-');
        return { ok, status: ok ? 200 : 404, json: async () => (url.endsWith('/import') ? { profile: url.split('/')[5], complete: body && body.part === body.parts - 1 } : { stored: 1, sections: [{ title: 'Theirs' }] }) };
    };
    const people = new People({ dir, libraryService, raggaeUrl: 'http://gw', fetchImpl });
    people.data.owner = ['100.64.0.1'];
    const settingsPath = path.join(dir, 'shared.json');
    fs.writeFileSync(settingsPath, JSON.stringify({ favorites: ['G:\\Music\\d.m4a'] }));
    const bumped = [];
    const app = express();
    app.use(express.json({ limit: '5mb' }));
    app.use('/api/v1', createAppleImportRouter({ people }), createHistoryRouter({ fetchImpl, raggaeUrl: 'http://gw', remote: false, people }), createTasteRouter({ fetchImpl, raggaeUrl: 'http://gw', remote: false, people }),
        createAppRouter({ libraryService, people, settingsPath, store: { bump: (p) => { bumped.push(p); return {}; }, listeningMany: async () => ({}) } }));
    const s = await new Promise(r => { const x = app.listen(0, '127.0.0.1', () => r(x)); });
    const as = (ip, device) => async (method, route, body) => {
        const r = await fetch(`http://127.0.0.1:${s.address().port}/api/v1${route}`, { method, headers: { 'Content-Type': 'application/json', ...(ip ? { 'x-forwarded-for': ip } : {}), ...(device ? { 'x-device-id': device } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
        return [r.status, await r.json()];
    };
    const phone = as('100.64.0.9', 'ios-1'), owner = as('100.64.0.1', 'ios-own'), pc = as(null);

    const songs = [{ id: 1, title: 'One', artist: 'Ann', album: 'First', length: 200.5, plays: 9, favorite: null, rating: 5 }, { id: 2, title: 'Two', artist: 'Bob', length: 100, plays: 3 },
        { id: 3, title: 'Three', artist: 'Cy', length: 340, plays: 1 }, { id: 4, title: 'Nowhere', artist: 'Di', plays: 0, skips: 2 }];
    const send = async (who, list, playlists) => {
        let [, go] = await who('POST', '/apple-import', { source: 'apple-ios', songs: list.length, playlists: playlists.length });
        const id = go.id;
        for (const [kind, all] of [['songs', list], ['playlists', playlists]]) while (go.next[kind] !== null) [, go] = await who('PUT', `/apple-import/${id}/${kind}/${go.next[kind]}`, { items: all.slice(go.next[kind], go.next[kind] + 3) });
        return who('POST', `/apple-import/${id}/finish`, {});
    };
    // interrupted: the same library again goes on where it stopped; finishing early is refused and changes nothing
    let [, go] = await phone('POST', '/apple-import', { source: 'apple-ios', songs: 4, playlists: 1 });
    await phone('PUT', `/apple-import/${go.id}/songs/0`, { items: songs.slice(0, 3) });
    assert.strictEqual((await phone('POST', `/apple-import/${go.id}/finish`, {}))[0], 409);
    assert.strictEqual((await owner('PUT', `/apple-import/${go.id}/songs/3`, { items: songs.slice(3) }))[0], 404, "nobody writes into someone else's import");
    const again = (await phone('POST', '/apple-import', { source: 'apple-ios', songs: 4, playlists: 1 }))[1];
    assert.deepStrictEqual([again.id, again.next.songs], [go.id, 3]);
    let [, sum] = await send(phone, songs, [{ id: 'P', name: 'Mix', songs: [0, 3, 2] }]);
    assert.deepStrictEqual([sum.separate, sum.songs, sum.inLibrary, sum.playlists, sum.favorites, sum.plays, sum.taste], [true, 4, 1, 1, 1, 13, 'waiting']);
    let [, mine] = await phone('GET', '/apple-import');
    assert.deepStrictEqual(mine.playlists[0].tracks.map(t => t.id), ['b', null, null], 'album and length decide; a live take and another length are not the song');
    assert.deepStrictEqual((await owner('GET', '/apple-import'))[1].playlists, [], 'nobody else sees it');
    // again: updated, not added
    [, sum] = await send(phone, songs, [{ id: 'P', name: 'Mix 2', songs: [0] }, { id: 'Q', name: 'New', songs: [1] }]);
    assert.deepStrictEqual((await phone('GET', '/apple-import'))[1].playlists.map(p => p.name), ['Mix 2', 'New']);

    // their favourites, plays, listening and pages are theirs
    assert.deepStrictEqual((await phone('GET', '/app/settings'))[1].favorites, ['G:\\Music\\b.m4a']);
    await phone('PUT', '/app/settings', { favorites: [] });
    assert.deepStrictEqual((await pc('GET', '/app/settings'))[1].favorites, ['G:\\Music\\d.m4a']);
    assert.strictEqual((await phone('POST', '/app/plays', { path: 'G:\\Music\\a.m4a', kind: 'play' }))[1].plays, 1);
    assert.deepStrictEqual(bumped, []);
    const ev = { at: '2026-12-25T01:00:00Z', kind: 'play', vw_id: 'V', source: 'vault-music-ios' };
    calls.length = 0;
    assert.deepStrictEqual((await phone('POST', '/history', { events: [ev] }))[1], { recorded: 1, person: true });
    assert.deepStrictEqual((await phone('GET', '/taste/pages/for_you/view'))[1].sections, []);
    assert.deepStrictEqual(calls, [], 'nothing of theirs is sent while vault-raggae has no people');
    await as('100.64.0.77')('POST', '/history', { events: [ev] });
    assert.deepStrictEqual(calls, [], 'a device that is not the owner\'s is someone else, import or not');
    await pc('POST', '/history', { events: [ev] });
    await owner('POST', '/history', { events: [ev] });
    assert.deepStrictEqual(calls.map(c => c[1]), ['/v1/history/events', '/v1/history/events'], "the owner's go where they went");
    assert.ok(calls.every(c => c[2].events.every(e => !('profile' in e))));

    // vault-raggae takes people: the import, then their listening, under their own profile
    live = true;
    calls.length = 0;
    await people.sync();
    const pid = Object.values(people.data.people).find(p => p.importSent).id;
    assert.deepStrictEqual(calls.filter(c => c[2]).map(c => [c[0], c[1]]), [['PUT', `/v1/taste/${pid}/import`], ['POST', '/v1/history/events']]);
    assert.strictEqual(calls.filter(c => c[1] === `/v1/taste/${pid}/pages/rebuild`).length, 1, 'their pages are built once');
    assert.strictEqual(calls[0][2].songs.length, 4);
    assert.deepStrictEqual(calls.find(c => c[1] === '/v1/history/events')[2].events.map(e => e.profile), [pid]);
    calls.length = 0;
    await people.sync();
    assert.deepStrictEqual(calls.filter(c => c[1].includes('events') || c[1].includes(pid)), [], 'once');
    assert.deepStrictEqual((await phone('GET', '/taste/pages/for_you/view'))[1].sections, [{ title: 'Theirs' }]);
    assert.strictEqual(calls[0][1], `/v1/taste/${pid}/pages/for_you/view`);

    // the owner's own phone: playlists for it, no person of its own, no taste
    [, sum] = await send(owner, songs, [{ id: 'P', name: 'Mine', songs: [0] }]);
    assert.deepStrictEqual([sum.separate, sum.taste, people.other({ headers: { 'x-device-id': 'ios-own', 'x-forwarded-for': '100.64.0.1' }, socket: {} })], [false, 'none', null]);
    assert.deepStrictEqual((await phone('DELETE', '/apple-import'))[1], { removed: true });
    assert.strictEqual((await phone('GET', '/apple-import'))[1].import, null);

    // an iPhone's own list of favourites, in English or French
    [, sum] = await send(phone, songs, [{ id: 'F', name: 'Morceaux favoris', songs: [1] }, { id: 'G', name: 'Chansons pre\u0301fe\u0301re\u0301es', songs: [2] }, { id: 'H', name: 'Mes chansons favorites', songs: [3] }]);
    assert.strictEqual(sum.favorites, 3, 'the 5 stars and the two lists, not a list of the user with a like name');

    // the device's tailnet name decides, before the addresses listed; the list only while there is no name
    const status = { Self: { DNSName: 'clopeux-desktop.t.ts.net.', TailscaleIPs: ['100.64.1.1'] }, Peer: {
        a: { DNSName: 'Clopeux-iPhone-2.t.ts.net.', HostName: 'localhost', TailscaleIPs: ['100.64.1.2', 'fd7a:115c:a1e0::2'] }, b: { DNSName: 'papa-clopeux-x.t.ts.net.', HostName: 'clopeux-fake', TailscaleIPs: ['100.64.0.1'] } } };
    let reads = 0, down = true, clock = 0;
    const names = new TailnetNames({ read: async () => { reads++; if (down) throw new Error('down'); return status; }, now: () => clock });
    const named = new People({ dir: path.join(dir, 'named'), libraryService, raggaeUrl: 'http://gw', fetchImpl, names });
    named.data.owner = ['100.64.0.1'];
    const role = async (ip, device) => { await names.know(ip); return named.whois({ headers: { 'x-forwarded-for': ip, ...(device ? { 'x-device-id': device } : {}) }, socket: {} }).role; };
    const warn = console.warn;
    console.warn = () => {};
    assert.deepStrictEqual([await role('100.64.0.1'), await role('100.64.1.2', 'ios-new'), reads], ['owner', 'person', 1], 'no names: the list, and Tailscale is not asked every time');
    console.warn = warn;
    down = false; clock += 60000;
    assert.deepStrictEqual([await role('100.64.1.2', 'ios-new'), await role('fd7a:115c:a1e0::2', 'ios-new'), reads], ['owner', 'owner', 2], 'the owner\'s new phone, even one taken for somebody else before');
    assert.deepStrictEqual([await role('100.64.0.1', 'ios-papa'), await role('100.64.0.1', 'ios-papa')], ['person', 'person'], 'another name is someone else, whatever the list or the device itself says');
    assert.strictEqual(Object.values(named.data.people).filter(p => p.devices.includes('ios-papa')).length, 1);
    assert.strictEqual(named.whois({ headers: {}, socket: { remoteAddress: '127.0.0.1' } }).role, 'owner');

    // the header of a proxy on the tailnet is believed, not the one of a device that is not on it
    const from = (peer, xff) => callerAddress({ headers: xff ? { 'x-forwarded-for': xff } : {}, socket: { remoteAddress: peer } });
    assert.deepStrictEqual([from('::ffff:100.64.0.5', '100.64.0.9'), from('127.0.0.1', '8.8.8.8'), from('192.168.1.7', '100.64.0.1'), from('::ffff:192.168.1.7')], ['100.64.0.9', '8.8.8.8', '192.168.1.7', '192.168.1.7']);

    s.close();
    await people.busy;
    fs.rmSync(dir, { recursive: true, force: true });
    console.log('✓ people: imports in parts, matched and updated; nothing of theirs in the owner\'s history, settings or plays');
})().catch((err) => { console.error(err); process.exit(1); });
