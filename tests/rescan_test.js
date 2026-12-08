/**
 * Rescans without holding the server (Tue 08 Dec 2026): Clean up's imports each ran two whole synchronous scans, and
 * with G: busy the server answered nothing for minutes. rescan() gives the event loop a turn after every song and
 * runs one more scan for everyone who asked during one. Never-written files (zeros) are partial without ffprobe.
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const lib = require('./helpers/fixture-library')({});
const { LibraryService, rescanOf } = require('../src/services/library-service');
const { startsBlank } = require('../src/services/torrent-cleanup');

(async () => {
    for (let i = 1; i <= 30; i++) lib.add(`Artist ${i % 3}/Album ${i % 5}/${String(i).padStart(2, '0')} - Song ${i}.mp3`, 64);
    const service = new LibraryService(lib.dir, [], { remote: false });

    // the event loop runs while a rescan is under way
    let ticks = 0;
    const timer = setInterval(() => { ticks++; }, 0);
    const first = service.rescan();
    assert.strictEqual(service.isScanning, true);
    // asked for twice during it: one more scan, shared
    const second = service.rescan();
    const third = service.rescan();
    assert.strictEqual(second, third, 'callers asking during a scan share the next one');
    lib.add('Late/Arrival/01 - New.mp3', 64);
    const r1 = await first;
    const r2 = await second;
    clearInterval(timer);
    assert.ok(ticks > 0, 'timers ran during the scan');
    assert.ok(r1.totalTracks >= 30, 'the first scan may or may not reach the new folder in time');
    assert.strictEqual(r2.totalTracks, 31, 'the shared scan after it sees the song added meanwhile');
    assert.strictEqual(service.tracks.length, 31);
    assert.strictEqual(service.isScanning, false);

    // the sync scan still gives the same library
    const sync = new LibraryService(lib.dir, [], { remote: false });
    assert.strictEqual(sync.scanLibrary().totalTracks, 31);
    assert.deepStrictEqual(sync.tracks.map(t => t.id).sort(), service.tracks.map(t => t.id).sort());

    // stand-ins with only scanLibrary still work
    let scanned = 0;
    await rescanOf({ scanLibrary() { scanned++; } });
    assert.strictEqual(scanned, 1);

    // blank heads
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vm-blank-'));
    const blank = path.join(dir, 'blank.flac');
    const real = path.join(dir, 'real.flac');
    const late = path.join(dir, 'late.flac');
    fs.writeFileSync(blank, Buffer.alloc(200 * 1024));
    fs.writeFileSync(real, Buffer.concat([Buffer.from('fLaC'), Buffer.alloc(100 * 1024)]));
    const tail = Buffer.alloc(100 * 1024); tail[80 * 1024] = 1;           // something written, but after the first 64 KB
    fs.writeFileSync(late, tail);
    assert.strictEqual(await startsBlank(blank), true);
    assert.strictEqual(await startsBlank(real), false);
    assert.strictEqual(await startsBlank(late), true, 'only the head counts');
    fs.rmSync(dir, { recursive: true, force: true });

    // review, PR #67: a probe cut by the timeout keeps the entry for a later run; a file that does not read deletes it
    const { TorrentCleanup } = require('../src/services/torrent-cleanup');
    const inc = fs.mkdtempSync(path.join(os.tmpdir(), 'vm-inc-'));
    const old = Date.now() - 3 * 60 * 60 * 1000;
    const entry = (name, files) => {
        const d = path.join(inc, name);
        fs.mkdirSync(d);
        for (const f of files) { const p = path.join(d, f); fs.writeFileSync(p, Buffer.from('fLaC' + f)); fs.utimesSync(p, old / 1000, old / 1000); }
        fs.utimesSync(d, old / 1000, old / 1000);
        return d;
    };
    const slowDir = entry('Slow Album', ['01 slow.flac', '02 fine.flac']);
    const badDir = entry('Bad Album', ['01 bad.flac', '02 fine.flac']);
    const compression = {
        async probe(f) {
            if (/slow/.test(f)) { const e = new Error('Command failed'); e.killed = true; e.signal = 'SIGTERM'; throw e; }
            if (/bad/.test(f)) throw new Error('Invalid data found when processing input');
            return { duration: 200 };
        },
    };
    const cleanup = new TorrentCleanup({ qbit: {}, finishService: {}, requestService: {}, compression, incompleteDir: inc, outcomesPath: path.join(inc, 'none.jsonl') });
    const items = await cleanup._incomplete([], false);
    const act = (n) => items.find(i => i.name === n).action;
    assert.match(act('Slow Album'), /^leave: 1 of 2 file\(s\) took over 20 s to read/);
    assert.ok(fs.existsSync(slowDir), 'a timeout never deletes');
    assert.match(act('Bad Album'), /^delete: no torrent will finish it: 1 of 2/);
    assert.ok(!fs.existsSync(badDir));
    fs.rmSync(inc, { recursive: true, force: true });

    // review, PR #67: in remote mode too, a rescan asked for during a scan waits for one that starts after it
    let answer = [];
    let release;
    let fetches = 0;
    const remote = new LibraryService(lib.dir, [], {
        remote: true, raggaeUrl: 'http://raggae.test',
        fetchImpl: async () => {
            fetches++;
            const items = answer;
            if (fetches === 1) await new Promise(r => { release = r; });
            return new Response(JSON.stringify({ items }), { status: 200 });
        },
    });
    const firstRemote = remote.scanRemote();
    answer = [{ vw_id: 'a'.repeat(16), path: 'G:\\Music\\A\\B\\01 x.m4a', title: 'x', artist: 'A', album: 'B' }];
    const waiting = remote.rescan();
    let done = false;
    waiting.then(() => { done = true; });
    await new Promise(setImmediate);
    assert.strictEqual(done, false, 'it waits for the running scan, then one more');
    release();
    await firstRemote;
    await waiting;
    assert.strictEqual(fetches, 2);
    assert.strictEqual(remote.tracks.length, 1, 'the follow-up scan sees what changed');
    lib.cleanup();
    console.log('✓ rescans: the server keeps answering, one shared scan after; blank files are partial without ffprobe');
})().catch((err) => { console.error(err); process.exit(1); });
