/**
 * A throw-away music library for tests that load the whole server (src/server.js). Must be required **before** the
 * server: config.js reads MUSIC_DIR once, and a machine without a local library (no song under G:\Music) would
 * otherwise put the library in remote mode (vault-raggae), where a test's own files are never indexed.
 *
 *     const lib = require('./helpers/fixture-library')({ 'Daft Punk/Discovery/01 - One More Time.mp3': 100 });
 *     const { app, libraryService } = require('../src/server');
 *     ...
 *     lib.cleanup();
 *
 * `files`: relative path -> size in bytes (zero-filled; the scan reads artist / album / title from the path).
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

module.exports = function fixtureLibrary(files = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vm-fixture-lib-'));
    for (const [rel, size] of Object.entries(files)) {
        const p = path.join(dir, rel);
        fs.mkdirSync(path.dirname(p), { recursive: true });
        fs.writeFileSync(p, Buffer.alloc(size, 0xAA));
    }
    process.env.MUSIC_LIBRARY = 'local';
    process.env.MUSIC_DIR = dir;
    process.env.SECONDARY_MUSIC_DIR = '';
    return {
        dir,
        add(rel, size = 100) {
            const p = path.join(dir, rel);
            fs.mkdirSync(path.dirname(p), { recursive: true });
            fs.writeFileSync(p, Buffer.alloc(size, 0xAA));
            return p;
        },
        cleanup() { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) { /* best effort */ } },
    };
};
