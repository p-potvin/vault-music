#!/usr/bin/env node
/** Damaged songs replaced by a new download (song-replace.js, finish-service, request-service), with real ffmpeg; and two
 *  songs of one name in a download, which used to be encoded into one temporary file. */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const config = require('../src/config');
const { CompressionService } = require('../src/services/compression-service');
const { SongReplacer } = require('../src/services/song-replace');
const { FinishService } = require('../src/services/finish-service');
const { RequestService } = require('../src/services/request-service');

(async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vm-replace-'));
    const tone = (rel, secs, title, artist = 'Live', hz = 440, noise = false) => {
        const f = path.join(dir, rel);
        fs.mkdirSync(path.dirname(f), { recursive: true });
        execFileSync(config.FFMPEG_PATH, ['-v', 'error', '-y', '-f', 'lavfi', '-i', noise ? `anoisesrc=duration=${secs}:amplitude=0.4` : `sine=frequency=${hz}:duration=${secs}`, ...(title ? ['-metadata', `title=${title}`, '-metadata', `artist=${artist}`] : []), f]);
        return f;
    };
    const spoil = (f) => { const b = fs.readFileSync(f); for (let i = Math.floor(b.length * 0.4); i < b.length * 0.6; i++) b[i] = (i * 73) & 255; fs.writeFileSync(f, b); };
    const compression = new CompressionService({ concurrency: 4 });
    const bin = [];
    const recycle = async (f) => { bin.push(fs.readFileSync(f).length); fs.unlinkSync(f); };
    const replacer = new SongReplacer({ compression, recycle });

    const old = tone('lib/Unknown Artist/Album/Track01.m4a', 20);
    spoil(old);
    assert.strictEqual((await replacer.decode(old)).clean, false, 'damaged to begin with');
    fs.writeFileSync(`${old}.json`, JSON.stringify({ schema: 2, vw: { id: 'VW1' }, listening: { plays: 7 }, isValid: false, pipeline: { origin: 'tastes_build_requested', matched: { mbid: 'wrong' } } }));
    if (process.platform === 'win32') fs.writeFileSync(`${old}:vw.id`, 'VW1');
    const before = fs.readFileSync(old);
    const target = { path: old, title: 'The Dam at Otter Creek', artist: 'Live', album: 'Throwing Copper', length: 20 };

    // wrong length, a live take, another artist, a damaged copy: the old file stays as it is
    const short = tone('dl/a/01 The Dam at Otter Creek.flac', 12, 'The Dam at Otter Creek');
    const live = tone('dl/a/02 The Dam at Otter Creek (Acoustic).flac', 20, 'The Dam at Otter Creek (Acoustic)');
    const cover = tone('dl/a/03 The Dam at Otter Creek.flac', 20, 'The Dam at Otter Creek', 'Somebody');
    const broken = tone('dl/a/04 The Dam at Otter Creek.flac', 20, 'The Dam at Otter Creek');
    spoil(broken);
    let out = await replacer.replace([target], [short, live, cover, broken]);
    assert.deepStrictEqual([out.done.length, out.left.length, bin.length], [0, 1, 0]);
    assert.ok(before.equals(fs.readFileSync(old)), 'untouched');

    // a rip with no titles goes by its number, in the album's own folder only
    const bare = { ...target, track: 3, album: 'Mental Jewelry' };
    assert.strictEqual(SongReplacer.notTheSong(bare, 'x/Live - 3 Albums/Mental Jewelry/Track03.flac'), null);
    assert.ok(SongReplacer.notTheSong(bare, 'x/Live - 3 Albums/Four Songs/Track03.flac') && SongReplacer.notTheSong(bare, 'x/Mental Jewelry/Track04.flac'));

    // through the request and the finish hook: the first release is bad, the second good
    const library = { rescans: 0, async rescan() { this.rescans++; } };
    const tags = [], removed = [], queued = [], extrasIn = [];
    let files = [short];
    const qbit = { async torrents() { return [{ hash: 'a'.repeat(40), name: 'T', category: 'music', progress: 1, tags: `vmreq-${req.id}`, content_path: path.join(dir, 'dl') }]; },
        async addTags(h, t) { tags.push(...t); }, async remove(h) { removed.push(h); } };
    const requests = new RequestService({ reconstructor: null, qbit, storePath: path.join(dir, 'requests.json'), autoStart: false });
    requests._pump = async () => {};
    const { error, value } = RequestService.validateReplace([{ id: 't1', title: target.title, artist: 'Live', album: target.album, length: 20 }], (id) => (id === 't1' ? { filePath: old } : null));
    assert.ok(!error);
    assert.ok(RequestService.validateReplace([{ id: 'x', title: 'a', length: 1 }], () => null).error, 'library songs only');
    const req = requests.add({ kind: 'album', artist: 'Live', album: 'Throwing Copper', replace: value }).request;
    req.torrents = [{ hash: 'a'.repeat(40), title: 'Bad release' }];
    const finish = new FinishService({ qbit, compression, libraryService: library, libraryRoot: path.join(dir, 'lib'), replacer, onImported: (f, how) => queued.push([f, how]) });
    finish.audioFiles = async () => files;
    finish._importExtras = async (x) => { extrasIn.push(...x); return { errors: 0 }; };
    finish.replaceFor = (t) => requests.replaceFor(t);
    finish.onReplace = (t, r) => requests.replaced(t, r);
    let o = await finish.finish('a'.repeat(40));
    assert.deepStrictEqual([o.searchedAgain, req.status, req.excluded, removed.length, tags.length, extrasIn.length], [true, 'queued', ['Bad release'], 1, 0, 0], 'another release is looked for');
    const good = tone('dl/b/01 The Dam at Otter Creek.flac', 20, 'The Dam at Otter Creek', 'Live', 880);
    const other = tone('dl/b/02 Selling the Drama.flac', 5, 'Selling the Drama');
    files = [good, other];
    req.status = 'completed';
    o = await finish.finish('a'.repeat(40));
    assert.deepStrictEqual(o.replaced, [{ path: old, from: path.basename(good) }]);
    const heard = await replacer.decode(old);
    assert.ok(heard.clean && Math.abs(heard.seconds - 20) < 1);
    const side = JSON.parse(fs.readFileSync(`${old}.json`, 'utf8'));
    assert.deepStrictEqual([side.vw.id, side.listening.plays, side.pipeline.origin, side.pipeline.matched, side.isValid], ['VW1', 7, 'tastes_build_requested', undefined, true], 'the same song: id, plays, origin');
    if (process.platform === 'win32') assert.strictEqual(fs.readFileSync(`${old}:vw.id`, 'utf8'), 'VW1');
    assert.deepStrictEqual([bin.length, bin[0]], [1, before.length], 'the damaged file went to the recycle bin');
    assert.strictEqual((await compression.probe(old)).tags.title, 'The Dam at Otter Creek');
    assert.deepStrictEqual([queued, extrasIn], [[[[old], { again: true }]], [other]]);
    assert.ok(!fs.readdirSync(path.dirname(old)).some(f => f.includes('vwtmp')), 'nothing left behind');
    console.log('✓ damaged songs: replaced in place by a sound copy of the same recording, else left alone');

    // two songs of one name, and one song in two formats, at the same time
    const x = tone('multi/A/Track01.flac', 12, null, null, 0, true), y = tone('multi/B/Track01.flac', 18, null, null, 0, true);
    const f1 = tone('multi/C/Song.flac', 12, 'Song', 'X', 0, true), f2 = tone('multi/C/Song.wav', 12, 'Song', 'X', 0, true);
    const sum = await compression.importPaths([x, y, f1, f2], { libraryRoot: path.join(dir, 'lib2'), fallbackAlbum: 'Three Albums' });
    assert.deepStrictEqual([sum.compressed, sum.skipped, sum.errors.length], [3, 1, 0]);
    for (const f of sum.outputs) assert.ok((await replacer.decode(f)).clean, f);
    assert.ok(sum.outputs.some(f => f.endsWith('Track01 (2).m4a')));
    console.log('✓ songs of one name in a download: each its own file, none damaged');
    fs.rmSync(dir, { recursive: true, force: true });
    process.exit(0);
})().catch((err) => { console.error(err); process.exit(1); });
