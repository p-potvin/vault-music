#!/usr/bin/env node
/**
 * Brings the audio left in DOWNLOADS_DIR (G:\Music\.downloads) that no torrent uses into the library:
 * G:\Music\<album artist>\<album>\, compressed to AAC 128k when that saves space (compression-service importFile).
 * The finish hook does this for every new music torrent; this is for what was there before it (moved from the old
 * Downloads folder, Sun 29 Nov 2026).
 *
 *   node scripts/import-downloads.js            # dry run: what would be imported, what is already in the library
 *   node scripts/import-downloads.js --apply    # import, then delete each original (and its .json sidecar)
 *
 * Left alone: folders a torrent of either qBittorrent instance still uses (they seed), non-audio files, and songs
 * whose artist + title the library already has ("duplicate": listed, not touched).
 */
const fs = require('fs');
const path = require('path');
const config = require('../src/config');
const { CompressionService } = require('../src/services/compression-service');

const apply = process.argv.includes('--apply');
const norm = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
/** The main artist only: the library's tags list guests too ("Playboi Carti, Travis Scott"). */
const lead = (s) => norm(String(s || '').split(/,|&|;|\/|\bfeat\b\.?|\bft\b\.?|\bx\b/i)[0]);
/** A title without its guests ("Crush feat. Travis Scott" = "Crush"), for the already-in-the-library check. */
const bare = (s) => norm(String(s || '').replace(/[([]?\b(feat|ft|featuring)\b\.?\s.*$/i, ''));

async function torrentPaths() {
    const out = [];
    for (const port of [8081, 8082]) {
        try {
            const res = await fetch(`http://127.0.0.1:${port}/api/v2/torrents/info`, { signal: AbortSignal.timeout(5000) });
            for (const t of await res.json()) if (t.content_path) out.push(path.resolve(t.content_path).toLowerCase());
        } catch (_) {
            // an instance that is not running holds no files open
        }
    }
    return out;
}

async function libraryKeys() {
    const res = await fetch(`http://127.0.0.1:${config.PORT}/api/v1/tracks?limit=100000`, { signal: AbortSignal.timeout(30000) });
    const keys = new Set();
    for (const t of (await res.json()).tracks || []) {
        if (t.filePath.toLowerCase().startsWith(path.resolve(config.DOWNLOADS_DIR).toLowerCase())) continue;
        keys.add(`${lead(t.artist)}|${bare(t.title)}`);
    }
    return keys;
}

(async () => {
    const svc = new CompressionService();
    const seeding = await torrentPaths();
    const owned = (f) => seeding.some(p => f.toLowerCase() === p || f.toLowerCase().startsWith(p + path.sep));
    const files = svc.collect([config.DOWNLOADS_DIR], { skipHidden: false }).filter(f => !owned(f));
    const have = await libraryKeys();
    const counts = { imported: 0, duplicate: 0, skipped: 0, error: 0, before: 0, after: 0 };
    for (const file of files) {
        const info = await svc.probe(file).catch(() => null);
        const title = info && (info.tags.title || path.basename(file, path.extname(file)).replace(/^\d+[.\s-]+/, ''));
        const artist = info && (info.tags.artist || info.tags.albumArtist);
        if (info && have.has(`${lead(artist)}|${bare(title)}`)) {
            counts.duplicate++;
            console.log(`  = already in the library: ${path.relative(config.DOWNLOADS_DIR, file)}`);
            continue;
        }
        if (!apply) {
            const d = info ? svc.decide(info) : { compress: false, reason: 'probe failed' };
            console.log(`  + ${path.relative(config.DOWNLOADS_DIR, file)} -> ${info ? `${info.tags.albumArtist || artist || 'Unknown Artist'} \\ ${info.tags.album || 'Unknown Album'}` : '?'} (${d.compress ? 'compress' : 'copy'})`);
            counts.imported++;
            continue;
        }
        const r = await svc.importFile(file, { libraryRoot: config.MUSIC_DIR, fallbackAlbum: path.basename(path.dirname(file)) });
        if (r.action === 'compressed' || r.action === 'copied') {
            fs.unlinkSync(file);
            if (fs.existsSync(`${file}.json`)) fs.unlinkSync(`${file}.json`);
            counts.imported++;
            counts.before += r.before || 0;
            counts.after += r.after || 0;
            console.log(`  + ${path.relative(config.DOWNLOADS_DIR, file)} -> ${path.relative(config.MUSIC_DIR, r.output)}`);
        } else {
            counts[r.action === 'error' ? 'error' : 'skipped']++;
            console.log(`  ! ${path.relative(config.DOWNLOADS_DIR, file)}: ${r.reason}`);
        }
    }
    const mb = (n) => (n / 1048576).toFixed(0);
    console.log(`\n${apply ? 'Imported' : 'Would import'} ${counts.imported}; already in the library ${counts.duplicate}; skipped ${counts.skipped}; errors ${counts.error}` +
        (apply ? `; ${mb(counts.before)} MB -> ${mb(counts.after)} MB` : ' (dry run: --apply to import and delete the originals)'));
    console.log(`Left for torrents still seeding: ${seeding.filter(p => p.startsWith(path.resolve(config.DOWNLOADS_DIR).toLowerCase())).length} folder(s)`);
})();
