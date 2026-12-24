#!/usr/bin/env node
/**
 * Songs whose length says they are another recording than the one matched, and second copies in a folder
 * (docs/PLAN-20261206-SONG-VERSIONS.md steps 2-4, to-do 7; src/services/version-fixes.js).
 *
 *   node scripts/fix-song-versions.js                         # dry run: writes data/triage/versions.json, changes nothing
 *   node scripts/fix-song-versions.js --apply                 # links in album.json, duplicates to the recycle bin
 *   node scripts/fix-song-versions.js --apply --only=duplicate      # one kind (comma separated)
 *   --quiet: the summary only
 */
const fs = require('fs');
const path = require('path');
const config = require('../src/config');
const { TagCheckService, norm } = require('../src/services/tag-check-service');
const { VersionFixes } = require('../src/services/version-fixes');
const { recycle } = require('../src/services/triage-actions');

const args = process.argv.slice(2);
const apply = args.includes('--apply');
const only = ((args.find(a => a.startsWith('--only=')) || '').slice(7)).split(',').filter(Boolean);
const DIR = path.join(__dirname, '..', 'data', 'triage');

/** The operator's own songs (the Apple Music snapshot, through the server); null when it does not answer. */
async function ownTitles() {
    try {
        const r = await fetch(`http://127.0.0.1:${config.PORT}/api/v1/downloads/apple-music-local/stats`, { signal: AbortSignal.timeout(90000) });
        const tracks = r.ok ? (await r.json()).tracks || [] : [];
        return tracks.length ? new Set(tracks.map(t => `${norm(t.artist, false)}|${norm(t.title)}`)) : null;
    } catch (_) { return null; }
}

(async () => {
    const fixes = new VersionFixes({ tagCheck: new TagCheckService({ cachePath: path.join(DIR, 'tag-cache.json') }), recycle, ownTitles: await ownTitles() });
    const out = await fixes.plan();
    if (apply) {
        for (const f of out.findings) {
            if (only.length && !only.includes(f.kind)) continue;
            try { f.result = await fixes.apply(f) || undefined; } catch (err) { f.error = err.message.slice(0, 300); }
        }
    }
    const counts = {};
    for (const f of out.findings) counts[f.kind] = (counts[f.kind] || 0) + 1;
    fs.mkdirSync(DIR, { recursive: true });
    const file = path.join(DIR, 'versions.json');
    fs.writeFileSync(file, JSON.stringify({ ranAt: new Date().toString().slice(0, 21), dryRun: !apply, ownSongsKnown: Boolean(fixes.ownTitles), counts, ...out }, null, 2));
    if (!args.includes('--quiet')) for (const f of out.findings) console.log(`${f.kind}: ${f.path} -> ${f.error ? `FAILED (${f.error})` : f.result || `${apply ? '' : 'would '}${f.action}`}: ${f.reason}`);
    const failed = out.findings.filter(f => f.error).length;
    console.log(`Song versions (${apply ? `applied, ${out.findings.filter(f => f.result).length} done, ${failed} failed` : 'dry run'}): ${out.songs} songs in ${out.folders} folders ${JSON.stringify(counts)}`);
    console.log(`Report: ${file}`);
    if (failed) process.exitCode = 3;
})().catch((err) => { console.error(`Song versions failed: ${err.message}`); process.exit(1); });
