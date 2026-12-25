#!/usr/bin/env node
/**
 * Imported songs matched by themselves (src/services/import-queue.js), an Embed Songs request that fails (retried,
 * then split: catalog-jobs.js), and searches by meaning one at a time (one-at-a-time.js). No network.
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { CatalogJobs } = require('../src/services/catalog-jobs');
const { ImportQueue } = require('../src/services/import-queue');
const { oneAtATime } = require('../src/services/one-at-a-time');
const record = require('../src/services/pipeline-record');

(async () => {
    const lib = fs.mkdtempSync(path.join(os.tmpdir(), 'vm-import-'));
    const mk = (rel) => { const p = path.join(lib, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, 'audio'); return p; };
    const a = mk('A/One/1.m4a'), b = mk('A/One/2.m4a'), other = mk('B/Two/1.m4a');
    const embedded = new Set();
    let indexed = false;
    let fail = () => false;
    let down = false;
    const asked = [];
    const fetchImpl = async (url, init) => {
        if (down) throw new Error('fetch failed');
        if (url.endsWith('/health')) return { ok: true };
        const { paths } = JSON.parse(init.body);
        asked.push([url.split('/').pop(), paths.length]);
        if (fail(paths)) throw new Error('fetch failed');
        const json = url.endsWith('/check') ? { items: paths.map(p => ({ path: p, status: indexed ? 'synced' : 'unknown', source: indexed ? 'local' : 'none' })) }
            : url.endsWith('/embedded') ? { missing: paths.filter(p => !embedded.has(p)) } : {};
        if (url.endsWith('/ingest')) paths.forEach(p => embedded.add(p));
        return { ok: true, json: async () => json };
    };
    const matched = [];
    const metadata = { client: { requests: 0 }, linkedEntry: () => null, async writeAlbum() { return { cover: null }; },
        async matchSingleTrack(f) { matched.push(f); return { filePath: f, metadata: { recordingMbid: 'r' }, source: 'local_db' }; } };
    let rescans = 0;
    const library = { tracks: [a, b, other].map(filePath => ({ filePath })), async rescan() { rescans++; } };
    const worker = new CatalogJobs({ libraryService: library, metadataService: metadata, raggaeUrl: 'http://gw', fetchImpl, retryMs: [1] });
    const file = path.join(lib, 'queue.json');
    let clock = 1000;
    const make = (busy = () => false) => new ImportQueue({ worker, busy, libraryService: library, file, now: () => clock });

    let q = make();
    assert.strictEqual(q.add([a, b, path.join(lib, 'gone.m4a')]), 3);
    await q.running;
    assert.deepStrictEqual(matched, [a, b], 'only the imported songs, and not a file that is gone');
    assert.strictEqual(record.get(a).matched.source, 'local');
    assert.strictEqual(record.get(a).lyrics, undefined, 'not in the media index yet: no lyrics result recorded');
    assert.deepStrictEqual(q.status().steps, { match: 0, lyrics: 2, embed: 0, check: 0 });
    assert.strictEqual(rescans, 1);
    clearTimeout(q.timer);

    q = make();                                    // a restart
    indexed = true;
    clock += 6 * 60 * 1000;
    await q.kick();
    assert.strictEqual(record.get(a).lyrics.status, 'synced');
    assert.strictEqual(record.get(a).embedded.queued, true);
    clearTimeout(q.timer);
    clock += 6 * 60 * 1000;
    await q.kick();
    assert.strictEqual(record.get(b).embedded.queued, false, 'seen embedded');
    assert.strictEqual(q.status().waiting, 0);
    const busyQ = make(() => true);
    busyQ.add([other]);
    await busyQ.running;
    assert.ok(!matched.includes(other), 'waits for a Catalog Matching job');
    clearTimeout(busyQ.timer);
    console.log('✓ imports: matched, lyrics, embedded by themselves; kept over a restart; behind the tab\'s jobs');

    // Embed Songs: one bad song fails alone; a gateway that is gone fails none
    const songs = Array.from({ length: 9 }, (_, i) => mk(`C/Three/${i}.m4a`));
    const jobs = new CatalogJobs({ libraryService: { tracks: songs.map(filePath => ({ filePath })) }, metadataService: metadata, raggaeUrl: 'http://gw', fetchImpl, retryMs: [1] });
    const end = () => new Promise(r => jobs.once('end', r));
    fail = (paths) => paths.includes(songs[4]);
    jobs.start('embed');
    let out = await end();
    assert.deepStrictEqual([out.totals.done, out.totals.failed], [8, 1]);
    assert.strictEqual(jobs.job.rows.find(r => r.error).path, songs[4]);
    down = true;
    jobs.start('embed');
    out = await end();
    assert.strictEqual(out.totals.failed, 0);
    assert.match(out.error, /does not answer: 9 song/);
    console.log('✓ embed: retried, split down to the song that fails; stopped when the gateway is gone');

    const lane = oneAtATime();
    let on = 0, most = 0;
    const job = (v) => async () => { most = Math.max(most, ++on); await new Promise(r => setTimeout(r, 5)); on--; return v; };
    assert.deepStrictEqual(await Promise.all([lane(job(1)), lane(job(2), () => true), lane(job(3))]), [1, undefined, 3], 'a caller that left is skipped');
    assert.strictEqual(most, 1);
    console.log('✓ searches by meaning: one at a time');
    fs.rmSync(lib, { recursive: true, force: true });
    process.exit(0);
})().catch((err) => { console.error(err); process.exit(1); });
