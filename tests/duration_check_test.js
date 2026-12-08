/**
 * An MP3 without a Xing/Info header and with bytes past its last frame: ffprobe estimates its duration from the
 * bitrate, those bytes included, so it reads several seconds longer than its audio (Tue 08 Dec 2026: 14 torrents never imported,
 * every such file failing as "duration changed"). The import decodes the source to measure it and passes; a result
 * that really lost audio still fails.
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const config = require('../src/config');
const { CompressionService } = require('../src/services/compression-service');

(async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vm-duration-'));
    const ff = (args) => execFileSync(config.FFMPEG_PATH, ['-v', 'error', '-y', ...args], { windowsHide: true });
    try {
        const plain = path.join(dir, 'plain.mp3');
        ff(['-f', 'lavfi', '-i', 'sine=frequency=440:duration=12', '-c:a', 'libmp3lame', '-b:a', '320k', plain]);
        // no Xing header, then bytes that are not audio after it (the real files carry ~1 MB past their last frame)
        const bare = path.join(dir, 'bare.mp3');
        ff(['-i', plain, '-c', 'copy', '-write_xing', '0', bare]);
        const song = path.join(dir, 'song.mp3');
        fs.writeFileSync(song, Buffer.concat([fs.readFileSync(bare), Buffer.alloc(200 * 1024)]));

        const cs = new CompressionService({ concurrency: 1 });
        const info = await cs.probe(song);
        const real = await cs.decodedDuration(song);
        assert.ok(Math.abs(real - 12) < 0.2, `decoded ${real} s`);
        assert.ok(info.duration > real + 2, `the probe over-reads it (${info.duration} s for ${real} s): the case this covers`);

        const lib = path.join(dir, 'lib');
        const r = await cs.importFile(song, { libraryRoot: lib, fallbackAlbum: 'Album' });
        assert.strictEqual(r.action, 'compressed', `imported, not "${r.reason}"`);
        assert.ok(fs.existsSync(r.output));

        // a result that really is short still fails
        await assert.rejects(cs.checkDuration(song, { duration: 12 }, { duration: 6 }), /duration changed \(12\.0 s, 12\.0 s decoded -> 6\.0 s\)/);
        // agreeing durations never decode
        cs.decodedDuration = () => { throw new Error('should not decode'); };
        await cs.checkDuration(song, { duration: 100 }, { duration: 100.5 });
        console.log('duration check: OK');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
})().catch((err) => { console.error(err); process.exit(1); });
