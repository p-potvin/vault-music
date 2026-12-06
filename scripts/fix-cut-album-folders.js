#!/usr/bin/env node
/**
 * Album folders cut at 35 characters (docs/PLAN-20261205-CATALOG-MATCHING.md, phase 6b). They were made on
 * Thu 26 Mar 2026, before vault-music, by the tool that filled the library then: for example
 * `G:\Music\Atmosphere\When Life Gives You Lemons, You Pai`. Their songs' album tag is whole. vault-music names
 * folders after the tag (cut at 120), and nothing writes such folders any more.
 *
 * For each <root>\<artist>\<album> folder whose name is 34 or 35 characters long and is the start of its songs' album
 * tag, this proposes renaming it to the whole name, written the way vault-music's import writes it.
 *
 *   node scripts/fix-cut-album-folders.js [--root G:\Music] [--json]     dry run: what would be renamed
 *   node scripts/fix-cut-album-folders.js --apply                         renames them
 *
 * A folder whose whole name already exists is listed as a conflict and left alone. Sidecars, covers and album.json
 * move with their folder. vault-raggae re-reads the moved songs at its next index pass (new paths).
 */
const fs = require('fs');
const path = require('path');
const config = require('../src/config');
const { extractAudioFileMetadata } = require('../src/musicbrainz/tag-reader');
const { looksCut } = require('../src/musicbrainz/local-db');
const { displayName } = require('../src/services/names');

const AUDIO = /\.(mp3|flac|m4a|aac|ogg|opus|wav|wma|aiff?|alac)$/i;
// the import's own folder naming (compression-service importFile)
const safe = (s) => String(s || '').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[. ]+$/, '').trim().slice(0, 120);

function dirs(p) {
    try { return fs.readdirSync(p, { withFileTypes: true }).filter(e => e.isDirectory() && !e.name.startsWith('.')).map(e => path.join(p, e.name)); } catch (_) { return []; }
}

/** The renames to make under a library root: [{ from, to, tag, songs, conflict }]. */
function plan(root) {
    const out = [];
    for (const artistDir of dirs(root)) {
        if (path.basename(artistDir).toLowerCase() === 'applemusic_backup') continue;
        for (const albumDir of dirs(artistDir)) {
            const name = path.basename(albumDir);
            if (!looksCut(name)) continue;
            let songs = [];
            try { songs = fs.readdirSync(albumDir).filter(n => AUDIO.test(n)); } catch (_) { continue; }
            const tags = songs.map(n => { try { return extractAudioFileMetadata(path.join(albumDir, n)).embeddedAlbum || null; } catch (_) { return null; } }).filter(Boolean);
            const tag = displayName(tags);
            if (!tag) continue;
            const whole = safe(tag);
            // cut: the tag is longer and starts with the folder name (compared as the import writes names, any case)
            if (whole.length <= name.length || !whole.toLowerCase().startsWith(name.toLowerCase())) continue;
            const to = path.join(artistDir, whole);
            out.push({ from: albumDir, to, tag, songs: songs.length, conflict: fs.existsSync(to) });
        }
    }
    return out;
}

function main() {
    const args = process.argv.slice(2);
    const at = args.indexOf('--root');
    const root = at >= 0 ? args[at + 1] : config.MUSIC_DIR;
    const apply = args.includes('--apply');
    const rows = plan(root);
    const done = [];
    if (apply) {
        for (const r of rows) {
            if (r.conflict) continue;
            try { fs.renameSync(r.from, r.to); done.push(r); } catch (err) { r.error = err.message; }
        }
    }
    if (args.includes('--json')) {
        console.log(JSON.stringify({ root, apply, rows, renamed: done.length }, null, 2));
        return;
    }
    for (const r of rows) {
        const mark = r.conflict ? 'CONFLICT (exists)' : r.error ? `FAILED: ${r.error}` : apply ? 'renamed' : 'would rename';
        console.log(`${mark}: ${path.relative(root, r.from)}  ->  ${path.basename(r.to)}  (${r.songs} songs)`);
    }
    console.log(`${rows.length} cut folder(s) under ${root}; ${apply ? `${done.length} renamed` : 'dry run, nothing changed (--apply renames)'}`);
}

if (require.main === module) main();

module.exports = { plan, safe };
