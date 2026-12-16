#!/usr/bin/env node
/**
 * Clean up torrents (src/services/torrent-cleanup.js) and the Requests tab's paging and Retry
 * (request-service list / retry). No network: qBittorrent, the finish hook and ffprobe are stand-ins.
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { TorrentCleanup, stuckReason, isHandAdded } = require('../src/services/torrent-cleanup');
const { RequestService } = require('../src/services/request-service');

const H = (c) => c.repeat(40);
const NOW = Date.parse('2026-12-06T12:00:00Z');
const ago = (h) => Math.floor((NOW - h * 3600e3) / 1000);

async function main() {
    // ── stuckReason ──
    assert.strictEqual(stuckReason({ category: 'music', state: 'metaDL', progress: 0, added_on: ago(1.5) }, NOW), 'no metadata for 1 h');
    assert.strictEqual(stuckReason({ category: 'music', state: 'stalledDL', progress: 0.4, added_on: ago(5), last_activity: ago(0.2) }, NOW), '40 % after 5 h');
    assert.strictEqual(stuckReason({ category: 'music', state: 'downloading', progress: 0.4, added_on: ago(0.5) }, NOW), null, 'young and moving');
    assert.strictEqual(stuckReason({ category: 'movies', state: 'metaDL', progress: 0, added_on: ago(9) }, NOW), null, 'not music');
    assert.strictEqual(stuckReason({ category: 'music', state: 'stalledUP', progress: 1, added_on: ago(9) }, NOW), null, 'complete');

    // ── the clean-up ──
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vm-cleanup-'));
    const inc = path.join(root, '.incomplete');
    const mk = (rel, body = 'audio') => { const p = path.join(inc, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, body); return p; };
    mk('Whole Album/01 a.flac');
    mk('Whole Album/02 b.flac');
    mk('Half Album/01 a.flac');
    mk('Half Album/02 b.flac', 'partial');
    mk('Downloading/01 a.flac');
    mk('Done Before/01 a.flac');
    mk('Covers Only/cover.jpg');
    mk('Sidecar Only/01 a.mp3.json', '{}');
    mk('Sidecar And Cover/01 a.mp3.json', '{}');
    mk('Sidecar And Cover/cover.jpg');
    mk('Stuck Entry/01 a.flac', 'partial');
    mk('Finished Entry/01 a.flac');
    mk(`.${H('f')}.parts`);
    // every entry untouched for a day (nothing writes it) but Fresh, written now
    const old = new Date(NOW - 24 * 3600e3);
    const age = (p) => { for (const e of fs.readdirSync(p, { withFileTypes: true })) { const f = path.join(p, e.name); if (e.isDirectory()) age(f); fs.utimesSync(f, old, old); } };
    age(inc);
    mk('Fresh/01 a.flac', 'partial');
    const fresh = new Date(NOW - 5 * 60e3);
    fs.utimesSync(path.join(inc, 'Fresh/01 a.flac'), fresh, fresh);
    fs.utimesSync(path.join(inc, 'Fresh'), fresh, fresh);
    const outcomes = path.join(root, 'finish-outcomes.jsonl');
    fs.writeFileSync(outcomes, `${JSON.stringify({ contentPath: path.join(inc, 'Done Before'), imported: { scanned: 1, errors: 0 }, finishedAt: '2026-12-01T00:00:00Z' })}\n`);

    const torrents = [
        { hash: H('a'), name: 'Imported', category: 'music', state: 'stoppedUP', progress: 1, tags: 'vm-imported, vmreq-11111111' },
        { hash: H('b'), name: 'Not imported', category: 'music', state: 'stalledUP', progress: 1, tags: '' },
        { hash: H('c'), name: 'Lost race', category: 'music', state: 'stalledUP', progress: 1, tags: '' },
        { hash: H('d'), name: 'Downloading', category: 'music', state: 'downloading', progress: 0.5, added_on: ago(0.5), save_path: root, download_path: inc },
        { hash: H('e'), name: 'Stuck alone', category: 'music', state: 'metaDL', progress: 0, added_on: ago(3), content_path: path.join(inc, 'Stuck Entry') },
        { hash: H('f'), name: 'Stuck twice', category: 'music', state: 'stalledDL', progress: 0.1, added_on: ago(3), last_activity: ago(2) },
        { hash: H('1'), name: 'Stuck, sibling fine', category: 'music', state: 'metaDL', progress: 0, added_on: ago(3) },
        { hash: H('2'), name: 'Sibling', category: 'music', state: 'downloading', progress: 0.3, added_on: ago(0.2) },
        { hash: H('3'), name: 'By hand', category: 'music', state: 'metaDL', progress: 0, added_on: ago(3) },
        { hash: H('4'), name: 'Leftover', category: 'music', state: 'metaDL', progress: 0, added_on: ago(3) },
        { hash: H('9'), name: 'A film', category: 'movies', state: 'stalledUP', progress: 1 },
        { hash: H('5'), name: 'Finished Entry', category: 'movies', state: 'checkingUP', progress: 1, content_path: path.join(inc, 'Finished Entry') },
        { hash: H('6'), name: 'Gorillaz', category: '', state: 'stoppedUP', progress: 1, content_path: path.join(root, '.downloads', 'Gorillaz') },
    ];
    const removed = [];
    const categorized = [];
    const qbit = {
        async torrents() { return torrents; },
        async remove(h, o) { removed.push([h[0], o.deleteFiles]); },
        async setCategory(h, c) { categorized.push([h, c]); },
        async addTags(h, t) { categorized.push([h, t]); },
    };
    const finished = [];
    const loose = [];
    const finishService = {
        async finish(hash) {
            finished.push(hash);
            if (hash === H('c')) return { hash, skipped: 'another release of the same request finished first' };
            return { hash, imported: { scanned: 3, errors: 0 } };
        },
        async importLoose(sources, { name }) { loose.push(name); return { imported: { scanned: 2, errors: 0 } }; },
    };
    const triaged = [];
    const requests = [
        { id: '22222222', status: 'downloading', torrents: [{ hash: H('e'), title: 'Stuck alone' }] },
        { id: '33333333', status: 'downloading', stuckRetries: 2, torrents: [{ hash: H('f') }] },
        { id: '44444444', status: 'downloading', torrents: [{ hash: H('1') }, { hash: H('2') }] },
        { id: '55555555', status: 'completed', torrents: [{ hash: H('4') }] },
    ];
    const requestService = { requests, async triage(id, o) { triaged.push([id, o.action, o.hash || null]); return {}; } };
    const compression = { async probe(f) { if (fs.readFileSync(f, 'utf8') === 'partial') throw new Error('Invalid data'); return { duration: 200 }; } };
    const cleanup = new TorrentCleanup({ qbit, finishService, requestService, compression, incompleteDir: inc, outcomesPath: outcomes });

    // dry run: everything listed, nothing touched
    const dry = await cleanup.run({ dryRun: true, now: NOW });
    assert.deepStrictEqual(dry.counts, { finished: 4, incomplete: 10, stuck: 5, folders: 0 });
    assert.deepStrictEqual([removed, finished, loose, triaged], [[], [], [], []], 'a dry run changes nothing');
    const act = (part, name) => dry[part].find(i => i.name === name).action;
    assert.match(act('finished', 'Imported'), /^remove from qBittorrent, keep the files/);
    assert.match(act('finished', 'Not imported'), /^import, then leave it seeding/, 'stalledUP is still seeding (operator, Wed 16 Dec 2026)');
    assert.strictEqual(act('incomplete', 'Whole Album'), 'import 2 song(s), then delete');
    assert.match(act('incomplete', 'Half Album'), /^delete: no torrent will finish it: 1 of 2 file\(s\) do not read/);
    assert.match(act('incomplete', 'Downloading'), /^leave: still downloading \(50 %, downloading\)/);
    assert.match(act('incomplete', 'Stuck Entry'), /^leave: its torrent is stuck \(no metadata for 3 h\); Stuck deletes both/);
    assert.match(act('incomplete', 'Finished Entry'), /^leave: its torrent is finished/);
    assert.match(act('incomplete', 'Fresh'), /^leave: no torrent, but written 5 min ago/);
    assert.match(act('incomplete', 'Done Before'), /^delete: no torrent, already imported/);
    assert.strictEqual(act('incomplete', 'Covers Only'), 'delete: no torrent, no audio file');
    assert.match(act('incomplete', 'Sidecar Only'), /^delete: no torrent, only orphaned sidecars/);
    assert.strictEqual(act('incomplete', 'Sidecar And Cover'), 'delete: no torrent, no audio file');
    assert.match(act('finished', 'Gorillaz'), /^import, then remove/, 'a torrent added by hand in the music folder is cleaned up like the others');
    assert.deepStrictEqual(categorized, [], 'a dry run gives no category');
    assert.strictEqual(torrents.find(t => t.name === 'Gorillaz').category, '', "qBittorrent's list is not changed in place");
    assert.ok(fs.existsSync(path.join(inc, 'Sidecar Only')), 'a dry run deletes nothing');
    // progress: a line per step, read from where the client left off
    const prog = cleanup.progressSince(0);
    assert.strictEqual(prog.running, false);
    assert.match(prog.lines[0].text, /^Dry run: finished, incomplete, stuck/);
    assert.ok(prog.lines.some(l => /^incomplete: Half Album — delete: no torrent will finish it/.test(l.text)), 'each item is a line');
    assert.match(prog.lines[prog.lines.length - 1].text, /^Dry run done: 4 finished, 10 incomplete, 5 stuck, 0 folders$/);
    assert.deepStrictEqual(cleanup.progressSince(prog.next).lines, [], 'nothing new after next');
    // when Stuck is not ticked, the entry of a stuck torrent says so
    const noStuck = await cleanup.run({ dryRun: true, now: NOW, parts: ['incomplete'] });
    assert.match(noStuck.incomplete.find(i => i.name === 'Stuck Entry').action, /tick Stuck to delete both/);
    assert.strictEqual(cleanup.progressSince(prog.next).lines[0].text, 'Dry run: incomplete; asking qBittorrent for its torrents', 'a new run continues the count');
    assert.ok(!dry.incomplete.some(i => /\.parts$/.test(i.name)), "qBittorrent's piece files are not entries");
    assert.match(act('stuck', 'Stuck alone'), /search the request again/);
    assert.match(act('stuck', 'Stuck twice'), /fail the request/);
    assert.match(act('stuck', 'Stuck, sibling fine'), /other release of the request goes on/);
    assert.match(act('stuck', 'By hand'), /^leave: added by hand/);
    assert.match(act('stuck', 'Leftover'), /its request is completed/);
    assert.ok(!dry.finished.some(i => i.name === 'A film'), 'vault-streaming torrents are not touched');

    // parts: stuck left out, nothing of it looked at
    const some = await cleanup.run({ dryRun: true, now: NOW, parts: ['finished', 'incomplete'] });
    assert.deepStrictEqual([some.counts.stuck, some.counts.finished, some.parts], [0, 4, ['finished', 'incomplete']]);
    // an empty list is nothing, never every part (review, PR #45): Apply with no tick would otherwise remove stuck ones
    const none = await cleanup.run({ dryRun: true, now: NOW, parts: [] });
    assert.deepStrictEqual([none.parts, none.counts.stuck, none.counts.finished], [[], 0, 0]);

    // apply
    const done = await cleanup.run({ dryRun: false, now: NOW });
    for (const gone of ['Sidecar Only', 'Sidecar And Cover', 'Covers Only', 'Half Album', 'Done Before', 'Whole Album']) {
        assert.ok(!fs.existsSync(path.join(inc, gone)), `${gone} deleted`);
    }
    for (const kept of ['Downloading', 'Stuck Entry', 'Finished Entry', 'Fresh']) assert.ok(fs.existsSync(path.join(inc, kept)), `${kept} kept`);
    assert.strictEqual(done.incomplete.find(i => i.name === 'Whole Album').result, 'imported 2 file(s), 0 error(s), deleted');
    assert.deepStrictEqual(finished, [H('b'), H('c'), H('6')], 'only the torrents not imported go through the finish hook');
    assert.deepStrictEqual(categorized, [[[H('6')], 'music'], [[H('6')], ['vm-manual']]], 'the one added by hand is given category music first');
    assert.deepStrictEqual(loose, ['Whole Album'], 'only the whole, unclaimed entry is imported');
    assert.deepStrictEqual(removed.sort(), [
        [H('1'), true],    // stuck, its sibling goes on
        [H('4'), true],    // leftover of a completed request
        [H('a'), false],   // imported: files kept
        [H('6'), false],   // added by hand, imported now: files kept
        [H('f'), true],    // stuck the third time
    ].sort(), 'the lost race was removed by claimFinished; "by hand" left; reject removes its own torrent');
    assert.deepStrictEqual(triaged, [['22222222', 'reject', H('e')], ['33333333', 'fail', null]]);
    assert.strictEqual(requests[0].stuckRetries, 1);
    assert.strictEqual(done.finished.find(i => i.name === 'Lost race').result, 'lost its race to another release: removal with its files asked of qBittorrent (claimFinished)');
    assert.ok(!done.finished.concat(done.incomplete, done.stuck).some(i => i.error), 'no error');

    // an import with errors stays in qBittorrent
    removed.length = 0;
    finishService.finish = async (hash) => ({ hash, imported: { scanned: 2, errors: 1 } });
    torrents.splice(0, torrents.length, { hash: H('b'), name: 'Bad', category: 'music', state: 'stalledUP', progress: 1, tags: '' });
    const bad = await cleanup.run({ dryRun: false, now: NOW });
    assert.match(bad.finished[0].error, /kept in qBittorrent/);
    assert.deepStrictEqual(removed, []);

    // added by hand: no category and files in the music folder; vault-streaming's never
    const music = path.join(root);
    assert.ok(isHandAdded({ category: '', save_path: path.join(music, '.downloads') }, music));
    assert.ok(isHandAdded({ category: '', save_path: 'C:/Other', content_path: path.join(music, 'x') }, music));
    assert.ok(!isHandAdded({ category: 'movies', save_path: path.join(music, '.downloads') }, music), 'a category is never changed');
    assert.ok(!isHandAdded({ category: '', save_path: `${music}-films` }, music), 'a folder whose name starts the same is not inside');
    assert.ok(!isHandAdded({ category: '', save_path: 'D:/Films' }, music));

    // ── folders: .downloads, .staging, the .torrent copies ──
    {
        const { torrentHashes } = require('../src/services/torrent-cleanup');
        const froot = fs.mkdtempSync(path.join(os.tmpdir(), 'vm-folders-'));
        const fput = (rel, body = 'audio') => { const p = path.join(froot, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, body); return p; };
        const info = Buffer.from('d6:lengthi5e4:name3:abc12:piece lengthi16384e6:pieces0:e');
        const tfile = () => Buffer.concat([Buffer.from('d8:announce3:x:y4:info'), info, Buffer.from('e')]);
        const held = require('crypto').createHash('sha1').update(info).digest('hex');
        assert.deepStrictEqual(torrentHashes(tfile()).v1, held, 'the info hash is the SHA-1 of the raw info dict');
        assert.strictEqual(torrentHashes(Buffer.from('not bencode')), null);
        fput('.torrents/Held.torrent', tfile());
        fput('.torrents/Gone.torrent', Buffer.concat([Buffer.from('d4:info'), Buffer.from('d4:name5:othere'), Buffer.from('e')]));
        fput('.finished/Broken.torrent', 'garbage');
        fput('.finished/Fresh.torrent', Buffer.from('d4:infod4:name3:newee'));
        fput('.downloads/Imported Album/01 a.flac');
        fput('.downloads/Whole Album/01 a.flac');
        fput('.downloads/Seeding/01 a.flac');
        fput('.staging/abc123/Artist/Album/01 a.m4a');
        fs.mkdirSync(path.join(froot, '.staging', 'empty'), { recursive: true });
        fput('Artist/Album/keep.m4a', 'library');
        const age2 = (p) => { for (const e of fs.readdirSync(p, { withFileTypes: true })) { const f = path.join(p, e.name); if (e.isDirectory()) age2(f); fs.utimesSync(f, old, old); } };
        age2(froot);
        const fresh2 = new Date(NOW - 60e3);
        fs.utimesSync(path.join(froot, '.finished', 'Fresh.torrent'), fresh2, fresh2);
        const fout = path.join(froot, 'outcomes.jsonl');
        fs.writeFileSync(fout, `${JSON.stringify({ contentPath: path.join(froot, '.downloads', 'Imported Album'), imported: { scanned: 1, errors: 0 } })}\n`);
        const ftorrents = [{ hash: held, name: 'Held', category: 'music', state: 'uploading', progress: 1, content_path: path.join(froot, '.downloads', 'Seeding'), tags: 'vm-imported' }];
        const floose = [];
        const fFinish = { inFlight: new Set(), libraryRoot: froot, async importLoose(s, { name }) { floose.push(name); return { imported: { scanned: 1, errors: 0 } }; } };
        const fc = new TorrentCleanup({ qbit: { async torrents() { return ftorrents; } }, finishService: fFinish, requestService: { requests: [] }, compression, incompleteDir: path.join(froot, '.incomplete'), outcomesPath: fout });
        const fdry = await fc.run({ dryRun: true, now: NOW, parts: ['folders'] });
        const fact = (name) => (fdry.folders.find(i => i.name === name) || {}).action;
        assert.match(fact('.downloads\\Imported Album'), /^delete: no torrent, already imported/);
        assert.strictEqual(fact('.downloads\\Whole Album'), 'import 1 song(s), then delete');
        assert.match(fact('.downloads\\Seeding'), /^leave: its torrent is finished/);
        assert.match(fact('.staging\\abc123'), /^publish 1 song/);
        assert.strictEqual(fact('.staging\\empty'), 'delete: nothing left to publish');
        assert.strictEqual(fact('.torrents\\Gone.torrent'), 'delete: qBittorrent no longer holds this torrent');
        assert.strictEqual(fact('.torrents\\Held.torrent'), undefined, "a held torrent's copy is not listed");
        assert.strictEqual(fact('.finished\\Fresh.torrent'), undefined, 'a copy written within the hour is not listed');
        assert.match(fact('.finished\\Broken.torrent'), /^leave: not a \.torrent/);
        fFinish.inFlight.add('x');
        const busy = await fc.run({ dryRun: true, now: NOW, parts: ['folders'] });
        assert.match(busy.folders.find(i => i.name === '.staging\\abc123').action, /^leave: an import is running/);
        fFinish.inFlight.clear();
        const fdone = await fc.run({ dryRun: false, now: NOW, parts: ['folders'] });
        assert.ok(!fdone.folders.some(i => i.error), 'no error');
        assert.ok(fs.existsSync(path.join(froot, 'Artist', 'Album', '01 a.m4a')), 'the staged song is published into the library');
        assert.ok(!fs.existsSync(path.join(froot, '.staging', 'abc123')) && !fs.existsSync(path.join(froot, '.staging', 'empty')));
        assert.ok(!fs.existsSync(path.join(froot, '.torrents', 'Gone.torrent')));
        for (const kept of ['.torrents/Held.torrent', '.finished/Fresh.torrent', '.finished/Broken.torrent', '.downloads/Seeding/01 a.flac', 'Artist/Album/keep.m4a']) {
            assert.ok(fs.existsSync(path.join(froot, kept)), `${kept} kept`);
        }
        assert.ok(!fs.existsSync(path.join(froot, '.downloads', 'Imported Album')) && !fs.existsSync(path.join(froot, '.downloads', 'Whole Album')));
        assert.deepStrictEqual(floose, ['Whole Album']);
        fs.rmSync(froot, { recursive: true, force: true });
    }

    // one clean-up at a time
    cleanup.running = true;
    await assert.rejects(cleanup.run(), /is running/);
    cleanup.running = false;

    // ── Requests: pages, newest first, and Retry ──
    const rs = new RequestService({ qbit: {}, reconstructor: {}, storePath: path.join(root, 'requests.json'), autoStart: false });
    rs.requests = Array.from({ length: 120 }, (_, i) => ({ id: `r${i}`, kind: 'album', artist: 'A', album: `Al ${i}`, status: i === 119 ? 'not-found' : 'completed' }));
    rs._save = () => {};
    rs._pump = () => {};
    assert.deepStrictEqual(rs.list({ limit: 50 }).map(r => r.id).slice(0, 2), ['r119', 'r118'], 'newest first');
    assert.deepStrictEqual(rs.list({ limit: 50, offset: 50 }).map(r => r.id).slice(0, 1), ['r69']);
    assert.strictEqual(rs.list({ limit: 50, offset: 100 }).length, 20);
    assert.strictEqual(rs.list({ limit: 50, offset: 200 }).length, 0);
    assert.strictEqual(rs.count(), 120);

    assert.strictEqual(rs.retry('r5', { kind: 'album', artist: 'A', album: 'B' }).status, 409, 'a completed request is not retried');
    assert.strictEqual(rs.retry('nope', {}).status, 404);
    assert.match(rs.retry('r119', { kind: 'track', artist: 'A' }).error, /title is required/);
    const { request } = rs.retry('r119', { kind: 'track', artist: 'Atmosphere', title: 'Painting' });
    assert.deepStrictEqual([request.id, request.kind, request.title, request.album, request.status], ['r119', 'track', 'Painting', null, 'queued']);
    assert.deepStrictEqual([request.history.length, request.history[0].album, request.history[0].status], [1, 'Al 119', 'not-found'], 'the earlier attempt kept');

    fs.rmSync(root, { recursive: true, force: true });
    console.log('✓ torrent clean-up: dry run lists, apply imports / removes / requeues; requests page and retry');
}

main().catch((err) => {
    console.error(err);
    process.exit(1);
});
