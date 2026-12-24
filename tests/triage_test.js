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
const { RequestService } = require('../src/services/request-service');
const { TriageActions } = require('../src/services/triage-actions');
const { CoverService } = require('../src/services/cover-service');
const { TagCheckService, compareTrack, sameTitle } = require('../src/services/tag-check-service');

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
    // the staging folder: reported once untouched an hour, never recycled; fresh ones are being processed
    const st = triage.classifyStaging({ now: NOW, torrents: [{ hash: 'e'.repeat(40) }], entries: [
        { path: 'S/fresh', name: 'loose-1', isDir: true, newestMs: NOW - 10 * 60 * 1000, bytes: 5 },
        { path: 'S/old', name: 'e'.repeat(40), isDir: true, newestMs: NOW - 5 * 3600 * 1000, bytes: 9 },
        { path: 'S/empty', name: 'x', isDir: true, empty: true, newestMs: NOW - 5 * 3600 * 1000 } ] });
    assert.deepStrictEqual(st.map(f => [f.kind, f.action]), [['staging-leftover', 'report'], ['empty-folder', 'remove']]);
    assert.ok(/still in qBittorrent/.test(st[0].reason));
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
    const sb = triage.summarize([], [{ 'songs-not-embedded': 100 }, { 'songs-not-embedded': 120 }], { 'songs-not-embedded': 138, 'lyrics-unchecked': 5 });
    assert.deepStrictEqual(sb.counts, { 'songs-not-embedded': 138, 'lyrics-unchecked': 5 });
    assert.deepStrictEqual(sb.growing, ['songs-not-embedded'], 'a backlog growing two days in a row is flagged');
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

    // ── cleanup waits for a torrent's extras to be embedded (Part 3) ──
    const seeded = (hash, daysAgo) => done(hash, { tags: 'vm-imported', max_ratio: 2, ratio: 2.1, completion_on: (NOW - daysAgo * 86400e3) / 1000 });
    const pool = [seeded(H('1'), 1), seeded(H('2'), 1), seeded(H('3'), 5)];
    const removed = [];
    const posts = [];
    const cq = { torrents: async () => pool, remove: async (hashes) => removed.push(...hashes) };
    const fetchStub = async (url, opts) => {
        const body = JSON.parse(opts.body);
        posts.push([url.replace(/^.*\/v1/, '/v1'), body]);
        if (url.endsWith('/v1/songs/embedded')) return { ok: true, json: async () => ({ missing: body.paths.filter(p => p.includes('missing')) }) };
        return { ok: true, json: async () => ({ accepted: (body.extras || []).length }) };
    };
    const extrasBy = { [H('1')]: ['G:\\x\\missing.flac', 'G:\\x\\ok.flac'], [H('2')]: ['G:\\y\\ok.flac'], [H('3')]: ['G:\\z\\missing.flac'] };
    const cs = new FinishService({ qbit: cq, compression, songVectors: fetchStub });
    cs.extrasOf = async (t) => extrasBy[t.hash];
    await cs.cleanup(NOW);
    assert.deepStrictEqual(removed.sort(), [H('2'), H('3')].sort(), 'all embedded, or past the 4 days: deleted');
    const reposted = posts.filter(([u]) => u === '/v1/songs/ingest');
    assert.deepStrictEqual(reposted.map(([, b]) => b.extras), [['G:\\x\\missing.flac']], 'the missing extra is posted again');
    await cs.cleanup(NOW + 600e3);                                     // 10 min later: still waiting, not posted again
    assert.strictEqual(posts.filter(([u]) => u === '/v1/songs/ingest').length, 1);
    assert.strictEqual(cs.waiting.get(H('1')).missing, 1);
    const off = new FinishService({ qbit: { torrents: async () => [seeded(H('4'), 1)], remove: async (h) => removed.push(...h) } });
    await off.cleanup(NOW);
    assert.ok(removed.includes(H('4')), 'without song vectors nothing waits');
    const down = new FinishService({ qbit: { torrents: async () => [seeded(H('5'), 1)], remove: async (h) => removed.push(...h) },
        songVectors: async () => { throw new Error('gateway down'); } });
    down.extrasOf = async () => ['G:\\q\\a.flac'];
    await down.cleanup(NOW);
    assert.ok(!removed.includes(H('5')), 'a gateway that cannot answer: the torrent waits');
    console.log('✓ cleanup: a torrent waits for its extras (posted again once a day), deleted anyway after 4 days');

    // ── Part 3 findings ──
    const p3 = triage.extrasFindings([
        { torrent: { hash: H('1'), name: 'a' }, missing: ['x.flac', 'y.flac'] },
        { torrent: { hash: H('2'), name: 'b' }, missing: [] },
        { torrent: { hash: H('3'), name: 'c' }, missing: null },
    ]);
    assert.deepStrictEqual(p3.map(f => f.kind), ['extras-not-embedded', 'extras-unknown']);
    assert.deepStrictEqual(p3[0].missing, ['x.flac', 'y.flac']);
    const p3f = triage.failureFindings([{ path: 'G:\\a.flac', kind: 'extra', error: 'bad', at: '2026-12-05T10:00:00Z' }]);
    assert.strictEqual(p3f[0].kind, 'ingest-failure');
    console.log('✓ part 3: extras not embedded, gateway unsure, ingest failures');

    // ── the request triage route's service side: fail, requeue, reject (release kept out of the next search) ──
    const store = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'vm-req-')), 'requests.json');
    const rq = { removed: [], remove: async (h) => rq.removed.push(...h) };
    const rs = new RequestService({ qbit: rq, storePath: store, autoStart: false });
    rs._pump = async () => {};
    const base = { kind: 'track', artist: 'Nirvana', title: 'Where Did You Sleep Last Night', status: 'completed', children: [] };
    rs.requests.push({ ...base, id: 'aaaaaaa1', hash: H('5'), winner: H('5'), torrents: [{ hash: H('5'), title: 'Nirvana.2160p.HDR' }] },
        { ...base, id: 'aaaaaaa2', status: 'downloading' }, { ...base, id: 'aaaaaaa3', winner: H('6'), hash: H('6') });
    await rs.triage('aaaaaaa1', { action: 'reject', reason: 'no audio', hash: H('5') });
    const rj = rs.get('aaaaaaa1');
    assert.strictEqual(rj.status, 'queued');
    assert.deepStrictEqual(rj.excluded, ['Nirvana.2160p.HDR']);
    assert.deepStrictEqual(rq.removed, [H('5')]);
    assert.strictEqual(rj.winner, null);
    await rs.triage('aaaaaaa2', { action: 'fail', reason: 'stalled' });
    assert.strictEqual(rs.get('aaaaaaa2').status, 'failed');
    await rs.triage('aaaaaaa3', { action: 'requeue', reason: 'winner gone' });
    assert.strictEqual(rs.get('aaaaaaa3').status, 'queued');
    assert.strictEqual(await rs.triage('nope', { action: 'fail' }), null);
    await assert.rejects(rs.triage('aaaaaaa2', { action: 'explode' }));
    const grabbed = [];
    rs._addCandidate = async (r, x) => grabbed.push(x.title);
    await rs._grab(rj, [{ title: 'Nirvana.2160p.HDR', magnetUrl: 'm1', seeders: 9 }, { title: 'Nirvana - Unplugged FLAC', magnetUrl: 'm2', seeders: 3 }]);
    assert.deepStrictEqual(grabbed, ['Nirvana - Unplugged FLAC'], 'a rejected release is not taken again');
    console.log('✓ requests: the triage fails, requeues, or rejects a release and searches again without it');

    // ── actions: each finding to one call ──
    const calls = [];
    const afetch = async (url, opts) => {
        calls.push([url.replace(/^https?:\/\/[^/]+/, ''), JSON.parse(opts.body)]);
        const out = url.endsWith('/downloads/finished') ? { imported: { scanned: 3, errors: 0 } } : url.endsWith('/ingest') ? { accepted: 2 } : { request: {} };
        return { ok: true, status: 200, text: async () => JSON.stringify(out) };
    };
    const recycled = [];
    const aq = { removed: [], remove: async (h, o) => aq.removed.push([h[0], o.deleteFiles]) };
    const coverCalls = [];
    const actions = new TriageActions({ qbit: aq, fetchImpl: afetch, recycleImpl: async (p) => recycled.push(p),
        covers: { apply: async (f) => { coverCalls.push(f.kind); return { done: 4, errors: [] }; } } });
    const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vm-empty-'));
    const results = {};
    for (const f of [
        { kind: 'unclaimed', hash: H('1') }, { kind: 'hand-added', hash: H('2') }, { kind: 'lost-race', hash: H('3') },
        { kind: 'no-audio', hash: H('4'), requestId: 'r1', reason: 'video' }, { kind: 'no-audio', hash: H('4') },
        { kind: 'stalled-request', requestId: 'r2', reason: 's' }, { kind: 'winner-gone', requestId: 'r3', reason: 'g' },
        { kind: 'orphan', path: 'G:\\o' }, { kind: 'orphan-parts', path: 'G:\\p.parts' }, { kind: 'empty-folder', path: emptyDir },
        { kind: 'extras-not-embedded', missing: ['G:\\x.flac'] }, { kind: 'cover-kept', path: 'G:\\Music\\A' },
        { kind: 'winner-gone-unknown' }, { kind: 'orphan-too-new', path: 'G:\\n' }, { kind: 'cover-miss' },
    ]) results[`${f.kind}${f.requestId ? '+r' : ''}`] = await actions.apply(f);
    assert.strictEqual(results.unclaimed, 'imported 3 file(s), 0 error(s)');
    assert.deepStrictEqual(aq.removed, [[H('3'), true]]);
    assert.deepStrictEqual(calls.filter(([u]) => u.includes('/triage')).map(([u, b]) => [u, b.action]),
        [['/api/v1/requests/r1/triage', 'reject'], ['/api/v1/requests/r2/triage', 'fail'], ['/api/v1/requests/r3/triage', 'requeue']]);
    assert.strictEqual(results['no-audio'], null, 'no request: reported only');
    assert.deepStrictEqual(recycled, ['G:\\o', 'G:\\p.parts'], 'orphans go to the recycle bin');
    assert.ok(!fs.existsSync(emptyDir));
    assert.deepStrictEqual(calls.find(([u]) => u === '/v1/songs/ingest')[1], { extras: ['G:\\x.flac'] });
    assert.deepStrictEqual(coverCalls, ['cover-kept']);
    for (const k of ['winner-gone-unknown', 'orphan-too-new', 'cover-miss']) assert.strictEqual(results[k], null, `${k}: report only`);
    console.log('✓ actions: finish hook, deletions, request changes, recycle bin, extras re-posted, covers; reports left alone');

    // ── covers: what each album folder needs, and applying it ──
    const lib = fs.mkdtempSync(path.join(os.tmpdir(), 'vm-lib-'));
    const mk = (rel, body = 'x') => { const p = path.join(lib, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, body); return p; };
    mk('A\\Folder Pic\\01.m4a'); mk('A\\Folder Pic\\cover.jpg', 'jpg');
    mk('A\\Kept\\01.m4a'); mk('A\\Kept\\02.mp3'); mk('A\\Kept\\album.json', JSON.stringify({ musicbrainz: { releaseMbid: 'rel-kept' } }));
    mk('A\\Miss\\01.flac'); mk('A\\Miss\\album.json', JSON.stringify({ tracks: [{ releaseMbid: 'rel-miss' }] }));
    mk('A\\Nothing\\01.m4a');
    mk('A\\Done\\01.m4a'); mk('A\\Done\\cover.jpg', 'jpg');
    mk('A\\Embedded Only\\01.m4a');
    mk('A\\Opus\\01.opus');
    mk('A\\Unknown Album\\01.m4a'); mk('A\\Unknown Album\\cover.jpg', 'jpg');
    mk('.downloads\\T\\01.m4a');
    const pics = new Set([path.join(lib, 'A\\Done\\01.m4a'), path.join(lib, 'A\\Embedded Only\\01.m4a')]);
    const cfetch = async (url) => (url.includes('rel-kept') && url.includes('fetch=false')
        ? { ok: true, arrayBuffer: async () => Buffer.from('JPEGDATA') } : { ok: false, status: 404 });
    const cs2 = new CoverService({ roots: [lib], exclude: [], fetchImpl: cfetch, raggaeUrl: 'http://raggae' });
    cs2.hasPicture = async (f) => { cs2.cache[f] = [0, 0, pics.has(f)]; return pics.has(f); };
    const embedded = [];
    cs2.embed = async (f, pic) => { embedded.push([path.relative(lib, f), path.basename(pic)]); pics.add(f); };
    const cf = await cs2.inspect();
    const byDir = Object.fromEntries(cf.map(f => [path.relative(lib, f.path), f.kind]));
    assert.deepStrictEqual(byDir, {
        'A\\Folder Pic': 'cover-not-embedded', 'A\\Kept': 'cover-kept', 'A\\Miss': 'cover-miss',
        'A\\Nothing': 'cover-no-release', 'A\\Embedded Only': 'cover-file-missing', 'A\\Unknown Album': 'cover-mixed-folder',
    }, 'Done is whole, Opus cannot carry a picture, dot folders are not the library');
    const keptF = cf.find(f => f.kind === 'cover-kept');
    assert.strictEqual(keptF.files, 2);
    const res = await cs2.apply(keptF);
    assert.strictEqual(res.done, 2);
    assert.strictEqual(fs.readFileSync(path.join(lib, 'A\\Kept\\cover.jpg'), 'utf8'), 'JPEGDATA');
    await cs2.apply(cf.find(f => f.kind === 'cover-not-embedded'));
    assert.deepStrictEqual(embedded.sort(), [['A\\Folder Pic\\01.m4a', 'cover.jpg'], ['A\\Kept\\01.m4a', 'cover.jpg'], ['A\\Kept\\02.mp3', 'cover.jpg']]);
    fs.rmSync(lib, { recursive: true, force: true });
    console.log('✓ covers: folder picture embedded, kept cover written then embedded, misses and no release reported');

    // ── Part 6: imported songs against their MusicBrainz recording ──
    const rec = { name: 'Who I’ll Never Be', length: 200000, artist: 'Sam & Dave' };
    assert.deepStrictEqual(compareTrack({ title: "Who I'll never be", artist: 'Sam & Dave', duration: 204 }, rec), [], 'folded titles, 4 s apart');
    assert.deepStrictEqual(compareTrack({ title: 'Who I’ll Never Be (Remastered 2011)', artist: 'Sam', duration: 196 }, rec), [], 'a suffix, the first name');
    assert.deepStrictEqual(compareTrack({ title: 'Other Song', artist: 'Someone Else', duration: 260 }, rec),
        ['title "Other Song" vs "Who I’ll Never Be"', 'artist "Someone Else" vs "Sam & Dave"', 'duration 4:20 vs 3:20']);
    assert.strictEqual(sameTitle('One', 'One More Time'), false, 'a prefix is not the same song');
    assert.strictEqual(sameTitle('Face the Wall (Dark-Side Mix)', 'Face the Wall (Bright‐Side mix)'), false, 'two versions');
    assert.strictEqual(sameTitle('Song - Radio Edit', 'Song'), true);
    assert.strictEqual(sameTitle('Cool (Jayda G Remix) [Mixed]', 'Cool (Jayda G remix)'), true, 'one suffix more');
    assert.strictEqual(sameTitle('XO / The Host (Album Version (Explicit))', 'XO / The Host'), true, 'nested brackets');
    assert.strictEqual(sameTitle('ROCKSTAR (feat. Roddy Ricch) - BLM REMIX', 'ROCKSTAR (BLM REMIX)'), true);
    assert.deepStrictEqual(compareTrack({ title: '', artist: '', duration: 500 }, { name: 'X', length: null, artist: 'Y' }), [], 'nothing to compare');

    const tlib = fs.mkdtempSync(path.join(os.tmpdir(), 'vm-tags-'));
    const M = (c) => `${c.repeat(8)}-${c.repeat(4)}-${c.repeat(4)}-${c.repeat(4)}-${c.repeat(12)}`;
    const album = (dir, tracks) => {
        fs.mkdirSync(path.join(tlib, dir), { recursive: true });
        for (const t of tracks) if (t.file && !t.gone) fs.writeFileSync(path.join(tlib, dir, t.file), 'audio');
        fs.writeFileSync(path.join(tlib, dir, 'album.json'), JSON.stringify({ tracks }));
    };
    album('A\\Good', [{ file: '01.m4a', recordingMbid: M('a') }, { file: '02.m4a', recordingMbid: M('b') }, { file: '03.m4a', recordingMbid: M('c'), gone: true }]);
    album('A\\.hidden', [{ file: '01.m4a', recordingMbid: M('d') }]);
    album('A\\No Mbid', [{ file: '01.m4a', recordingMbid: 'not-an-mbid' }]);
    const queried = [];
    const sqlFetch = async (url, init) => {
        const { params } = JSON.parse(init.body);
        queried.push(...params);
        const rows = { [M('a')]: [M('a'), 'Song A', 180000, 'Artist'] };
        return { ok: true, json: async () => ({ columns: ['gid', 'name', 'length', 'artist'], rows: params.filter(p => rows[p]).map(p => rows[p]) }) };
    };
    const probes = { '01.m4a': { title: 'Song A', artist: 'Artist', duration: 240 } };
    const tcache = path.join(tlib, 'tag-cache.json');
    const tc = new TagCheckService({ roots: [tlib], exclude: [], fetchImpl: sqlFetch, raggaeUrl: 'http://raggae', cachePath: tcache, probeImpl: async (f) => probes[path.basename(f)] });
    const tf = await tc.inspect();
    assert.deepStrictEqual(tf.map(f => [path.relative(tlib, f.path), f.kind, f.reason]), [
        ['A\\Good\\01.m4a', 'tag-mismatch', 'duration 4:00 vs 3:00'],
        ['A\\Good\\02.m4a', 'tag-recording-unknown', 'the matched recording is not in the local MusicBrainz copy (not checked on musicbrainz.org)'],
    ], 'missing files, dot folders and bad MBIDs left out');
    assert.deepStrictEqual(queried.sort(), [M('a'), M('b')]);
    queried.length = 0;
    const tc2 = new TagCheckService({ roots: [tlib], exclude: [], fetchImpl: sqlFetch, raggaeUrl: 'http://raggae', cachePath: tcache, probeImpl: async () => { throw new Error('probed again'); } });
    assert.strictEqual((await tc2.inspect()).length, 2, 'the cache answers the second run');
    assert.deepStrictEqual(queried, [], 'recordings cached by MBID');
    const tdown = new TagCheckService({ roots: [tlib], exclude: [], raggaeUrl: 'http://raggae', fetchImpl: async () => ({ ok: false, status: 503 }) });
    await assert.rejects(tdown.inspect(), /HTTP 503/, 'gateway down: nothing checked');
    assert.strictEqual(await new TriageActions({}).apply(tf[0]), null, 'report only');
    fs.rmSync(tlib, { recursive: true, force: true });
    console.log('✓ tags: imported songs compared with their recording (title, artist, ±5 s), cached, report only');
}

main().catch((err) => {
    console.error(err);
    process.exit(1);
});
