/**
 * readTrackStats on a synthetic Library.musicdb: plays, skips, last play (field 23) and the favourite byte (itma 54).
 */
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { readTrackStats } = require('../src/services/apple-musicdb-parser');

const MAC_EPOCH_S = Date.UTC(1904, 0, 1) / 1000;

function chunk(fourcc, payload) {
    const head = Buffer.alloc(8);
    head.write(fourcc, 0, 'latin1');
    head.writeUInt32LE(8 + payload.length, 4);
    return Buffer.concat([head, payload]);
}
function boma(payload) {
    const head = Buffer.alloc(12);
    head.write('boma', 0, 'latin1');
    head.writeUInt32LE(0, 4);
    head.writeUInt32LE(12 + payload.length, 8);
    return Buffer.concat([head, payload]);
}
function text(subtype, value) {
    const s = Buffer.from(value, 'utf16le');
    const p = Buffer.alloc(24);
    p.writeUInt32LE(subtype, 0);
    p.writeUInt32LE(1, 8);              // utf-16
    p.writeUInt32LE(s.length, 12);
    return boma(Buffer.concat([p, s]));
}
function stats(plays, skips, lastPlayedIso) {
    const p = Buffer.alloc(60);
    p.writeUInt32LE(23, 0);
    p.writeUInt32LE(lastPlayedIso ? Date.parse(lastPlayedIso) / 1000 - MAC_EPOCH_S : 0, 16);
    p.writeUInt32LE(plays, 20);
    p.writeUInt32LE(skips, 40);
    return boma(p);
}
function track(id, title, artist, plays, skips, last, fav) {
    const p = Buffer.alloc(368);
    p.writeBigInt64LE(BigInt(id), 8);
    p[54] = fav;
    return Buffer.concat([chunk('itma', p), text(2, title), text(4, artist), stats(plays, skips, last)]);
}

function writeDb(file, body) {
    const z = zlib.deflateSync(body);
    const encLen = z.length - (z.length % 16);
    const cipher = crypto.createCipheriv('aes-128-ecb', Buffer.from('BHUILuilfghuila3', 'utf8'), null);
    cipher.setAutoPadding(false);
    const enc = Buffer.concat([cipher.update(z.slice(0, encLen)), cipher.final()]);
    const headerSize = 8 + 80;
    const header = Buffer.alloc(headerSize);
    header.write('hfma', 0, 'latin1');
    header.writeUInt32LE(headerSize, 4);
    header.writeUInt32LE(headerSize + z.length, 8);      // file size
    header.writeUInt32LE(encLen, 8 + 76);                 // encrypted size
    fs.writeFileSync(file, Buffer.concat([header, enc, z.slice(encLen)]));
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vm-musicdb-'));
const file = path.join(dir, 'Library.musicdb');
writeDb(file, Buffer.concat([
    track(1, 'HOLIDAY', 'Lil Nas X', 542, 6, '2026-08-17T20:09:33Z', 2),
    track(2, 'Unplayed', 'Someone', 0, 0, null, 0),
    track(3, 'Cleared', 'Someone', 3, 1, '2025-01-02T03:04:05Z', 1),
]));
const out = readTrackStats(file);
assert.strictEqual(out.length, 3);
assert.deepStrictEqual(out[0], { id: '1', title: 'HOLIDAY', artist: 'Lil Nas X', album: '', plays: 542, skips: 6,
    lastPlayed: '2026-08-17T20:09:33.000Z', favorite: true });
assert.strictEqual(out[1].plays, 0);
assert.strictEqual(out[1].lastPlayed, null);
assert.strictEqual(out[1].favorite, false);
assert.strictEqual(out[2].favorite, false);       // 1 = cleared, not a favourite
assert.strictEqual(out[2].skips, 1);
fs.rmSync(dir, { recursive: true, force: true });
console.log('\nALL APPLE MUSICDB STATS TESTS PASSED');

// ── the stats file beside the snapshot is not read back as a playlist; the route is tailnet-only ──
(async () => {
    const { AppleMusicLocalService } = require('../src/services/apple-music-local-service');
    const snap = fs.mkdtempSync(path.join(os.tmpdir(), 'vm-snapshot-'));
    const lib = path.join(snap, 'Apple Music Library.musiclibrary');
    fs.mkdirSync(lib);
    writeDb(path.join(lib, 'Library.musicdb'), Buffer.concat([track(1, 'HOLIDAY', 'Lil Nas X', 542, 6, '2026-08-17T20:09:33Z', 2)]));
    const svc = new AppleMusicLocalService({ sourceDir: snap, backupDir: snap });
    svc.getSnapshotStatus = () => ({ hasSnapshot: true });
    const stats = svc.readSnapshotStats({ refresh: true });
    assert.strictEqual(stats.favorites, 1);
    assert.ok(fs.existsSync(path.join(snap, 'apple-music-stats.json')));
    const scan = await svc.scanSnapshotPlaylists();
    assert.ok(!scan.playlists.some(p => (p.tracks || []).some(t => t.plays !== undefined)), 'stats file is not a playlist');
    fs.rmSync(snap, { recursive: true, force: true });

    const express = require('express');
    const http = require('http');
    const { createDownloadsRouter } = require('../src/routes/downloads');
    const app = express();
    app.use(express.json());
    app.use('/api/v1/downloads', createDownloadsRouter({}, { appleMusicLocalService: svc }));
    const server = app.listen(0, '127.0.0.1');
    await new Promise(r => server.once('listening', r));
    const port = server.address().port;
    const get = (headers) => new Promise((resolve, reject) => {
        http.get({ host: '127.0.0.1', port, path: '/api/v1/downloads/apple-music-local/stats', headers }, (res) => {
            res.resume(); res.on('end', () => resolve(res.statusCode));
        }).on('error', reject);
    });
    assert.strictEqual(await get({ 'X-Forwarded-For': '203.0.113.9' }), 403, 'a public visitor through the proxy is refused');
    assert.notStrictEqual(await get({}), 403, 'this PC is let through');
    server.close();
    console.log('ALL APPLE MUSICDB STATS ROUTE TESTS PASSED');
})().catch((e) => { console.error(e); process.exit(1); });
