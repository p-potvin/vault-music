#!/usr/bin/env node
/**
 * Songs imported with tag text in the wrong UTF-16 byte order (src/services/tag-text.js), before the import put it
 * right: for example `G:\Music\吀攀攀 䜀爀椀稀稀氀攀礀\吀栀攀礀 䘀漀爀最漀琀` (Tee Grizzley, They Forgot, Sun 06 Dec 2026).
 *
 * For each <root>\<artist>\<album> folder whose artist or album name is byte-swapped, this proposes:
 *   - each song's byte-swapped tags written right (stream copy, modification time kept: tag-editor.js);
 *   - the album folder, then the artist folder, renamed to the right names.
 *
 *   node scripts/fix-tag-byte-order.js [--root G:\Music] [--json]     dry run: what would change
 *   node scripts/fix-tag-byte-order.js --apply                         changes it
 *
 * A folder whose right name already exists is listed as a conflict: its songs are retagged, the folder is not moved.
 * Sidecars, covers and artist.nfo move with their folder. vault-raggae re-reads the moved songs at its next index pass.
 */
const fs = require('fs');
const path = require('path');
const config = require('../src/config');
const { fixByteOrder, fixTags } = require('../src/services/tag-text');
const { TagEditor } = require('../src/services/tag-editor');
const { safe } = require('./fix-cut-album-folders');

const AUDIO = /\.(mp3|flac|m4a|aac|ogg|opus|wav|wma|aiff?|alac)$/i;

function dirs(p) {
    try { return fs.readdirSync(p, { withFileTypes: true }).filter(e => e.isDirectory() && !e.name.startsWith('.')).map(e => path.join(p, e.name)); } catch (_) { return []; }
}

/** [{ artistDir, artistTo, albums: [{ from, to, songs: [{ file, changed }], conflict }], artistConflict }] */
async function plan(root, editor = new TagEditor()) {
    const out = [];
    for (const artistDir of dirs(root)) {
        const artistName = path.basename(artistDir);
        const artistTo = path.join(root, safe(fixByteOrder(artistName)));
        const albums = [];
        for (const albumDir of dirs(artistDir)) {
            const name = path.basename(albumDir);
            const fixedName = safe(fixByteOrder(name));
            if (fixedName === name && artistTo === artistDir) continue;
            const songs = [];
            for (const n of fs.readdirSync(albumDir).filter(x => AUDIO.test(x))) {
                const file = path.join(albumDir, n);
                try { songs.push({ file, changed: fixTags((await editor.read(file)).tags).changed }); } catch (err) { songs.push({ file, changed: {}, error: err.message }); }
            }
            const to = path.join(artistDir, fixedName);
            albums.push({ from: albumDir, to, songs, conflict: to !== albumDir && fs.existsSync(to) });
        }
        if (!albums.length) continue;
        out.push({ artistDir, artistTo, albums, artistConflict: artistTo !== artistDir && fs.existsSync(artistTo) });
    }
    return out;
}

async function apply(rows, editor = new TagEditor()) {
    let retagged = 0, moved = 0;
    for (const a of rows) {
        for (const al of a.albums) {
            for (const s of al.songs) {
                if (!Object.keys(s.changed).length) continue;
                try { await editor.write(s.file, { tags: s.changed }); retagged++; } catch (err) { s.error = err.message; }
            }
            if (al.to !== al.from && !al.conflict) { fs.renameSync(al.from, al.to); al.moved = true; moved++; }
        }
        if (a.artistTo !== a.artistDir) {
            if (!a.artistConflict) {
                try { fs.renameSync(a.artistDir, a.artistTo); }
                catch (err) {
                    // Windows refuses to rename a folder something holds open (EPERM, seen on the PC on Sun 06 Dec 2026)
                    // while its contents still move: move them one by one, then remove the emptied folder
                    if (err.code !== 'EPERM' && err.code !== 'EBUSY') throw err;
                    fs.mkdirSync(a.artistTo);
                    for (const n of fs.readdirSync(a.artistDir)) fs.renameSync(path.join(a.artistDir, n), path.join(a.artistTo, n));
                    try { fs.rmdirSync(a.artistDir); } catch (_) { a.leftEmpty = true; }
                }
                a.moved = true; moved++;
            }
            else {
                // the right artist folder exists: the albums move into it, one by one (never over an existing one)
                for (const al of a.albums) {
                    const src = al.moved ? al.to : al.from;
                    const dst = path.join(a.artistTo, path.basename(src));
                    if (fs.existsSync(dst)) { al.intoConflict = true; continue; }
                    fs.renameSync(src, dst); al.into = dst; moved++;
                }
            }
        }
    }
    return { retagged, moved };
}

async function main() {
    const args = process.argv.slice(2);
    const at = args.indexOf('--root');
    const root = at >= 0 ? args[at + 1] : config.MUSIC_DIR;
    const rows = await plan(root);
    const res = args.includes('--apply') ? await apply(rows) : null;
    if (args.includes('--json')) { console.log(JSON.stringify({ root, rows, res }, null, 2)); return; }
    for (const a of rows) {
        console.log(`${path.basename(a.artistDir)}  ->  ${path.basename(a.artistTo)}${a.artistConflict ? '  (exists: albums move into it)' : ''}`);
        for (const al of a.albums) {
            const tags = al.songs.filter(s => Object.keys(s.changed).length).length;
            const errs = al.songs.filter(s => s.error).map(s => `${path.basename(s.file)}: ${s.error}`);
            console.log(`  ${path.basename(al.from)}  ->  ${path.basename(al.to)}${al.conflict || al.intoConflict ? '  CONFLICT (exists)' : ''}  (${al.songs.length} songs, ${tags} to retag)`);
            for (const e of errs) console.log(`    FAILED ${e}`);
        }
    }
    console.log(res ? `${res.retagged} song(s) retagged, ${res.moved} folder(s) moved` : `${rows.length} artist folder(s); dry run, nothing changed (--apply changes it)`);
}

if (require.main === module) main().catch((err) => { console.error(err); process.exit(1); });

module.exports = { plan, apply };
