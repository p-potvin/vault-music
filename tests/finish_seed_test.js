/**
 * Operator, Wed 16 Dec 2026: imported music torrents keep seeding (REMOVE_AFTER_IMPORT off by default). When
 * qBittorrent removes one at its share limit (action "Remove" keeps the files), cleanup() deletes what it left in the
 * downloads folder: only imported outcomes, only inside downloadsDir, never a torrent qBittorrent still has.
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

delete process.env.REMOVE_AFTER_IMPORT;
const config = require('../src/config');
const { FinishService, isInside } = require('../src/services/finish-service');

(async () => {
    assert.strictEqual(config.REMOVE_AFTER_IMPORT, false, 'seeding after import is the default');

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vm-seed-'));
    const downloads = path.join(tmp, '.downloads');
    const mk = (name) => { const d = path.join(downloads, name); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, 'a.flac'), 'x'); return d; };
    const gone = mk('Gone - Album');            // imported, qBittorrent removed it: swept
    const seeding = mk('Seeding - Album');      // imported, still in qBittorrent: kept
    const failed = mk('Failed - Album');        // import had errors: kept
    const outside = path.join(tmp, 'Elsewhere'); // outside downloads: never touched
    fs.mkdirSync(outside, { recursive: true });
    const now = Date.now();
    const ok = { scanned: 3, errors: 0 };
    const lines = [
        { hash: 'a'.repeat(40), name: 'Gone', contentPath: gone, imported: ok, finishedAt: new Date(now - 864e5).toISOString() },
        { hash: 'b'.repeat(40), name: 'Seeding', contentPath: seeding, imported: ok, finishedAt: new Date(now).toISOString() },
        { hash: 'c'.repeat(40), name: 'Failed', contentPath: failed, imported: { scanned: 3, errors: 1 }, finishedAt: new Date(now).toISOString() },
        { hash: 'd'.repeat(40), name: 'Outside', contentPath: outside, imported: ok, finishedAt: new Date(now).toISOString() },
    ];
    const outcomesPath = path.join(tmp, 'finish-outcomes.jsonl');
    fs.writeFileSync(outcomesPath, lines.map(l => JSON.stringify(l)).join('\n') + '\n');

    const removed = [];
    const qbit = {
        torrents: async ({ tag } = {}) => (tag ? [] : [{ hash: 'b'.repeat(40), category: 'music' }]),
        remove: async (hs) => removed.push(...hs),
    };
    const svc = new FinishService({ qbit, compression: {}, outcomesPath, downloadsDir: downloads, removeAfterImport: false });
    const names = await svc.cleanup(now);

    assert.deepStrictEqual(names, ['Gone']);
    assert.ok(!fs.existsSync(gone), 'leftover of a removed torrent is deleted');
    assert.ok(fs.existsSync(seeding), 'a seeding torrent keeps its files');
    assert.ok(fs.existsSync(failed), 'a failed import is left alone');
    assert.ok(fs.existsSync(outside), 'nothing outside the downloads folder is deleted');
    assert.deepStrictEqual(removed, [], 'nothing seeding is removed before its limits');
    assert.ok(isInside(path.join(downloads, 'x'), downloads) && !isInside(downloads, downloads));

    fs.rmSync(tmp, { recursive: true, force: true });
    console.log('finish_seed_test: ok');
})().catch((e) => { console.error(e); process.exit(1); });
