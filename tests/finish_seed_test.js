/**
 * Operator, Wed 16 Dec 2026: imported music torrents keep seeding. REMOVE_AFTER_IMPORT is off by default, and the
 * "Download Folders Clean-up" runnable (torrent-cleanup.js, part "finished") imports a torrent still seeding but
 * leaves it in qBittorrent; one done seeding (stoppedUP / pausedUP) is removed with its files kept, as before.
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

delete process.env.REMOVE_AFTER_IMPORT;
const config = require('../src/config');
const { TorrentCleanup } = require('../src/services/torrent-cleanup');

(async () => {
    assert.strictEqual(config.REMOVE_AFTER_IMPORT, false, 'seeding after import is the default');

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vm-seed-'));
    const inc = path.join(tmp, '.incomplete');
    fs.mkdirSync(inc, { recursive: true });
    const H = (c) => c.repeat(40);
    const torrents = [
        { hash: H('a'), name: 'Seeding, imported', category: 'music', state: 'stalledUP', progress: 1, tags: 'vm-imported' },
        { hash: H('b'), name: 'Uploading, not imported', category: 'music', state: 'uploading', progress: 1, tags: '' },
        { hash: H('c'), name: 'Done seeding', category: 'music', state: 'stoppedUP', progress: 1, tags: 'vm-imported' },
        { hash: H('d'), name: 'Done seeding, not imported', category: 'music', state: 'pausedUP', progress: 1, tags: '' },
    ];
    const removed = [];
    const finished = [];
    const qbit = {
        async torrents() { return torrents; },
        async remove(h, o) { removed.push([h[0], o.deleteFiles]); },
        async setCategory() {}, async addTags() {},
    };
    const finishService = { async finish(hash) { finished.push(hash); return { hash, imported: { scanned: 4, errors: 0 } }; } };
    const cleanup = new TorrentCleanup({ qbit, finishService, requestService: { requests: [] }, compression: {}, incompleteDir: inc, outcomesPath: path.join(tmp, 'none.jsonl') });

    const dry = await cleanup.run({ dryRun: true, parts: ['finished'] });
    const act = (name) => dry.finished.find(i => i.name === name).action;
    assert.strictEqual(act('Seeding, imported'), 'leave: still seeding');
    assert.strictEqual(act('Uploading, not imported'), 'import, then leave it seeding');
    assert.strictEqual(act('Done seeding'), 'remove from qBittorrent, keep the files');
    assert.strictEqual(act('Done seeding, not imported'), 'import, then remove from qBittorrent (files kept)');

    const done = await cleanup.run({ dryRun: false, parts: ['finished'] });
    assert.deepStrictEqual(finished, [H('b'), H('d')], 'every torrent not imported is imported, seeding or not');
    assert.deepStrictEqual(removed.sort(), [[H('c'), false], [H('d'), false]].sort(), 'only torrents done seeding leave qBittorrent, files kept');
    assert.strictEqual(done.finished.find(i => i.name === 'Uploading, not imported').result, 'imported 4 file(s), left seeding');
    assert.ok(!done.finished.some(i => i.error), 'no error');

    fs.rmSync(tmp, { recursive: true, force: true });
    console.log('finish_seed_test: ok');
})().catch((e) => { console.error(e); process.exit(1); });
