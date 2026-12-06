#!/usr/bin/env node
/**
 * Requests from other apps, the tailnet guard, the release matcher and the compression rules (no network, no ffmpeg).
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { CompressionService } = require('../src/services/compression-service');
const { isTrusted, callerAddress } = require('../src/middleware/tailnet-only');
const { RequestService } = require('../src/services/request-service');
const { LocalDownloadReconstructor } = require('../src/services/local-download-reconstructor');

async function main() {
    // ── compression rules ──
    const c = new CompressionService({ bitrateKbps: 128, skipKbps: 170 });
    const min4 = 240;
    assert.strictEqual(c.decide({ codec: 'flac', kbps: 900, duration: min4, size: 27e6 }).compress, true, 'FLAC is compressed');
    assert.strictEqual(c.decide({ codec: 'mp3', kbps: 320, duration: min4, size: 9.6e6 }).compress, true, 'MP3 320 is compressed');
    assert.strictEqual(c.decide({ codec: 'mp3', kbps: 160, duration: min4, size: 4.8e6 }).compress, false, 'MP3 160 is left alone');
    assert.strictEqual(c.decide({ codec: 'aac', kbps: 128, duration: min4, size: 3.9e6 }).compress, false, 'AAC 128 is left alone');
    assert.strictEqual(c.decide({ codec: 'aac', kbps: 256, duration: min4, size: 4.0e6 }).compress, false, 'no saving: left alone');
    assert.strictEqual(c.decide({ codec: 'pcm_s16le', kbps: 1411, duration: min4, size: 42e6 }).compress, true, 'WAV is compressed');
    assert.strictEqual(c.decide({ codec: null, kbps: 0, duration: 0, size: 1 }).compress, false, 'no audio: skipped');
    console.log('✓ compression: lossless always, lossy only above 170 kbps and only when it saves space');

    // ── tailnet guard ──
    assert.ok(isTrusted('127.0.0.1') && isTrusted('::1') && isTrusted('::ffff:127.0.0.1'));
    assert.ok(isTrusted('100.73.93.84') && isTrusted('100.64.0.1') && isTrusted('100.127.255.255'));
    assert.ok(!isTrusted('100.128.0.1') && !isTrusted('192.168.1.10') && !isTrusted('8.8.8.8'));
    assert.ok(isTrusted('fd7a:115c:a1e0::1'));
    // nginx on greencloud is on the tailnet, but a public visitor it forwards is not
    const viaNginx = { headers: { 'x-forwarded-for': '203.0.113.9, 100.73.93.84' }, socket: { remoteAddress: '100.73.93.84' } };
    assert.strictEqual(callerAddress(viaNginx), '203.0.113.9');
    assert.ok(!isTrusted(callerAddress(viaNginx)));
    assert.ok(isTrusted(callerAddress({ headers: {}, socket: { remoteAddress: '100.71.101.21' } })));
    console.log('✓ tailnet guard: loopback and 100.64/10 pass; a public caller forwarded by nginx is refused');

    // ── release matcher ──
    const r = new LocalDownloadReconstructor({ jackettConfigDir: os.tmpdir() });
    assert.ok(r._isExactReleaseMatch('Red Hot Chili Peppers - Californication (1999) [MP3 320]', 'Red Hot Chili Peppers', 'Californication'));
    assert.ok(!r._isExactReleaseMatch('Simply Red - Californication Remixes', 'Red Hot Chili Peppers', 'Californication'), 'one artist word is not enough');
    assert.ok(!r._isExactReleaseMatch('Heart - Greatest Hits', 'Art', 'Greatest Hits'), '"art" is not in "heart"');
    assert.ok(!r._isExactReleaseMatch('NOFX - Punk in Drublic (Karaoke Version)', 'NOFX', 'Punk in Drublic'), 'karaoke excluded');
    assert.ok(!r._isExactReleaseMatch('VA - Punk in Drublic Tribute', 'NOFX', 'Punk in Drublic'), 'tribute excluded');
    assert.ok(r._isExactReleaseMatch('Bassnectar - Instrumentals', 'Bassnectar', 'Instrumentals'), 'asked-for word is allowed');
    const releases = [
        { title: 'NOFX - Punk in Drublic [FLAC]', magnetUrl: 'magnet:?a', seeders: 80, size: 600 * 1048576, score: 60 },
        { title: 'NOFX - Punk in Drublic [MP3 128]', magnetUrl: 'magnet:?b', seeders: 4, size: 60 * 1048576, score: 104 },
        { title: 'NOFX - Discography [FLAC]', magnetUrl: 'magnet:?c', seeders: 300, size: 30000 * 1048576, score: 60 },
    ];
    const seeders = r._selectBestRelease(releases, { artist: 'NOFX', targetTitle: 'Punk in Drublic', trackCount: 17, seedersFirst: true });
    assert.strictEqual(seeders.bestRelease.magnetUrl, 'magnet:?a', 'seeders first picks the well-seeded FLAC');
    const small = r._selectBestRelease(releases, { artist: 'NOFX', targetTitle: 'Punk in Drublic', trackCount: 17, seedersFirst: false });
    assert.strictEqual(small.bestRelease.magnetUrl, 'magnet:?b', 'the 30 MB/track ceiling still applies when compression is off');
    console.log('✓ matcher: whole words, artist majority, karaoke/tribute out; seeders first, no size ceiling');

    // ── request queue (fake qBittorrent and reconstructor) ──
    assert.ok(RequestService.validate({ kind: 'album', artist: 'X' }).error, 'album needs album');
    assert.ok(RequestService.validate({ kind: 'track', artist: 'X' }).error, 'track needs title');
    assert.ok(RequestService.validate({ kind: 'song', artist: 'X' }).error, 'unknown kind');
    assert.ok(RequestService.validate({ kind: 'artist', artist: 'Bones' }).value);

    const added = [];
    const torrents = [];
    const prio = [];
    const qbit = {
        add: async (url, opts) => {
            added.push({ url, ...opts });
            torrents.push({ hash: String(added.length).padStart(40, 'a'), tags: opts.tags.join(', '), state: opts.untilMetadata ? 'stoppedDL' : 'downloading', progress: 0, total_size: 100 });
        },
        torrents: async ({ tag } = {}) => torrents.filter(t => !tag || t.tags.split(', ').includes(tag)),
        files: async () => [
            { index: 0, name: 'Mac Miller - Swimming/01 Come Back to Earth.flac' },
            { index: 1, name: 'Mac Miller - Swimming/05 Self Care.flac' },
            { index: 2, name: 'Mac Miller - Swimming/cover.jpg' },
        ],
        setFilePriority: async (hash, ids, p) => prio.push({ hash, ids, p }),
        start: async () => {},
    };
    const release = { title: 'Mac Miller - Swimming [FLAC]', magnetUrl: 'magnet:?x', seeders: 50, size: 500 * 1048576 };
    const recon = {
        getLibraryStorageUsage: () => ({ usedBytes: 0, maxGb: 35 }),
        findReleaseForAlbum: async (artist, album) => (album === 'Swimming' ? { bestRelease: release, tierLabel: 'test' } : { bestRelease: null, tierLabel: 'No exact title match' }),
        searchJackett: async () => [],
        _selectBestRelease: () => ({ bestRelease: null }),
        _isExactReleaseMatch: () => true,
    };
    const finished = [];
    const store = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'vm-req-')), 'requests.json');
    const mb = {
        searchRecording: async () => ({ album: 'Swimming' }),
        query: async () => [{ gid: 'g1', name: 'Swimming', first_year: 2018 }, { gid: 'g2', name: 'Live from Space', first_year: 2013 }, { gid: 'g3', name: 'Circles', first_year: 2020 }],
    };
    const svc = new RequestService({ reconstructor: recon, qbit, localMbDb: mb, onTorrentFinished: async h => finished.push(h), storePath: store, autoStart: false });
    svc._findTorrent = async (tag) => torrents.find(t => t.tags.split(', ').includes(tag)) || null;

    const album = svc.add({ kind: 'album', artist: 'Mac Miller', album: 'Swimming' }).request;
    assert.strictEqual(svc.add({ kind: 'album', artist: 'mac miller', album: 'SWIMMING' }).duplicate, true, 'same request is not queued twice');
    await svc._pump();
    assert.strictEqual(album.status, 'downloading');
    assert.ok(!added[0].stopped && !added[0].untilMetadata, 'an album request runs right away');
    assert.ok(added[0].tags.includes(`vmreq-${album.id}`));

    const track = svc.add({ kind: 'track', artist: 'Mac Miller', title: 'Self Care' }).request;
    await svc._pump();
    assert.strictEqual(track.status, 'downloading');
    assert.strictEqual(added[1].untilMetadata, true, 'a track request runs until its metadata, for file selection');
    assert.ok(!added[1].stopped, 'never added stopped: a stopped magnet never fetches its metadata');
    assert.deepStrictEqual(prio[0].ids, [0, 2], 'only "Self Care" is kept');
    assert.ok(/1 of 3/.test(track.torrents[0].kept), track.torrents[0].kept);

    const artist = svc.add({ kind: 'artist', artist: 'Mac Miller' }).request;
    await svc._pump();
    assert.strictEqual(artist.status, 'split');
    const childAlbums = artist.children.map(id => svc.get(id).album);
    assert.deepStrictEqual(childAlbums, ['Swimming', 'Circles'], 'live album left out; Swimming reuses the active request');
    assert.strictEqual(svc.get(artist.children[1]).status, 'not-found');

    torrents[0].progress = 1;
    torrents[0].state = 'uploading';
    await svc.poll();
    assert.strictEqual(album.status, 'completed');
    assert.deepStrictEqual(finished, [torrents[0].hash]);
    assert.ok(JSON.parse(fs.readFileSync(store, 'utf8')).requests.length >= 4, 'queue persisted');
    console.log('✓ requests: album grabbed, track trimmed to its file, artist split into studio albums, completion handed on');

    // ── the race: the two best releases together, the first to finish kept, a release without metadata replaced ──
    const rel = (n, seeders) => ({ title: `Bones - Album ${n}`, magnetUrl: `magnet:?r${n}`, seeders, size: 100 });
    const recon2 = { ...recon, findReleaseForAlbum: async () => ({ bestRelease: rel(1, 90), candidates: [rel(1, 90), rel(2, 40), rel(3, 10)], tierLabel: 'race' }) };
    const removed = [];
    qbit.remove = async (hs, o) => { removed.push(...hs); for (const h of hs) { const i = torrents.findIndex(t => t.hash === h); if (i >= 0) torrents.splice(i, 1); } };
    const svc2 = new RequestService({ reconstructor: recon2, qbit, onTorrentFinished: async h => finished.push(h), storePath: store + '.2', autoStart: false });
    svc2._findTorrent = svc._findTorrent;
    const race = svc2.add({ kind: 'album', artist: 'Bones', album: 'Album' }).request;
    const before = added.length;
    await svc2._pump();
    assert.strictEqual(added.length - before, 2, 'two releases added');
    assert.deepStrictEqual(added.slice(before).map(a => a.url), ['magnet:?r1', 'magnet:?r2']);
    assert.ok(added[before + 1].tags.includes(`vmreq-${race.id}-2`), 'each release has its own tag');
    const [t1, t2] = race.torrents.map(e => torrents.find(t => t.hash === e.hash));
    t1.state = 'metaDL';
    t2.state = 'downloading';
    await svc2._replaceStalled(race, torrents.filter(t => t.tags.includes(`vmreq-${race.id}`)), Date.now() + 16 * 60 * 1000);
    assert.ok(removed.includes(t1.hash), 'the release without metadata is deleted');
    assert.strictEqual(added[added.length - 1].url, 'magnet:?r3', 'and replaced by the next one');
    assert.strictEqual(race.torrents.filter(e => !e.dropped).length, 2);
    const t3 = torrents.find(t => t.hash === race.torrents[2].hash);
    // the finish hook asks first: t3 wins, t2 is deleted; a late t2 is refused
    t3.progress = 1; t3.state = 'uploading';
    assert.strictEqual(await svc2.claimFinished(t3), true);
    assert.strictEqual(race.status, 'completed');
    assert.strictEqual(race.winner, t3.hash);
    assert.ok(removed.includes(t2.hash), 'the slower release is deleted with its files');
    assert.strictEqual(await svc2.claimFinished({ ...t2, progress: 1 }), false, 'a late loser is not imported');
    assert.strictEqual(await svc2.claimFinished({ hash: 'f'.repeat(40), tags: 'vault-music' }), true, 'a torrent no request added is imported');
    console.log('✓ requests: two releases raced, one without metadata replaced, the first to finish kept, the other deleted');

    // ── a release dropped for its metadata whose deletion failed, and that finished anyway, wins when nothing has ──
    const reconAdopt = { ...recon, findReleaseForAlbum: async () => ({ bestRelease: rel(4, 90), candidates: [rel(4, 90), rel(5, 40), rel(6, 10)], tierLabel: 'race' }) };
    const svcAdopt = new RequestService({ reconstructor: reconAdopt, qbit, onTorrentFinished: async h => finished.push(h), storePath: store + '.adopt', autoStart: false });
    svcAdopt._findTorrent = svc._findTorrent;
    const adoptReq = svcAdopt.add({ kind: 'album', artist: 'Bones', album: 'Other' }).request;
    await svcAdopt._pump();
    const at1 = torrents.find(t => t.hash === adoptReq.torrents[0].hash);
    adoptReq.torrents[0].dropped = 'no metadata: replaced';     // marked, but qBittorrent kept it (the remove failed)
    at1.progress = 1; at1.state = 'uploading';
    const nAdopt = finished.length;
    await svcAdopt.poll();
    assert.strictEqual(adoptReq.status, 'completed', 'the complete dropped release is adopted');
    assert.strictEqual(adoptReq.winner, at1.hash);
    assert.ok(!adoptReq.torrents[0].dropped, 'the winner is no longer marked dropped');
    assert.deepStrictEqual(finished.slice(nAdopt), [at1.hash], 'and handed to the finish hook');
    assert.strictEqual(await svcAdopt.claimFinished(at1), true);
    console.log('✓ requests: a dropped release that finished anyway is adopted when nothing else won');

    // ── only the requested songs are imported; the rest are extras (embedded, then deleted with the torrent) ──
    const D = path.join('G:\\Music', '.downloads');
    const trackReq = svc2.add({ kind: 'track', artist: 'Mac Miller', title: 'Self Care' }).request;
    const albumReq = svc2.add({ kind: 'album', artist: 'NOFX', album: 'Punk in Drublic' }).request;
    const tOf = (req, folder) => ({ hash: 'e'.repeat(40), tags: `vault-music, vmreq-${req.id}`, content_path: path.join(D, folder) });
    const swim = ['01 Come Back to Earth.flac', '05 Self Care.flac', '06 Wings.flac'].map(n => path.join(D, 'Swimming', n));
    assert.deepStrictEqual(svc2.splitFiles(tOf(trackReq, 'Swimming'), swim), { keep: [swim[1]], extras: [swim[0], swim[2]] });
    const disco = [path.join(D, 'NOFX', '1994 - Punk in Drublic', '02 Linoleum.flac'), path.join(D, 'NOFX', '1992 - White Trash', '01 Soul Doubt.flac')];
    assert.deepStrictEqual(svc2.splitFiles(tOf(albumReq, 'NOFX'), disco), { keep: [disco[0]], extras: [disco[1]] });
    const oneFolder = [path.join(D, 'Punk', '01.flac'), path.join(D, 'Punk', '02.flac')];
    assert.strictEqual(svc2.splitFiles(tOf(albumReq, 'Punk'), oneFolder), null, 'one folder: the album, all of it');
    assert.strictEqual(svc2.splitFiles({ hash: 'd'.repeat(40), tags: 'vault-music' }, disco), null, 'no request: everything');
    console.log('✓ requests: a track keeps its file, an album its folder of a discography; the other songs are extras');

    // ── qBittorrent unreachable: nothing could be added, so the request waits, then is searched again ──
    let down = true;
    const qbitDown = { ...qbit,
        add: async (url, opts) => { if (down) throw new Error('fetch failed'); return qbit.add(url, opts); },
        torrents: async (o) => { if (down) throw new Error('fetch failed'); return qbit.torrents(o); } };
    const svc3 = new RequestService({ reconstructor: recon2, qbit: qbitDown, storePath: store + '.3', autoStart: false });
    svc3._findTorrent = svc._findTorrent;
    const req = svc3.add({ kind: 'album', artist: 'Bones', album: 'Waiting' }).request;
    await svc3._pump();
    assert.strictEqual(req.status, 'waiting', 'every add failed: waiting, not downloading');
    assert.ok(/fetch failed/.test(req.note), req.note);
    await svc3.poll().catch(() => {});
    assert.strictEqual(req.status, 'waiting', 'still down: still waiting');
    down = false;
    const n = added.length;
    await svc3.poll();
    await svc3._pump();
    assert.strictEqual(req.status, 'downloading', 'qBittorrent back: searched again and added');
    assert.strictEqual(added.length - n, 2);
    // a request left in "downloading" by the old code with every add failed is moved to waiting by the poll
    const old = svc3.add({ kind: 'album', artist: 'Bones', album: 'Old' }).request;
    svc3._set(old, { status: 'downloading', torrents: [{ n: 1, tag: 'x', hash: null, dropped: 'add failed: fetch failed' }] });
    await svc3.poll();
    assert.strictEqual(old.status, 'waiting');
    for (let i = 0; i < 3; i++) { svc3._set(old, { status: 'downloading', torrents: [{ n: 1, dropped: 'add failed: x' }] }); await svc3.poll(); }
    assert.strictEqual(old.status, 'failed', 'given up after the retries');
    // a track whose file list comes late: left for the poll, trimmed and started when it is in
    let late = [];
    const started = [];
    const qbitLate = { ...qbit, files: async () => late, start: async (h) => { started.push(h); } };
    const svc4 = new RequestService({ reconstructor: recon, qbit: qbitLate, localMbDb: mb, storePath: store + '.4', autoStart: false });
    svc4._findTorrent = svc._findTorrent;
    const lateReq = svc4.add({ kind: 'track', artist: 'Mac Miller', title: 'Wings' }).request;
    const realFiles = svc4._files;
    svc4._files = (h) => realFiles.call(svc4, h, 0);                      // no waiting in the test
    await svc4._pump();
    const le = lateReq.torrents[0];
    assert.strictEqual(le.trim, true, 'no file list yet: left for the poll');
    assert.strictEqual(started.length, 0, 'not started before its files are trimmed');
    late = [{ index: 0, name: 'Swimming/06 Wings.flac' }, { index: 1, name: 'Swimming/05 Self Care.flac' }];
    await svc4.poll();
    assert.strictEqual(le.trim, false);
    assert.ok(/1 of 2/.test(le.kept), le.kept);
    assert.deepStrictEqual(started, [le.hash], 'started once trimmed');
    // a track torrent an older version added stopped and never trimmed (no `kept`): started to fetch its metadata,
    // then trimmed by the poll once its file list is in
    const orphan = svc4.add({ kind: 'track', artist: 'Mac Miller', title: 'Self Care' }).request;
    const oh = 'c'.repeat(40);
    svc4._set(orphan, { status: 'downloading', onlyTitle: 'Self Care', torrents: [{ n: 1, tag: `vmreq-${orphan.id}-1`, hash: oh }] });
    torrents.push({ hash: oh, tags: `vault-music, vmreq-${orphan.id}, vmreq-${orphan.id}-1`, state: 'stoppedDL', progress: 0, total_size: 0 });
    started.length = 0;
    late = [];
    await svc4.poll();
    assert.deepStrictEqual(started, [oh], 'stopped without metadata: started so it can fetch it');
    assert.strictEqual(orphan.torrents[0].trim, true);
    Object.assign(torrents[torrents.length - 1], { state: 'stoppedDL', total_size: 100 });
    late = [{ index: 0, name: 'Swimming/06 Wings.flac' }, { index: 1, name: 'Swimming/05 Self Care.flac' }];
    started.length = 0;
    await svc4.poll();
    assert.ok(/1 of 2/.test(orphan.torrents[0].kept), orphan.torrents[0].kept);
    assert.deepStrictEqual(started, [oh], 'trimmed, then started');
    const cancelMe = svc3.add({ kind: 'album', artist: 'Bones', album: 'Cancel' }).request;
    svc3._set(cancelMe, { status: 'waiting' });
    svc3.cancel(cancelMe.id);
    await svc3.poll();
    assert.strictEqual(cancelMe.status, 'cancelled', 'a waiting request can be cancelled and is not searched again');
    console.log('✓ requests: qBittorrent unreachable: waiting, searched again when it answers, failed after 3 tries');
}

main().then(() => console.log('\nALL REQUEST & COMPRESSION TESTS PASSED')).catch((err) => {
    console.error(err);
    process.exit(1);
});

// ── finish hook leaves other apps' torrents alone ──
(async () => {
    const { FinishService } = require('../src/services/finish-service');
    const removed = [];
    const fake = { torrents: async () => [{ hash: 'b'.repeat(40), category: 'movies', content_path: 'X:\v' }], remove: async (h) => removed.push(h) };
    const out = await new FinishService({ qbit: fake, compression: { importPaths: async () => { throw new Error('must not run'); } } }).finish('b'.repeat(40));
    assert.ok(out.skipped && removed.length === 0, 'a non-music torrent is skipped');
    console.log('✓ finish hook: only category "music" torrents are imported');
})().catch((err) => { console.error(err); process.exit(1); });

// ── finished music torrents keep seeding; deleted only after their share limits ──
(async () => {
    const { FinishService, limitsReached, IMPORTED_TAG } = require('../src/services/finish-service');
    const h = 'c'.repeat(40);
    const calls = [];
    const torrents = [{ hash: h, name: 'X - Y [FLAC]', category: 'music', state: 'stalledUP', progress: 1, content_path: 'G:\Music\.downloads\X - Y', tags: '' }];
    const qbit = {
        torrents: async ({ tag } = {}) => torrents.filter(t => !tag || t.tags.split(', ').includes(tag)),
        remove: async (hs, o) => calls.push(['remove', hs, o]),
        addTags: async (hs, tags) => { calls.push(['tag', hs, tags]); torrents[0].tags = tags.join(', '); },
    };
    const compression = { importPaths: async (paths, o) => { calls.push(['import', paths, o.fallbackAlbum]); return { scanned: 2, compressed: 2, copied: 0, skipped: 0, errors: [], bytesBefore: 100, bytesAfter: 20, outputs: ['G:\Music\X\Y\1.m4a'] }; } };
    const processed = [];
    const svc = new FinishService({ qbit, compression, postDownloadProcessor: { processFiles: async (f) => { processed.push(...f); return { processedCount: f.length }; } }, libraryRoot: 'G:\Music' });
    const out = await svc.finish(h);
    assert.strictEqual(out.imported.compressed, 2);
    assert.ok(!calls.some(c => c[0] === 'remove'), 'the torrent is not removed: it keeps seeding');
    assert.deepStrictEqual(calls.find(c => c[0] === 'tag')[2], [IMPORTED_TAG]);
    assert.strictEqual(calls.find(c => c[0] === 'import')[2], 'X - Y [FLAC]', 'torrent name is the fallback album');
    assert.deepStrictEqual(processed, ['G:\Music\X\Y\1.m4a'], 'only the new library files are tagged');

    assert.ok(!limitsReached({ ratio: 0.7, max_ratio: 2, seeding_time: 3600, max_seeding_time: 1440 }));
    assert.ok(limitsReached({ ratio: 2.1, max_ratio: 2, seeding_time: 60, max_seeding_time: 1440 }));
    assert.ok(limitsReached({ ratio: 0.1, max_ratio: 2, seeding_time: 1440 * 60, max_seeding_time: 1440 }));
    assert.ok(!limitsReached({ ratio: 9, max_ratio: -1, seeding_time: 9e9, max_seeding_time: -1 }), 'no limits: kept');
    Object.assign(torrents[0], { ratio: 0.5, max_ratio: 2, seeding_time: 60, max_seeding_time: 1440 });
    assert.deepStrictEqual(await svc.cleanup(), [], 'still seeding: kept');
    torrents[0].ratio = 2.5;
    assert.deepStrictEqual(await svc.cleanup(), ['X - Y [FLAC]']);
    assert.deepStrictEqual(calls.find(c => c[0] === 'remove').slice(1), [[h], { deleteFiles: true }]);
    console.log('✓ finish hook: imported into the library while seeding; deleted with its files after its share limits');

    // song vectors: the new library files go to vault-raggae (CLaMP 3); a gateway that is down never fails the import
    const posted = [];
    const okFetch = async (url, opts) => { posted.push([url, JSON.parse(opts.body)]); return { ok: true, json: async () => ({ accepted: 1 }) }; };
    torrents[0].tags = '';
    const svc2 = new FinishService({ qbit, compression, songVectors: okFetch, libraryRoot: 'G:\Music' });
    const out2 = await svc2.finish(h);
    assert.strictEqual(out2.songsQueued, 1);
    assert.ok(posted[0][0].endsWith('/v1/songs/ingest'));
    assert.deepStrictEqual(posted[0][1], { paths: ['G:\Music\X\Y\1.m4a'] });
    const posted3 = [];
    const fetch3 = async (url, opts) => { posted3.push(JSON.parse(opts.body)); return { ok: true, json: async () => ({ accepted: 3 }) }; };
    torrents[0].tags = '';
    const imported3 = [];
    const comp3 = { ...compression, importPaths: async (p, o) => { imported3.push(...p); return compression.importPaths(p, o); }, collect: () => ['G:\Music\.downloads\X - Y\a.flac', 'G:\Music\.downloads\X - Y\b.flac'] };
    const svc3 = new FinishService({ qbit, compression: comp3, songVectors: fetch3, libraryRoot: 'G:\Music', importExtras: false,
        select: (t, files) => ({ keep: [files[0]], extras: [files[1]] }) });
    const out3 = await svc3.finish(h);
    assert.deepStrictEqual(imported3, ['G:\Music\.downloads\X - Y\a.flac'], 'importExtras off: only the kept file is imported');
    assert.strictEqual(out3.extras, 1);
    assert.deepStrictEqual(posted3[0].extras, ['G:\Music\.downloads\X - Y\b.flac'], 'the extra goes to CLaMP 3');
    // by default (phase 4) the extra is imported too, after the kept file, and is not posted as an extra
    torrents[0].tags = '';
    imported3.length = 0;
    posted3.length = 0;
    const svc4 = new FinishService({ qbit, compression: comp3, songVectors: fetch3, libraryRoot: 'G:\Music',
        select: (t, files) => ({ keep: [files[0]], extras: [files[1]] }) });
    const out4 = await svc4.finish(h);
    assert.deepStrictEqual(imported3, ['G:\Music\.downloads\X - Y\a.flac', 'G:\Music\.downloads\X - Y\b.flac'], 'the extra is imported into the library');
    assert.ok(out4.extrasImported, 'the outcome says so');
    assert.ok(!posted3.some(b => b.extras), 'an imported extra is a library song, not an embedded-only extra');
    const downFetch = async () => { throw new Error('connection refused'); };
    assert.strictEqual(await svc2.queueSongVectors(['a.m4a'], downFetch), 0, 'gateway down: 0, no throw');
    console.log('✓ finish hook: new files queued for song vectors; a gateway that is down does not fail the import');

    // the library walk leaves dot folders (.downloads: still seeding) and AppleMusic_Backup alone
    const { CompressionService } = require('../src/services/compression-service');
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vm-walk-'));
    for (const rel of ['A/B/1.mp3', '.downloads/T/2.flac', 'AppleMusic_Backup/3.m4a', '.incomplete/4.mp3']) {
        fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
        fs.writeFileSync(path.join(root, rel), '');
    }
    const found = new CompressionService().collect([root]).map(f => path.relative(root, f));
    assert.deepStrictEqual(found, [path.join('A', 'B', '1.mp3')]);
    console.log('✓ library walk: dot folders and AppleMusic_Backup skipped');
})().catch((err) => { console.error(err); process.exit(1); });

// ── file lengths: probed once, then read from data/durations.json by the next service (no second probe) ──
(async () => {
    const { LibraryService } = require('../src/services/library-service');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vm-dur-'));
    fs.mkdirSync(path.join(dir, 'Artist', 'Album'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'Artist', 'Album', '01 Song.mp3'), '');
    const store = path.join(dir, 'durations.json');
    let probes = 0;
    const probe = async () => { probes++; return 201.5; };
    const a = new LibraryService(dir, [dir], { probeDurations: true, durationsPath: store, probe, remote: false });
    a.scanLibrary();
    assert.strictEqual(await a.probing, 1, 'one file probed');
    assert.strictEqual(a.tracks[0].duration, 201.5);
    const b = new LibraryService(dir, [dir], { probeDurations: true, durationsPath: store, probe, remote: false });
    b.scanLibrary();
    assert.strictEqual(b.probing, null, 'nothing left to probe');
    assert.strictEqual(b.tracks[0].duration, 201.5, 'the length comes from the cache');
    assert.strictEqual(probes, 1);
    console.log('✓ file lengths: probed once, then read from the cache by the next scan / service');
})().catch((err) => { console.error(err); process.exit(1); });
