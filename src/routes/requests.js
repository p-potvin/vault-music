const express = require('express');
const config = require('../config');
const { inLibrary } = require('./library');
const { tailnetOnly } = require('../middleware/tailnet-only');
const { RequestService } = require('../services/request-service');
const { PARTS, adoptHandAdded } = require('../services/torrent-cleanup');

/**
 * Download requests from other apps (see request-service.js), and the hooks that act on finished torrents and on
 * the library's files. All loopback / tailnet only: music.vaultwares.ca is public.
 */
function createRequestsRouter({ requestService, finishService, compression, cleanup = null, libraryService = null, qbit = null, people = null, musicDir = config.MUSIC_DIR, roots = config.MUSIC_DIRS }) {
    const router = express.Router();
    // someone else sees and changes only what they asked for; the owner all of it
    const by = (req) => { const other = people && people.other(req); return other ? other.id : null; };
    const theirs = (req, res, next) => {
        const who = by(req);
        const r = who && requestService.get(req.params.id);
        return who && !(r && requestService.askedBy(r, who)) ? res.status(404).json({ error: 'No such request' }) : next();
    };

    /** Queue a request: { kind: album|track|artist, artist, album?, title?, trackCount?, mbid?, source? }. */
    router.post('/requests', tailnetOnly, (req, res) => {
        const { error, value } = RequestService.validate(req.body);
        if (error) return res.status(400).json({ error });
        // damaged songs asked for again: their files are replaced once a sound copy is here (song-replace.js)
        if (req.body.replace !== undefined) {
            if (value.kind === 'artist') return res.status(400).json({ error: 'replace: a track or album request' });
            const songs = RequestService.validateReplace(req.body.replace, (id) => {
                const t = libraryService && libraryService.getTrack(id);
                return t && !t.remote && t.filePath && inLibrary(t.filePath, [].concat(roots)) ? t : null;
            });
            if (songs.error) return res.status(400).json({ error: songs.error });
            const { request, duplicate } = requestService.add({ ...value, replace: songs.value });
            return res.status(duplicate ? 409 : 202).json(duplicate ? { error: 'the same request is already active', request } : { duplicate, request });
        }
        // someone else's request: what is here already becomes theirs, and the owner's marks stay as they are
        const other = people && people.other(req);
        if (other) {
            people.ask(other, value);
            const here = requestService.inLibrary(value, libraryService);
            if (here.length && !(req.body && req.body.whole === true)) {
                return res.status(200).json({ inLibrary: true, promoted: here.map(t => ({ id: t.id, title: t.title, album: t.album, artist: t.artist })), request: null });
            }
            const { request, duplicate } = requestService.add(value, { by: other.id });
            return res.status(duplicate ? 200 : 202).json({ duplicate, request });
        }
        // already in the library as an extra (or a Taste Pages song): it becomes the asker's at once, no download
        const promoted = requestService.promoteInLibrary(value, libraryService);
        // `whole`: an album some of whose songs are here is asked for all the same (its missing songs)
        if (promoted.length && !(req.body && req.body.whole === true)) return res.status(200).json({ inLibrary: true, promoted, request: null });
        const { request, duplicate } = requestService.add(value);
        res.status(duplicate ? 200 : 202).json({ duplicate, request });
    });

    /**
     * Songs that are here become the caller's (Keep, Add to Library): { ids: [track ids] } -> { kept: [ids] }. By id, so
     * nothing is ever downloaded, and an album or a playlist is one request. Someone else's: the owner's marks stay.
     */
    router.post('/requests/keep', tailnetOnly, (req, res) => {
        const ids = Array.isArray(req.body && req.body.ids) ? [...new Set(req.body.ids.filter(i => typeof i === 'string'))].slice(0, 5000) : [];
        if (!ids.length) return res.status(400).json({ error: 'ids: the songs to keep' });
        const tracks = ids.map(id => libraryService && libraryService.getTrack(id)).filter(t => t && !t.remote && t.filePath);
        const other = people && people.other(req);
        if (other) for (const t of tracks) people.ask(other, { kind: 'track', artist: t.artist, title: t.title });
        else requestService.promote(tracks, 'user_requested');
        return res.json({ kept: tracks.map(t => t.id) });
    });

    /**
     * An artist's studio albums in the MusicBrainz reference (what a "whole artist" request would queue), so the app
     * can let the operator pick which (Tue 01 Dec 2026): ?artist=NOFX -> { albums: [{ gid, name, year }] }.
     */
    router.get('/requests/artist-albums', tailnetOnly, async (req, res) => {
        const artist = String(req.query.artist || '').trim();
        if (!artist) return res.status(400).json({ error: 'artist is required' });
        try {
            res.json({ artist, albums: await requestService._artistAlbums(artist) });
        } catch (err) {
            res.status(502).json({ error: err.message });
        }
    });

    /** Newest first: ?limit=50&offset=0 (the Requests tab pages through them as it scrolls), ?status= to filter. */
    router.get('/requests', tailnetOnly, (req, res) => {
        const status = req.query.status || null;
        const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 200, 1), 1000);
        const offset = Math.max(parseInt(req.query.offset, 10) || 0, 0);
        res.json({ requests: requestService.list({ status, limit, offset, by: by(req) }), total: requestService.count({ status, by: by(req) }), offset, limit });
    });

    /** Retry a not-found / failed request with { kind, artist, album?, title? } edited: same id, history kept. */
    router.post('/requests/:id/retry', tailnetOnly, theirs, (req, res) => {
        const { request, error, status } = requestService.retry(req.params.id, req.body || {});
        if (error) return res.status(status || 400).json({ error });
        res.json({ request });
    });

    router.get('/requests/:id', tailnetOnly, theirs, (req, res) => {
        const r = requestService.get(req.params.id);
        if (!r) return res.status(404).json({ error: 'No such request' });
        res.json({ request: r, children: (r.children || []).map(id => requestService.get(id)).filter(Boolean) });
    });

    router.delete('/requests/:id', tailnetOnly, theirs, (req, res) => {
        const r = requestService.cancel(req.params.id);
        if (!r) return res.status(404).json({ error: 'No such request' });
        res.json({ request: r });
    });

    /**
     * The daily triage's changes to a request (scripts/triage.js --apply): { action: fail|requeue|reject, reason,
     * hash? } (request-service triage()).
     */
    router.post('/requests/:id/triage', tailnetOnly, async (req, res) => {
        const body = req.body || {};
        try {
            const r = await requestService.triage(req.params.id, { action: body.action, reason: String(body.reason || ''), hash: body.hash || null });
            if (!r) return res.status(404).json({ error: 'No such request' });
            res.json({ request: r });
        } catch (err) {
            res.status(400).json({ error: err.message });
        }
    });

    /** qBittorrent's "torrent finished" hook: { hash }. Compresses, tags and rescans (finish-service.js). */
    router.post('/downloads/finished', tailnetOnly, async (req, res) => {
        const hash = (req.body && req.body.hash) || req.query.hash;
        try {
            res.json(await finishService.finish(hash));
        } catch (err) {
            // the hook's own log only keeps the status: the reason goes to the server's log
            console.error(`[finish] ${hash}: ${err && err.stack ? err.stack : err}`);
            res.status(400).json({ error: err.message });
        }
    });

    /**
     * qBittorrent's "torrent added" hook (service/on-torrent-added.ps1): { hash }. A torrent added by hand in its window
     * (no category, saved in the music folder) gets category music, so it is finished and cleaned up like the others.
     */
    router.post('/downloads/added', tailnetOnly, async (req, res) => {
        const hash = String((req.body && req.body.hash) || req.query.hash || '').toLowerCase();
        if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(hash)) return res.status(400).json({ error: "hash: a torrent's info hash" });
        if (!qbit) return res.status(503).json({ error: 'qBittorrent not available' });
        try {
            const list = await qbit.torrents({ hashes: hash });
            if (!list.length) return res.status(404).json({ error: 'no such torrent' });
            const adopted = await adoptHandAdded(qbit, list, musicDir);
            if (adopted.length) console.log(`[added] ${list[0].name}: added by hand, given category music`);
            res.json({ hash, name: list[0].name, adopted: adopted.length > 0, category: adopted.length ? 'music' : list[0].category || '' });
        } catch (err) {
            console.error(`[added] ${hash}: ${err && err.stack ? err.stack : err}`);
            res.status(502).json({ error: err.message });
        }
    });

    router.get('/downloads/finished', tailnetOnly, (req, res) => res.json({ recent: finishService.recent }));

    /** The clean-up's lines as they come: ?since=<next of the last answer> -> { running, lines, next, done }. */
    router.get('/downloads/cleanup/progress', tailnetOnly, (req, res) => {
        if (!cleanup) return res.status(503).json({ error: 'clean-up not available' });
        res.json(cleanup.progressSince(parseInt(req.query.since, 10) || 0));
    });

    /**
     * "Clean up torrents" (torrent-cleanup.js): { dryRun?: true, parts?: [...] }. A dry run (the default) lists what each
     * part would do; { dryRun: false } does it and lists what was done. `parts` left out: every part; a list must name
     * at least one of finished / incomplete / stuck (an empty or unknown list is refused, never read as "all").
     */
    router.post('/downloads/cleanup', tailnetOnly, async (req, res) => {
        if (!cleanup) return res.status(503).json({ error: 'clean-up not available' });
        const dryRun = !(req.body && req.body.dryRun === false);
        try {
            const parts = Array.isArray(req.body && req.body.parts) ? req.body.parts.map(String) : undefined;
            if (parts && !parts.some(p => PARTS.includes(p))) {
                return res.status(400).json({ error: `parts: name at least one of ${PARTS.join(", ")}` });
            }
            res.json(await cleanup.run({ dryRun, parts }));
        } catch (err) {
            console.error(`[cleanup] ${err && err.stack ? err.stack : err}`);
            res.status(err.status || 500).json({ error: err.message });
        }
    });

    /**
     * Compress files or folders of the library: { paths?: [...], dryRun?: true }. A dry run (the default) only
     * reports what would change; { dryRun: false } replaces the files.
     */
    router.post('/library/compress', tailnetOnly, async (req, res) => {
        const body = req.body || {};
        const paths = Array.isArray(body.paths) && body.paths.length ? body.paths : [config.MUSIC_DIR];
        const dryRun = body.dryRun !== false;
        const summary = await compression.compressPaths(paths, { dryRun, exclude: [config.APPLE_MUSIC_BACKUP_DIR] });
        res.json({ ...summary, results: summary.results.filter(r => r.action !== 'skipped').slice(0, 500) });
    });

    return router;
}

module.exports = { createRequestsRouter };
