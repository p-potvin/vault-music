#!/usr/bin/env node
/**
 * What keeping extras costs on disk (docs/PLAN-20261205-CATALOG-MATCHING.md, phase 4: "reports how much the current
 * extras would have kept"). Read-only, no network and no qBittorrent call: the extras of every import come from
 * finish-outcomes.jsonl (`extras`: songs of a torrent nobody asked for), their size is estimated from the library's
 * own average song size (imports are AAC 128k or small lossy files, as extras would be).
 *
 *   node scripts/extras-cost.js            [--json]
 */
const fs = require('fs');
const path = require('path');
const config = require('../src/config');

const AUDIO = /\.(mp3|flac|m4a|aac|ogg|opus|wav|wma|aiff?|alac)$/i;

function librarySongs(dir) {
    let n = 0;
    let bytes = 0;
    const stack = [dir];
    while (stack.length) {
        const d = stack.pop();
        let entries = [];
        try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch (_) { continue; }
        for (const e of entries) {
            if (e.name.startsWith('.')) continue;                      // .downloads / .incomplete are not the library
            const p = path.join(d, e.name);
            if (e.isDirectory()) { if (e.name.toLowerCase() !== 'applemusic_backup') stack.push(p); continue; }
            if (!AUDIO.test(e.name)) continue;
            try { bytes += fs.statSync(p).size; n++; } catch (_) { /* gone */ }
        }
    }
    return { songs: n, bytes };
}

function extrasFromOutcomes(file) {
    let text = '';
    try { text = fs.readFileSync(file, 'utf8'); } catch (_) { return { imports: 0, withExtras: 0, extras: 0 }; }
    const seen = new Set();
    let imports = 0, withExtras = 0, extras = 0;
    for (const line of text.split(/\r?\n/)) {
        if (!line.trim()) continue;
        let o;
        try { o = JSON.parse(line); } catch (_) { continue; }
        if (!o.imported || !o.hash || seen.has(o.hash)) continue;      // one count per torrent
        seen.add(o.hash);
        imports++;
        if (o.extras > 0) { withExtras++; extras += o.extras; }
    }
    return { imports, withExtras, extras };
}

const gb = (b) => `${(b / 1024 ** 3).toFixed(1)} GB`;

const lib = librarySongs(config.MUSIC_DIR);
const out = extrasFromOutcomes(config.FINISH_OUTCOMES_PATH);
const avg = lib.songs ? lib.bytes / lib.songs : 0;
const report = { library: { songs: lib.songs, bytes: lib.bytes, averageSongBytes: Math.round(avg) }, ...out, estimatedBytes: Math.round(out.extras * avg) };

if (process.argv.includes('--json')) {
    console.log(JSON.stringify(report, null, 2));
} else {
    console.log(`Library: ${lib.songs} songs, ${gb(lib.bytes)} (${(avg / 1024 ** 2).toFixed(1)} MB a song on average)`);
    console.log(`Imports recorded: ${out.imports} torrents, ${out.withExtras} with extras, ${out.extras} extra songs in all`);
    console.log(`Keeping those extras would have taken about ${gb(report.estimatedBytes)} (${lib.bytes ? Math.round(100 * report.estimatedBytes / lib.bytes) : 0} % of the library)`);
}
