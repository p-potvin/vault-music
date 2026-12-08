const express = require('express');
const { rateLimit } = require('express-rate-limit');
const fs = require('fs');
const path = require('path');
const config = require('../config');
const { tailnetOnly } = require('../middleware/tailnet-only');
const songStore = require('../../desktop/src/song-store');
const desktopLibrary = require('../../desktop/src/library');
const { followPaths } = require('../services/follow-renames');

/**
 * What the desktop app's main process does on the PC, for the web app (docs/PLAN-20261206-WEB-REDESIGN.md, step 1):
 * the browser's stand-in for `window.vm` calls these. Loopback / tailnet only.
 *
 *   GET  /api/v1/app/library               the renderer's items (vault-music's tracks + vault-raggae's tags), streamed
 *   GET  /api/v1/app/art/:vwId             a song's picture (vault-raggae's music-art folder)
 *   POST /api/v1/app/listening {paths}     { path: { plays, skips, last_played, …, playback? } }
 *   POST /api/v1/app/plays {path, kind}    one more play (kind 'play') or skip ('skip'): the new counts
 *   GET  /api/v1/app/info?path=            Song Info: the file, its sidecar, album.json / .nfo, artist.nfo
 *   PUT  /api/v1/app/playback {path, playback}   Song Info > Options: start / stop at, skip when shuffling, volume
 *   GET  /api/v1/app/settings              the settings every device shares (favorites, playlist covers, macros…)
 *   PUT  /api/v1/app/settings {…}          merged in; keys that are not shared are ignored
 *
 * A path must be a song of the library: nothing else on the PC is read or written through these.
 */

// shared by every device; the rest (columns, sidebar, volume, visualizer, server URL) stays per device
const SHARED_KEYS = ['favorites', 'appleFavoritesImported', 'playlistCovers', 'pinnedPlaylists', 'searchMacros', 'notForMePrompt'];
const MAX_PATHS = 50000;

function createAppRouter({
    libraryService,
    store = songStore,
    raggaeTracks = desktopLibrary.raggaeTracks,
    artDir = desktopLibrary.ART_DIR,
    settingsPath = config.SHARED_SETTINGS_PATH,
} = {}) {
    const router = express.Router();
    // generous: one person's devices (a library load, then a listening batch per 400 songs); CodeQL wants a bound on
    // routes that read the disk
    router.use('/app', rateLimit({ windowMs: 60 * 1000, limit: 600, standardHeaders: 'draft-7', legacyHeaders: false }));

    // the library's paths, folded (Windows paths: case does not matter), rebuilt when the track list changes
    let known = null, knownOf = null;
    const songPath = (p) => {
        if (typeof p !== 'string' || !p) return null;
        if (knownOf !== libraryService.tracks) {
            knownOf = libraryService.tracks;
            known = new Map(libraryService.tracks.filter(t => t.filePath).map(t => [desktopLibrary.norm(t.filePath), t.filePath]));
        }
        return known.get(desktopLibrary.norm(p)) || null;
    };
    const bad = (res, message) => res.status(400).json({ error: message });

    router.get('/app/library', tailnetOnly, async (req, res) => {
        try {
            const tracks = libraryService.listTracks({ limit: 1000000, sort: 'title' }).tracks || [];
            const meta = await raggaeTracks(desktopLibrary.rootsOf(tracks));
            res.json({ success: true, items: desktopLibrary.mergeLibrary(tracks, meta, { browser: true, artDir }), raggae: meta.size > 0, server: '' });
        } catch (err) {
            res.status(500).json({ success: false, error: err.message, items: [] });
        }
    });

    router.get('/app/art/:vwId', tailnetOnly, (req, res) => {
        const vw = String(req.params.vwId || '');
        if (!/^[0-9A-Za-z]{8,40}$/.test(vw)) return bad(res, 'vwId: a song id');
        const file = path.join(artDir, `${vw}.jpg`);
        if (!fs.existsSync(file)) return res.status(404).end();
        res.set('Cache-Control', 'max-age=86400');
        res.sendFile(file);
    });

    router.post('/app/listening', tailnetOnly, async (req, res) => {
        const paths = req.body && req.body.paths;
        if (!Array.isArray(paths)) return bad(res, 'paths: a list of song paths');
        if (paths.length > MAX_PATHS) return bad(res, `paths: at most ${MAX_PATHS}`);
        // answered under the paths as asked (the renderer's keys)
        const asked = new Map();
        for (const p of paths) { const real = songPath(p); if (real) asked.set(real, p); }
        const found = await store.listeningMany([...asked.keys()]);
        const out = {};
        for (const [real, v] of Object.entries(found)) out[asked.get(real)] = v;
        res.json(out);
    });

    router.post('/app/plays', tailnetOnly, (req, res) => {
        const { path: p, kind } = req.body || {};
        if (!['play', 'skip'].includes(kind)) return bad(res, "kind: 'play' or 'skip'");
        const real = songPath(p);
        if (!real) return res.status(404).json({ error: 'not a song of the library' });
        res.json(store.bump(real, kind));
    });

    router.get('/app/info', tailnetOnly, (req, res) => {
        const real = songPath(req.query.path);
        if (!real) return res.json({ local: false });
        res.json(store.songInfo(real));
    });

    router.put('/app/playback', tailnetOnly, (req, res) => {
        const { path: p, playback } = req.body || {};
        if (!playback || typeof playback !== 'object') return bad(res, 'playback: the options');
        const real = songPath(p);
        if (!real) return res.status(404).json({ error: 'not a song of the library' });
        res.json(store.setPlayback(real, playback));
    });

    const readShared = () => {
        try {
            const data = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
            return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
        } catch (_) {
            return {};
        }
    };

    const writeShared = (next) => {
        fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
        const tmp = `${settingsPath}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify(next, null, 2));
        fs.renameSync(tmp, settingsPath);
    };

    // a folder renamed to fix a mistake: favorites (kept by path) follow their songs to the new path
    const follow = ({ tracks, moves }) => {
        if (!tracks.length) return;   // an empty scan (the drive not there): nothing to match against
        const shared = readShared();
        const { favorites, changed } = followPaths(shared.favorites, tracks, moves);
        if (!changed) return;
        writeShared({ ...shared, favorites });
        console.log(`[favorites] ${changed} followed a renamed folder`);
    };
    if (libraryService && typeof libraryService.onScanned === 'function') libraryService.onScanned(follow);

    router.get('/app/settings', tailnetOnly, (req, res) => res.json(readShared()));

    router.put('/app/settings', tailnetOnly, (req, res) => {
        const body = req.body;
        if (!body || typeof body !== 'object' || Array.isArray(body)) return bad(res, 'the settings to change, as an object');
        const next = readShared();
        for (const k of SHARED_KEYS) {
            if (!(k in body)) continue;
            if (body[k] === null) delete next[k];
            else next[k] = body[k];
        }
        writeShared(next);
        res.json(next);
    });

    return router;
}

module.exports = { createAppRouter, SHARED_KEYS };
