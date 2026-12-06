#!/usr/bin/env node
/**
 * Clean up torrents (src/services/torrent-cleanup.js) and the Requests tab's paging and Retry
 * (request-service list / retry). No network: qBittorrent, the finish hook and ffprobe are stand-ins.
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { TorrentCleanup, stuckReason } = require('../src/services/torrent-cleanup');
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
    mk(`.${H('f')}.parts`);
    const outcomes = path.join(root, 'finish-outcomes.jsonl');
    fs.writeFileSync(outcomes, `${JSON.stringify({ contentPath: path.join(inc, 'Done Before'), imported: { scanned: 1, errors: 0 }, finishedAt: '2026-12-01T00:00:00Z' })}\n`);

    const torrents = [
        { hash: H('a'), name: 'Imported', category: 'music', state: 'stoppedUP', progress: 1, tags: 'vm-imported, vmreq-11111111' },
        { hash: H('b'), name: 'Not imported', category: 'music', state: 'stalledUP', progress: 1, tags: '' },
        { hash: H('c'), name: 'Lost race', category: 'music', state: 'stalledUP', progress: 1, tags: '' },
        { hash: H('d'), name: 'Downloading', category: 'music', state: 'downloading', progress: 0.5, added_on: ago(0.5), save_path: root, download_path: inc },
        { hash: H('e'), name: 'Stuck alone', category: 'music', state: 'metaDL', progress: 0, added_on: ago(3) },
        { hash: H('f'), name: 'Stuck twice', category: 'music', state: 'stalledDL', progress: 0.1, added_on: ago(3), last_activity: ago(2) },
        { hash: H('1'), name: 'Stuck, sibling fine', category: 'music', state: 'metaDL', progress: 0, added_on: ago(3) },
        { hash: H('2'), name: 'Sibling', category: 'music', state: 'downloading', progress: 0.3, added_on: ago(0.2) },
        { hash: H('3'), name: 'By hand', category: 'music', state: 'metaDL', progress: 0, added_on: ago(3) },
        { hash: H('4'), name: 'Leftover', category: 'music', state: 'metaDL', progress: 0, added_on: ago(3) },
        { hash: H('9'), name: 'A film', category: 'movies', state: 'stalledUP', progress: 1 },
    ];
    const removed = [];
    const qbit = { async torrents() { return torrents; }, async remove(h, o) { removed.push([h[0], o.deleteFiles]); } };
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
    assert.deepStrictEqual(dry.counts, { finished: 3, incomplete: 7, stuck: 5 });
    assert.deepStrictEqual([removed, finished, loose, triaged], [[], [], [], []], 'a dry run changes nothing');
    const act = (part, name) => dry[part].find(i => i.name === name).action;
    assert.match(act('finished', 'Imported'), /^remove from qBittorrent, keep the files/);
    assert.match(act('finished', 'Not imported'), /^import, then remove/);
    assert.strictEqual(act('incomplete', 'Whole Album'), 'import 2 song(s)');
    assert.match(act('incomplete', 'Half Album'), /1 of 2 file\(s\) do not read/);
    assert.match(act('incomplete', 'Downloading'), /a torrent still has it/);
    assert.match(act('incomplete', 'Done Before'), /already imported/);
    assert.strictEqual(act('incomplete', 'Covers Only'), 'leave: no audio file');
    assert.match(act('incomplete', 'Sidecar Only'), /^delete: only orphaned sidecars/);
    assert.strictEqual(act('incomplete', 'Sidecar And Cover'), 'leave: no audio file', 'anything but sidecars keeps the entry');
    assert.ok(fs.existsSync(path.join(inc, 'Sidecar Only')), 'a dry run deletes nothing');
    assert.ok(!dry.incomplete.some(i => /\.parts$/.test(i.name)), "qBittorrent's piece files are not entries");
    assert.match(act('stuck', 'Stuck alone'), /search the request again/);
    assert.match(act('stuck', 'Stuck twice'), /fail the request/);
    assert.match(act('stuck', 'Stuck, sibling fine'), /other release of the request goes on/);
    assert.match(act('stuck', 'By hand'), /^leave: added by hand/);
    assert.match(act('stuck', 'Leftover'), /its request is completed/);
    assert.ok(!dry.finished.some(i => i.name === 'A film'), 'vault-streaming torrents are not touched');

    // parts: stuck left out, nothing of it looked at
    const some = await cleanup.run({ dryRun: true, now: NOW, parts: ['finished', 'incomplete'] });
    assert.deepStrictEqual([some.counts.stuck, some.counts.finished, some.parts], [0, 3, ['finished', 'incomplete']]);
    // an empty list is nothing, never every part (review, PR #45): Apply with no tick would otherwise remove stuck ones
    const none = await cleanup.run({ dryRun: true, now: NOW, parts: [] });
    assert.deepStrictEqual([none.parts, none.counts.stuck, none.counts.finished], [[], 0, 0]);

    // apply
    const done = await cleanup.run({ dryRun: false, now: NOW });
    assert.ok(!fs.existsSync(path.join(inc, 'Sidecar Only')), 'orphaned sidecars deleted');
    assert.ok(fs.existsSync(path.join(inc, 'Sidecar And Cover')), 'an entry with anything else is kept');
    assert.deepStrictEqual(finished, [H('b'), H('c')], 'only the torrents not imported go through the finish hook');
    assert.deepStrictEqual(loose, ['Whole Album'], 'only the whole, unclaimed entry is imported');
    assert.deepStrictEqual(removed.sort(), [
        [H('1'), true],    // stuck, its sibling goes on
        [H('4'), true],    // leftover of a completed request
        [H('a'), false],   // imported: files kept
        [H('b'), false],   // imported now: files kept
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
