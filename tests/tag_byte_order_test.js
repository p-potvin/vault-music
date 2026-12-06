/**
 * Tag text written in the wrong UTF-16 byte order (src/services/tag-text.js). Seen on Sun 06 Dec 2026: the torrent
 * "Tee Grizzley - They Forgot (2026) 320_kbps" has ID3v2.3 frames with a little-endian byte-order mark and big-endian
 * text, so every reader shows "吀攀攀 䜀爀椀稀稀氀攀礀" and the import named the folders that way. The import now
 * puts the text right, in the folder names and in the library copy's tags. On tiny files ffmpeg makes.
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const config = require('../src/config');
const { fixByteOrder, fixTags } = require('../src/services/tag-text');
const { CompressionService } = require('../src/services/compression-service');
const { TagEditor } = require('../src/services/tag-editor');

// ── the detection ──
assert.strictEqual(fixByteOrder('吀攀攀 䜀爀椀稀稀氀攀礀'), 'Tee Grizzley', 'byte-swapped, spaces swapped too');
assert.strictEqual(fixByteOrder('吀攀攀 䜀爀椀稀稀氀攀礀'), 'Tee Grizzley', 'byte-swapped, plain ASCII spaces');
assert.strictEqual(fixByteOrder('㤀㤀 伀瘀爀愀氀氀'), '99 Ovrall', 'digits too');
assert.strictEqual(fixByteOrder('䈀攀礀漀渀挀'), 'Beyoncé', 'Latin-1 letters too');
for (const real of ['宇多田ヒカル', '米津玄師', 'Tee Grizzley', '吀', 'Björk', '', 'BTS (방탄소년단)']) {
    assert.strictEqual(fixByteOrder(real), real, `${real} is left alone`);
}
assert.strictEqual(fixByteOrder(null), null);
assert.deepStrictEqual(fixTags({ artist: '吀攀攀', album: 'Fine' }).changed, { artist: 'Tee' });

// ── an MP3 tagged like the torrent ──
function frame(id, text) {
    const be = Buffer.alloc(text.length * 2);
    for (let i = 0; i < text.length; i++) be.writeUInt16BE(text.charCodeAt(i), i * 2);
    const body = Buffer.concat([Buffer.from([1, 0xff, 0xfe]), be]);           // UTF-16, BOM "little-endian", text big-endian
    const head = Buffer.alloc(10);
    head.write(id, 0, 'latin1');
    head.writeUInt32BE(body.length, 4);
    return Buffer.concat([head, body]);
}
function id3(frames) {
    const body = Buffer.concat(frames);
    const n = body.length;
    const size = Buffer.from([(n >> 21) & 0x7f, (n >> 14) & 0x7f, (n >> 7) & 0x7f, n & 0x7f]);
    return Buffer.concat([Buffer.from('ID3'), Buffer.from([3, 0, 0]), size, body]);
}

(async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vm-byteorder-'));
    const lib = path.join(dir, 'lib');
    const make = (name, kbps, seconds) => {
        const plain = path.join(dir, `plain-${name}`);
        execFileSync(config.FFMPEG_PATH, ['-v', 'error', '-y', '-f', 'lavfi', '-i', `sine=frequency=440:duration=${seconds}`,
            '-c:a', 'libmp3lame', '-b:a', `${kbps}k`, '-map_metadata', '-1', '-id3v2_version', '0', '-write_id3v1', '0', plain], { windowsHide: true });
        const f = path.join(dir, name);
        fs.writeFileSync(f, Buffer.concat([id3([frame('TPE1', 'Tee Grizzley'), frame('TALB', 'They Forgot'), frame('TIT2', '99 Ovrall')]), fs.readFileSync(plain)]));
        return f;
    };
    const cs = new CompressionService({ concurrency: 1 });
    const ed = new TagEditor();

    const big = make('01-big.mp3', 320, 30);
    const probed = await cs.probe(big);
    assert.strictEqual(probed.tags.artist, 'Tee Grizzley', 'the probe reads the text right');
    assert.strictEqual(probed.fixedTags.artist, 'Tee Grizzley');

    // compressed: folders and the m4a's tags
    const r1 = await cs.importFile(big, { libraryRoot: lib });
    assert.strictEqual(r1.action, 'compressed', r1.reason);
    assert.strictEqual(path.relative(lib, r1.output), path.join('Tee Grizzley', 'They Forgot', '01-big.m4a'));
    const t1 = (await ed.read(r1.output)).tags;
    assert.strictEqual(t1.artist, 'Tee Grizzley', 'the m4a gets the right artist');
    assert.strictEqual(t1.album, 'They Forgot');
    assert.strictEqual(t1.title, '99 Ovrall');

    // copied (128 kbps is left alone): the copy's tags are put right, the seeding original is not touched
    const small = make('02-small.mp3', 128, 2);
    const before = fs.readFileSync(small);
    const r2 = await cs.importFile(small, { libraryRoot: lib });
    assert.strictEqual(r2.action, 'copied', r2.reason);
    assert.strictEqual(path.relative(lib, r2.output), path.join('Tee Grizzley', 'They Forgot', '02-small.mp3'));
    assert.strictEqual((await ed.read(r2.output)).tags.artist, 'Tee Grizzley', 'the copy gets the right artist');
    assert.ok(fs.readFileSync(small).equals(before), 'the download itself is unchanged (it keeps seeding)');

    // ── the repair of what was imported before (scripts/fix-tag-byte-order.js) ──
    const { plan, apply } = require('../scripts/fix-tag-byte-order');
    const swap = (t) => [...t].map(c => String.fromCharCode(c.charCodeAt(0) << 8)).join('');
    const old = path.join(dir, 'old');
    const badAlbum = path.join(old, swap('Tee Grizzley'), swap('They Forgot'));
    fs.mkdirSync(badAlbum, { recursive: true });
    fs.writeFileSync(path.join(old, swap('Tee Grizzley'), 'artist.nfo'), '<artist/>');
    const song = path.join(badAlbum, '01.m4a');
    fs.copyFileSync(r1.output, song);
    await ed.write(song, { tags: { artist: swap('Tee Grizzley'), album: swap('They Forgot'), title: swap('99 Ovrall') } });
    fs.writeFileSync(`${song}.json`, '{}');
    fs.mkdirSync(path.join(old, 'Fine Artist', 'Fine Album'), { recursive: true });
    const rows = await plan(old, ed);
    assert.strictEqual(rows.length, 1, 'only the byte-swapped folder');
    assert.deepStrictEqual(rows[0].albums[0].songs[0].changed, { artist: 'Tee Grizzley', album: 'They Forgot', title: '99 Ovrall' });
    assert.ok(fs.existsSync(song), 'a dry run changes nothing');
    const res = await apply(rows, ed);
    assert.deepStrictEqual(res, { retagged: 1, moved: 2 });
    const fixed = path.join(old, 'Tee Grizzley', 'They Forgot', '01.m4a');
    assert.strictEqual((await ed.read(fixed)).tags.artist, 'Tee Grizzley');
    assert.ok(fs.existsSync(`${fixed}.json`) && fs.existsSync(path.join(old, 'Tee Grizzley', 'artist.nfo')), 'sidecars move along');
    assert.ok(!fs.existsSync(path.join(old, swap('Tee Grizzley'))));
    assert.strictEqual((await plan(old, ed)).length, 0, 'nothing left to do');

    fs.rmSync(dir, { recursive: true, force: true });
    console.log('✓ tag byte order: byte-swapped UTF-16 tags put right in folder names and in the library copy; old imports repaired');
})().catch((err) => { console.error(err); process.exit(1); });
