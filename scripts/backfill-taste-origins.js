#!/usr/bin/env node
/**
 * Songs the Taste Pages build fetched before song origins existed (operator, Tue 15 Dec 2026: "the music imported for
 * the Taste pages is not part of my library"). Requests with `source: taste-pages` started on Wed 02 Dec 2026; origins
 * (docs/PLAN-20261205-CATALOG-MATCHING.md, phase 4) on Sun 06 Dec 2026. A song imported in between has no `origin` in
 * its sidecar, so it reads as the operator's (`user_requested`) and is not greyed out.
 *
 * A library song is given `tastes_build_requested` when all of these hold:
 *   - its sidecar records no origin at all (a recorded one, whoever wrote it, is never touched);
 *   - a completed taste-pages request names it (track: artist and title; album: artist and album);
 *   - no request from anywhere else names it, its album or its artist (the operator asked for it too: it stays theirs);
 *   - its file was created after that taste-pages request was made (a song already here was not fetched for it).
 *
 *   node scripts/backfill-taste-origins.js [--server http://127.0.0.1:8733] [--json]     dry run: what would change
 *   node scripts/backfill-taste-origins.js --apply                                         writes the sidecars
 *
 * The song list comes from the running server (GET /api/v1/tracks); after --apply the server's next scan (or
 * POST /api/v1/library/scan) shows them greyed out. "Keep this song" in the app makes one the operator's again.
 */
const fs = require('fs');
const path = require('path');
const config = require('../src/config');
const { nameKey } = require('../src/services/names');
const record = require('../src/services/pipeline-record');

const HOUR = 3600 * 1000;
const isTaste = (r) => /^taste-pages\b/i.test(String(r.source || ''));
// the song's artist is the request's, or starts with it ("Artist feat. Other", "Artist, Other")
const sameArtist = (songArtist, want) => {
    const k = nameKey(songArtist);
    return !!want && (k === want || k.startsWith(`${want} `));
};

function names(r) {
    return { artist: nameKey(r.artist), album: r.album ? nameKey(r.album) : null, title: r.title ? nameKey(r.title) : null };
}

/** Does request r name this song? Artist requests name every song of the artist (used for the operator's only). */
function asksFor(r, k, t) {
    if (!sameArtist(t.artist, k.artist)) return false;
    if (r.kind === 'artist') return true;
    if (r.kind === 'track') return !!k.title && nameKey(t.title) === k.title;
    if (r.kind === 'album') return !!k.album && nameKey(t.album) === k.album;
    return false;
}

/**
 * The songs to mark: [{ track, request }]. Pure (tests): `requests` as in data/requests.json, `tracks` as the server
 * lists them, `originOf(filePath)` the sidecar's recorded origin (null: none), `createdAt(filePath)` ms or null.
 */
function plan(requests, tracks, { originOf, createdAt }) {
    const taste = requests.filter(r => isTaste(r) && r.status === 'completed' && ['track', 'album'].includes(r.kind))
        .map(r => ({ r, k: names(r), at: Date.parse(r.createdAt) || 0 }));
    const mine = requests.filter(r => !isTaste(r)).map(r => ({ r, k: names(r) }));
    const out = [];
    for (const t of tracks) {
        if (!t || !t.filePath || t.remote) continue;
        const hit = taste.find(({ r, k }) => asksFor(r, k, t));
        if (!hit) continue;
        if (mine.some(({ r, k }) => asksFor(r, k, t))) continue;
        if (originOf(t.filePath)) continue;
        const born = createdAt(t.filePath);
        if (born == null || born < hit.at - HOUR) continue;
        out.push({ track: t, request: hit.r });
    }
    return out;
}

function loadRequests(file) {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    return Array.isArray(j) ? j : (j.requests || []);
}

async function loadTracks(server) {
    const res = await fetch(`${server.replace(/\/$/, '')}/api/v1/tracks?limit=1000000`);
    if (!res.ok) throw new Error(`GET /api/v1/tracks: HTTP ${res.status}`);
    const j = await res.json();
    return Array.isArray(j) ? j : (j.tracks || []);
}

async function main() {
    const args = process.argv.slice(2);
    const at = args.indexOf('--server');
    const server = at >= 0 ? args[at + 1] : `http://127.0.0.1:${config.PORT || 8733}`;
    const apply = args.includes('--apply');
    const requestsFile = path.join(__dirname, '..', 'data', 'requests.json');
    const rows = plan(loadRequests(requestsFile), await loadTracks(server), {
        originOf: (f) => { try { const p = record.get(f); return p && record.ORIGINS.includes(p.origin) ? p.origin : null; } catch (_) { return null; } },
        createdAt: (f) => { try { const s = fs.statSync(f); return s.birthtimeMs || s.mtimeMs; } catch (_) { return null; } },
    });
    let written = 0, failed = 0;
    if (apply) {
        for (const { track, request } of rows) {
            const now = record.setOrigin(track.filePath, 'tastes_build_requested', { request: request.id });
            if (now === 'tastes_build_requested') written++; else failed++;
        }
    }
    if (args.includes('--json')) {
        console.log(JSON.stringify({ apply, songs: rows.map(({ track, request }) => ({ file: track.filePath, request: request.id })), written, failed }, null, 2));
        return;
    }
    const albums = new Map();
    for (const { track } of rows) {
        const key = `${track.artist} — ${track.album}`;
        albums.set(key, (albums.get(key) || 0) + 1);
    }
    for (const [k, n] of [...albums].sort()) console.log(`${String(n).padStart(3)}  ${k}`);
    console.log(`\n${rows.length} songs in ${albums.size} albums ${apply ? `marked as fetched for the taste pages (${written} written, ${failed} failed)` : 'would be marked (dry run; --apply writes them)'}`);
    if (apply && failed) process.exitCode = 3;
}

if (require.main === module) main().catch((e) => { console.error(e.message); process.exit(1); });

module.exports = { plan };
