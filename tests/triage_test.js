#!/usr/bin/env node
/**
 * Music Triage (src/services/triage-service.js): qBittorrent vs the request store, files nobody owns, the daily
 * summary; and the finish service's outcome record it reads. No network, no qBittorrent.
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const triage = require('../src/services/triage-service');
const { FinishService } = require('../src/services/finish-service');

const H = (c) => c.repeat(40);
const NOW = Date.parse('2026-12-05T12:00:00Z');
const hoursAgo = (h) => new Date(NOW - h * 3600e3).toISOString();
const done = (hash, extra = {}) => ({ hash, name: `t-${hash.slice(0, 4)}`, category: 'music', progress: 1, state: 'stalledUP', tags: '', completion_on: (NOW - 5 * 3600e3) / 1000, ...extra });

async function main() {
    // ── the finish hook's log and the outcome record ──
    const log = [
        `Tue, 01 Dec 2026 18:04 ${H('a')} {"hash":"${H('a')}","skipped":"already being handled"}`,
        `Wed, 02 Dec 2026 19:58 ${H('b')} ERROR Response status code does not indicate success: 400 (Bad Request).`,
        `Sat, 05 Dec 2026 06:43 ${H('c')} {"hash":"${H('c')}","imported":{"scanned":12,"errors":0}}`,
        'garbage line',
    ].join('\r\n');
    const outcomes = `{"hash":"${H('d')}","imported":{"scanned":3,"errors":0},"finishedAt":"2026-12-04T10:00:00Z"}\n`;
    const fl = triage.parseFinishLog(log, outcomes);
    assert.strictEqual(fl.firstLine, 'Tue, 01 Dec 2026 18:04');
    assert.strictEqual(fl.byHash.get(H('a')).imported, false);
    assert.strictEqual(fl.byHash.get(H('a')).last, 'skipped: already being handled');
    assert.strictEqual(fl.byHash.get(H('b')).errors, 1);
    assert.ok(fl.byHash.get(H('c')).imported && fl.byHash.get(H('d')).imported);
    assert.strictEqual(fl.recordedSince, Date.parse('2026-12-04T10:00:00Z'));
    console.log('✓ finish log and outcome record: imports, skips and errors per hash');

    // ── Part 1: torrents ──
    const requests = [
        { id: '00000001', status: 'completed', winner: H('1'), torrents: [{ hash: H('1') }, { hash: H('2') }] },
        { id: '00000002', status: 'failed', torrents: [{ hash: H('3') }] },
        { id: '00000003', status: 'completed', winner: H('4'), torrents: [{ hash: H('4') }] },
        { id: '00000004', status: 'completed', winner: H('5'), torrents: [{ hash: H('5') }] },
    ];
    const torrents = [
        done(H('1'), { tags: 'vm-imported,vmreq-00000001' }),        // imported: nothing to do
        done(H('2'), { tags: 'vmreq-00000001' }),                    // lost the race, deletion failed
        done(H('3'), { tags: 'vmreq-00000002' }),                    // finished, nothing won
        done(H('4'), { tags: 'vmreq-00000003' }),                    // won, never imported
        done(H('5'), { tags: 'vmreq-00000004' }),                    // won, but a video
        done(H('6')),                                                // added by hand
        done(H('7'), { completion_on: (NOW - 600e3) / 1000 }),       // finished 10 min ago
        done(H('8'), { category: '' }),                              // vault-streaming's: not ours
        { hash: H('9'), name: 'dl', category: 'music', progress: 0.4, state: 'downloading', tags: '' },
    ];
    const audio = new Map([[H('2'), 10], [H('3'), 10], [H('4'), 10], [H('5'), 0], [H('6'), 12]]);
    const t1 = triage.classifyTorrents({ torrents, requests, audio, finishLog: fl, now: NOW });
    const kind = (hash) => (t1.find(f => f.hash === hash) || {}).kind;
    assert.strictEqual(kind(H('1')), undefined);
    assert.strictEqual(kind(H('2')), 'lost-race');
    assert.strictEqual(kind(H('3')), 'unclaimed');
    assert.strictEqual(kind(H('4')), 'winner-not-imported');
    assert.strictEqual(kind(H('5')), 'no-audio');
    assert.strictEqual(kind(H('6')), 'hand-added');
    assert.strictEqual(kind(H('7')), 'fresh');
    assert.strictEqual(kind(H('8')), undefined);
    assert.strictEqual(kind(H('9')), undefined);
    console.log('✓ part 1 torrents: lost race, unclaimed, winner not imported, no audio, added by hand, too fresh');

    // ── Part 1: requests ──
    const reqs = [
        { id: 'r1', artist: 'NOFX', album: 'Coaster', status: 'downloading', createdAt: hoursAgo(150) },                        // nothing in qBittorrent
        { id: 'r2', artist: 'A', album: 'B', status: 'downloading', createdAt: hoursAgo(60), torrents: [{ addedAt: hoursAgo(60) }] },
        { id: 'r3', artist: 'A', album: 'C', status: 'downloading', createdAt: hoursAgo(60), torrents: [{ addedAt: hoursAgo(60) }] },
        { id: 'r4', artist: 'A', album: 'D', status: 'downloading', createdAt: hoursAgo(10) },                                   // too young
        { id: 'r5', artist: 'A', album: 'E', status: 'completed', winner: H('a'), updatedAt: '2026-12-01T23:04:00Z' },          // gone, before the record
        { id: 'r6', artist: 'A', album: 'F', status: 'completed', winner: H('e'), updatedAt: '2026-12-05T01:00:00Z' },          // gone, recorded, never imported
        { id: 'r7', artist: 'A', album: 'G', status: 'completed', winner: H('d'), updatedAt: '2026-12-05T01:00:00Z' },          // gone, imported
        { id: 'r8', artist: 'A', album: 'H', status: 'completed', winner: H('f'), updatedAt: '2026-12-05T01:00:00Z' },          // still in qBittorrent
    ];
    const live = [
        { hash: H('b'), tags: 'vmreq-r2', state: 'metaDL', progress: 0 },
        { hash: H('c'), tags: 'vmreq-r3', state: 'downloading', progress: 0.5, dlspeed: 1000 },
        { hash: H('f'), tags: 'vmreq-r8', state: 'stalledUP', progress: 1 },
    ];
    const r1 = triage.classifyRequests({ requests: reqs, torrents: live, finishLog: fl, now: NOW });
    const rk = (id) => (r1.find(f => f.requestId === id) || {}).kind;
    assert.strictEqual(rk('r1'), 'stalled-request');
    assert.strictEqual(rk('r2'), 'stalled-request');
    assert.strictEqual(rk('r3'), undefined, 'a release still moving keeps the request');
    assert.strictEqual(rk('r4'), undefined);
    assert.strictEqual(rk('r5'), 'winner-gone-unknown', 'the poll\'s imports before the record left no trace');
    assert.strictEqual(rk('r6'), 'winner-gone');
    assert.strictEqual(rk('r7'), undefined);
    assert.strictEqual(rk('r8'), undefined);
    console.log('✓ part 1 requests: stalled 48 h, winner gone (reopened only when the record proves it)');

    // ── Part 2: files ──
    const owner = { hash: H('1'), name: 'Album A', save_path: 'G:\\Music\\.downloads', download_path: 'G:\\Music\\.incomplete', content_path: 'G:\\Music\\.downloads\\Album A' };
    const entries = [
        { path: 'G:\\Music\\.downloads\\Album A', name: 'Album A', isDir: true, newestMs: NOW - 100 * 3600e3, bytes: 5 },
        { path: 'G:\\Music\\.incomplete\\album a', name: 'album a', isDir: true, newestMs: NOW - 100 * 3600e3, bytes: 5 },
        { path: 'G:\\Music\\.downloads\\Old', name: 'Old', isDir: true, newestMs: NOW - 30 * 3600e3, bytes: 7 },
        { path: 'G:\\Music\\.downloads\\New', name: 'New', isDir: true, newestMs: NOW - 2 * 3600e3, bytes: 9 },
        { path: 'G:\\Music\\.downloads\\Empty', name: 'Empty', isDir: true, empty: true, newestMs: NOW },
        { path: `G:\\Music\\.downloads\\.${H('1')}.parts`, name: `.${H('1')}.parts`, isDir: false, newestMs: NOW },
        { path: `G:\\Music\\.downloads\\.${H('e')}.parts`, name: `.${H('e')}.parts`, isDir: false, newestMs: NOW },
    ];
    const f2 = triage.classifyFiles({ entries, torrents: [owner], now: NOW });
    const fk = (name) => (f2.find(f => path.basename(f.path) === name) || {}).kind;
    assert.strictEqual(fk('Album A'), undefined);
    assert.strictEqual(fk('album a'), undefined, 'the temp folder of a torrent is its own (case ignored)');
    assert.strictEqual(fk('Old'), 'orphan');
    assert.strictEqual(fk('New'), 'orphan-too-new');
    assert.strictEqual(fk('Empty'), 'empty-folder');
    assert.strictEqual(fk(`.${H('1')}.parts`), undefined);
    assert.strictEqual(fk(`.${H('e')}.parts`), 'orphan-parts');
    console.log('✓ part 2 files: owned, orphaned after 24 h, too new, empty folders, .parts of gone torrents');

    // ── Part 5: summary ──
    const s = triage.summarize([{ kind: 'orphan' }, { kind: 'orphan' }, { kind: 'orphan' }, { kind: 'no-audio' }], [{ orphan: 1, 'no-audio': 1 }, { orphan: 2, 'no-audio': 1 }]);
    assert.deepStrictEqual(s.counts, { orphan: 3, 'no-audio': 1 });
    assert.deepStrictEqual(s.growing, ['orphan']);
    console.log('✓ summary: counts per kind, flagged when growing two days in a row');

    // ── the finish service records every import ──
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vm-triage-'));
    const record = path.join(dir, 'finish-outcomes.jsonl');
    const qbit = { torrents: async () => [done(H('1'), { content_path: dir })], addTags: async () => {} };
    const compression = { importPaths: async () => ({ scanned: 2, compressed: 2, copied: 0, skipped: 0, errors: [], bytesBefore: 10, bytesAfter: 5, outputs: [] }) };
    const fs1 = new FinishService({ qbit, compression, outcomesPath: record });
    await fs1.finish(H('1'));
    const lines = fs.readFileSync(record, 'utf8').trim().split('\n').map(l => JSON.parse(l));
    assert.strictEqual(lines.length, 1);
    assert.strictEqual(lines[0].hash, H('1'));
    assert.strictEqual(lines[0].imported.scanned, 2);
    assert.ok(triage.parseFinishLog('', fs.readFileSync(record, 'utf8')).byHash.get(H('1')).imported);
    fs.rmSync(dir, { recursive: true, force: true });
    console.log('✓ finish service: every import is one line in finish-outcomes.jsonl, read back by the triage');
}

main().catch((err) => {
    console.error(err);
    process.exit(1);
});
