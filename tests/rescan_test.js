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
    lib.cleanup();
    console.log('✓ rescans: the server keeps answering, one shared scan after; blank files are partial without ffprobe');
})().catch((err) => { console.error(err); process.exit(1); });
