/**
 * Operator, Wed 09 Dec 2026: a torrent's songs are processed into a staging folder and published into the library
 * together once every song is done; the torrent is then removed with its files at once (no seeding). Extras only
 * embedded still wait (cleanup). publishStaged keeps <artist>\<album>, the sidecars, and never overwrites the library.
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { FinishService, publishStaged, IMPORTED_TAG } = require('../src/services/finish-service');

(async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vm-stage-'));
    const lib = path.join(tmp, 'Music');
    const stagingRoot = path.join(lib, '.staging');

    // publishStaged on its own
    const stage = path.join(stagingRoot, 'one');
    fs.mkdirSync(path.join(stage, 'Band', 'Album'), { recursive: true });
    fs.writeFileSync(path.join(stage, 'Band', 'Album', '01 A.m4a'), 'new');
    fs.writeFileSync(path.join(stage, 'Band', 'Album', '01 A.m4a.json'), '{}');
    fs.writeFileSync(path.join(stage, 'Band', 'Album', '.02 B.vwtmp.m4a'), 'half');
    fs.mkdirSync(path.join(lib, 'Band', 'Album'), { recursive: true });
    fs.writeFileSync(path.join(stage, 'Band', 'Album', '03 C.m4a'), 'staged');
    fs.writeFileSync(path.join(lib, 'Band', 'Album', '03 C.m4a'), 'kept');
    const out = publishStaged(stage, lib, [path.join(stage, 'Band', 'Album', '01 A.m4a')]);
    assert.deepStrictEqual(out, [path.join(lib, 'Band', 'Album', '01 A.m4a')], 'outputs are library paths');
    assert.strictEqual(fs.readFileSync(out[0], 'utf8'), 'new');
    assert.ok(fs.existsSync(`${out[0]}.json`), 'the sidecar moves along');
    assert.strictEqual(fs.readFileSync(path.join(lib, 'Band', 'Album', '03 C.m4a'), 'utf8'), 'kept', 'the library copy is never overwritten');
    assert.ok(!fs.existsSync(path.join(lib, 'Band', 'Album', '.02 B.vwtmp.m4a')), 'an unfinished encode is not published');
    assert.ok(!fs.existsSync(stage), 'the staging folder is removed');

    // finish(): staged, published whole, torrent removed
    const h = 'd'.repeat(40);
    const calls = [];
    const torrents = [{ hash: h, name: 'Band - Two', category: 'music', state: 'stalledUP', progress: 1, content_path: 'x', tags: '' }];
    const qbit = {
        torrents: async ({ tag } = {}) => torrents.filter(t => !tag || t.tags.split(', ').includes(tag)),
        remove: async (hs, o) => calls.push(['remove', hs, o]),
        addTags: async (hs, tags) => { calls.push(['tag', hs, tags]); torrents[0].tags = tags.join(', '); },
    };
    let seenDuring = null;
    const compression = {
        importPaths: async (paths, o) => {
            calls.push(['import', o.libraryRoot, o.finalRoot]);
            const dir = path.join(o.libraryRoot, 'Band', 'Two');
            fs.mkdirSync(dir, { recursive: true });
            const outputs = ['1.m4a', '2.m4a'].map(n => { const f = path.join(dir, n); fs.writeFileSync(f, n); return f; });
            seenDuring = fs.existsSync(path.join(lib, 'Band', 'Two'));
            return { scanned: 2, compressed: 2, copied: 0, skipped: 0, errors: [], bytesBefore: 10, bytesAfter: 5, outputs };
        },
    };
    const processed = [];
    const svc = new FinishService({ qbit, compression, libraryRoot: lib, stagingRoot, removeAfterImport: true,
        postDownloadProcessor: { processFiles: async (f) => { processed.push(...f); return { processedCount: f.length }; } } });
    const done = await svc.finish(h);
    const imp = calls.find(c => c[0] === 'import');
    assert.strictEqual(imp[1], path.join(stagingRoot, h), 'processed into the staging folder');
    assert.strictEqual(imp[2], lib, 'skips songs the library already has');
    assert.strictEqual(seenDuring, false, 'nothing in the library while the songs are processed');
    assert.deepStrictEqual(processed, [path.join(lib, 'Band', 'Two', '1.m4a'), path.join(lib, 'Band', 'Two', '2.m4a')], 'tagged where they live now');
    assert.deepStrictEqual(calls.find(c => c[0] === 'remove'), ['remove', [h], { deleteFiles: true }], 'removed with its files, no seeding');
    assert.ok(done.removed);
    assert.deepStrictEqual(calls.find(c => c[0] === 'tag')[2], [IMPORTED_TAG]);

    // cleanup(): any imported torrent goes, share limits or not (a removal that failed is tried again)
    calls.length = 0;
    torrents[0].tags = IMPORTED_TAG;
    Object.assign(torrents[0], { ratio: 0.1, max_ratio: 2, seeding_time: 10, max_seeding_time: 1440 });
    assert.deepStrictEqual(await svc.cleanup(), ['Band - Two']);

    // extras only embedded (importExtras: false): the torrent waits for them, not removed at import
    calls.length = 0;
    torrents[0].tags = '';
    const svc2 = new FinishService({ qbit, compression, libraryRoot: lib, stagingRoot, removeAfterImport: true, importExtras: false,
        select: async () => ({ keep: ['a'], extras: ['b'] }) });
    svc2.audioFiles = async () => ['a', 'b'];
    await svc2.finish(h);
    assert.ok(!calls.some(c => c[0] === 'remove'), 'extras still to embed: kept for cleanup()');

    fs.rmSync(tmp, { recursive: true, force: true });
    console.log('✓ finish staging: songs staged, album published whole, torrent removed at import; cleanup takes any imported torrent');
    console.log('\nALL FINISH STAGING TESTS PASSED');
})().catch((err) => { console.error(err); process.exit(1); });
