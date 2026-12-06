#!/usr/bin/env node
/**
 * Request origins (docs/PLAN-20261205-CATALOG-MATCHING.md, phase 4): the asked-for songs take the request's origin,
 * extras are imported as catalog_requested instead of deleted, a weaker origin never replaces a stronger one, and a
 * request for an extra already on disk promotes it with no download. No network.
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const record = require('../src/services/pipeline-record');
const { FinishService, IMPORTED_TAG, EXTRAS_TAG } = require('../src/services/finish-service');
const { RequestService } = require('../src/services/request-service');

const H = 'a'.repeat(40);

async function main() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vm-origins-'));
    const song = (rel) => { const p = path.join(root, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, 'audio'); return p; };

    // ── origins: default, precedence, force ──
    const s = song('lib/A/B/01 x.m4a');
    assert.strictEqual(record.originOf(record.get(s)), 'user_requested', 'a song from before origins is the operator\'s');
    assert.strictEqual(record.setOrigin(s, 'catalog_requested'), 'catalog_requested');
    assert.strictEqual(record.setOrigin(s, 'tastes_build_requested'), 'tastes_build_requested', 'stronger replaces weaker');
    assert.strictEqual(record.setOrigin(s, 'catalog_requested'), 'tastes_build_requested', 'weaker never replaces stronger');
    assert.strictEqual(record.setOrigin(s, 'catalog_requested', { force: true }), 'catalog_requested');
    assert.throws(() => record.setOrigin(s, 'nope'), /origin must be one of/);

    assert.strictEqual(RequestService.originOf('taste-pages'), 'tastes_build_requested');
    assert.strictEqual(RequestService.originOf('vault-music-desktop'), 'user_requested');
    assert.strictEqual(RequestService.originOf(null), 'user_requested');

    // ── the finish hook: asked-for songs with the request's origin, extras imported as catalog_requested ──
    const dl = path.join(root, '.downloads', 'Artist - Discography');
    const files = ['Album One/01 a.flac', 'Album One/02 b.flac', 'Album Two/01 c.flac'].map(f => song(path.join('.downloads', 'Artist - Discography', f)));
    const out = (f) => path.join(root, 'lib', 'Artist', path.basename(path.dirname(f)), path.basename(f).replace(/\.flac$/, '.m4a'));
    const compression = {
        calls: [],
        async importPaths(paths) {
            this.calls.push(paths);
            const outputs = paths.map(p => { const o = out(p); fs.mkdirSync(path.dirname(o), { recursive: true }); fs.writeFileSync(o, 'aac'); return o; });
            return { scanned: paths.length, compressed: paths.length, copied: 0, skipped: 0, errors: [], bytesBefore: 0, bytesAfter: 0, outputs, results: [] };
        },
        collect: () => files,
    };
    const tags = [];
    const qbit = {
        async torrents() { return [{ hash: H, name: 'Artist - Discography', category: 'music', state: 'stalledUP', progress: 1, content_path: dl, save_path: path.dirname(dl) }]; },
        async addTags(h, t) { tags.push(...t); },
    };
    const finish = new FinishService({
        qbit, compression,
        select: async () => ({ keep: files.slice(0, 2), extras: files.slice(2) }),
        origin: () => ({ origin: 'tastes_build_requested', request: 'abcd1234' }),
    });
    finish.audioFiles = async () => files;
    const o = await finish.finish(H);
    assert.deepStrictEqual(compression.calls, [files.slice(0, 2), files.slice(2)], 'asked-for songs first, then the extras');
    assert.strictEqual(o.origin, 'tastes_build_requested');
    assert.deepStrictEqual(o.extrasImported, { scanned: 1, errors: 0, outputs: 1 });
    assert.strictEqual(record.get(out(files[0])).origin, 'tastes_build_requested');
    assert.strictEqual(record.get(out(files[0])).originRequest, 'abcd1234');
    assert.strictEqual(record.get(out(files[2])).origin, 'catalog_requested', 'the extra is a library song, greyed out');
    assert.deepStrictEqual(tags, [IMPORTED_TAG, EXTRAS_TAG]);

    // importExtras: false keeps the old way (extras only embedded, left with the torrent)
    compression.calls = [];
    const old = new FinishService({ qbit, compression, select: async () => ({ keep: files.slice(0, 2), extras: files.slice(2) }), importExtras: false });
    old.audioFiles = async () => files;
    const o2 = await old.finish(H);
    assert.deepStrictEqual(compression.calls, [files.slice(0, 2)]);
    assert.strictEqual(o2.extrasImported, undefined);
    assert.strictEqual(o2.origin, 'user_requested', 'no origin hook: the operator\'s');

    // ── a request for an extra already in the library: promoted at once, no download ──
    const rs = new RequestService({ qbit: {}, reconstructor: {}, storePath: path.join(root, 'requests.json'), autoStart: false });
    const extra = { id: 't1', title: 'C', artist: 'Artist', album: 'Album Two', albumId: 'al2', filePath: out(files[2]), origin: 'catalog_requested' };
    const mine = { id: 't2', title: 'A', artist: 'Artist', album: 'Album One', albumId: 'al1', filePath: out(files[0]), origin: 'user_requested' };
    const lib = { tracks: [extra, mine], albums: new Map([['al2', { artist: 'Artist' }], ['al1', { artist: 'Artist' }]]) };
    assert.deepStrictEqual(rs.promoteInLibrary({ kind: 'track', artist: 'artist', title: 'c', source: 'vault-music-desktop' }, lib).map(t => t.id), ['t1'], 'case and punctuation do not matter');
    assert.strictEqual(extra.origin, 'user_requested');
    assert.strictEqual(record.get(extra.filePath).origin, 'user_requested', 'written to the sidecar');
    assert.deepStrictEqual(rs.promoteInLibrary({ kind: 'track', artist: 'Artist', title: 'C', source: 'vault-music-desktop' }, lib), [], 'already the operator\'s: the request goes on as usual');
    record.setOrigin(extra.filePath, 'catalog_requested', { force: true });
    extra.origin = 'catalog_requested';
    assert.deepStrictEqual(rs.promoteInLibrary({ kind: 'album', artist: 'Artist', album: 'Album Two', source: 'taste-pages' }, lib).map(t => t.id), ['t1'], 'an album request, from the Taste Pages build');
    assert.strictEqual(extra.origin, 'tastes_build_requested');
    assert.deepStrictEqual(rs.promoteInLibrary({ kind: 'artist', artist: 'Artist', source: 'vault-music-desktop' }, lib), [], 'a whole artist is never "already here"');

    fs.rmSync(root, { recursive: true, force: true });
    console.log('✓ request origins: asked-for songs keep the request\'s origin, extras imported greyed out, promotion with no download');
}

main().catch((err) => {
    console.error(err);
    process.exit(1);
});
