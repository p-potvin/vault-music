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
    console.log('✓ matcher: whole words, artist majority, karaoke/tribute out; seeders first under the per-track ceiling');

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
            torrents.push({ hash: String(added.length).padStart(40, 'a'), tags: opts.tags.join(', '), state: opts.stopped ? 'stoppedDL' : 'downloading', progress: 0 });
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
    assert.strictEqual(added[0].stopped, false);
    assert.ok(added[0].tags.includes(`vmreq-${album.id}`));

    const track = svc.add({ kind: 'track', artist: 'Mac Miller', title: 'Self Care' }).request;
    await svc._pump();
    assert.strictEqual(track.status, 'downloading');
    assert.strictEqual(added[1].stopped, true, 'a track request starts stopped for file selection');
    assert.deepStrictEqual(prio[0].ids, [0, 2], 'only "Self Care" is kept');
    assert.ok(/1 of 3/.test(track.note), track.note);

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
