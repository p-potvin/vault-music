const express = require('express');
const fs = require('fs');
const path = require('path');
const { Readable } = require('stream');
const config = require('../config');
const { streamAudioFile } = require('../services/streaming-service');

const PASS_HEADERS = ['content-type', 'content-length', 'content-range', 'accept-ranges', 'last-modified', 'etag'];

/**
 * A remote library's file (config.LIBRARY_MODE 'remote'): fetched from vault-raggae on Clopeux-Desktop and passed
 * through as is, Range included, so seeking works and the client only talks to this server.
 */
async function relay(url, req, res, { fetchImpl, extraHeaders = {} } = {}) {
    const headers = { 'X-Raggae-Project': 'vault-music' };
    if (req.headers.range) headers.Range = req.headers.range;
    const ac = new AbortController();
    req.on('close', () => ac.abort());          // the listener skipped ahead or stopped: stop reading from the PC
    let r;
    try {
        r = await fetchImpl(url, { method: req.method === 'HEAD' ? 'HEAD' : 'GET', headers, signal: ac.signal });
    } catch (err) {
        if (!res.headersSent) res.status(502).json({ error: `vault-raggae did not answer: ${err.message}` });
        return;
    }
    if (!r.ok && r.status !== 206) {
        res.status(r.status === 404 ? 404 : 502).json({ error: `vault-raggae: HTTP ${r.status}` });
        return;
    }
    res.status(r.status);
    for (const h of PASS_HEADERS) {
        const v = r.headers.get(h);
        if (v) res.setHeader(h, v);
    }
    for (const [k, v] of Object.entries(extraHeaders)) res.setHeader(k, v);
    if (req.method === 'HEAD' || !r.body) return res.end();
    Readable.fromWeb(r.body).on('error', () => res.destroy()).pipe(res);
}

function createStreamRouter(libraryService, { fetchImpl = globalThis.fetch, raggaeUrl = config.RAGGAE_URL } = {}) {
    const router = express.Router();

    /**
     * Stream track audio by ID with HTTP Range support.
     */
    router.get('/stream/:trackId', (req, res) => {
        const track = libraryService.getTrack(req.params.trackId);
        if (!track) {
            return res.status(404).json({ error: 'Track not found in library' });
        }
        if (track.remote) return relay(`${raggaeUrl}/v1/music/stream/${encodeURIComponent(track.id)}`, req, res, { fetchImpl });
        streamAudioFile(track.filePath, req, res);
    });

    /**
     * Serve album cover image by album ID.
     */
    router.get('/art/:albumId', (req, res) => {
        const album = libraryService.getAlbum(req.params.albumId);
        if (album && album.artVwId) {
            return relay(`${raggaeUrl}/v1/music/art/${encodeURIComponent(album.artVwId)}`, req, res, { fetchImpl });
        }
        if (!album || !album.coverPath || !fs.existsSync(album.coverPath)) {
            return res.status(404).json({ error: 'Artwork not found' });
        }
        const ext = path.extname(album.coverPath).toLowerCase();
        const mimeType = ext === '.png' ? 'image/png' : 'image/jpeg';

        res.setHeader('Content-Type', mimeType);
        res.setHeader('Cache-Control', 'public, max-age=86400');
        fs.createReadStream(album.coverPath).pipe(res);
    });

    /**
     * Download track audio file directly (e.g. into iOS Files app / iCloud).
     */
    router.get('/download/:trackId', (req, res) => {
        const track = libraryService.getTrack(req.params.trackId);
        if (track && track.remote) {
            const ext = path.extname(track.fileName || '') || '';
            const name = `${track.artist} - ${track.title}${ext}`.replace(/[<>:"/\\|?*]/g, '_');
            return relay(`${raggaeUrl}/v1/music/stream/${encodeURIComponent(track.id)}`, req, res, {
                fetchImpl, extraHeaders: { 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name)}` },
            });
        }
        if (!track || !fs.existsSync(track.filePath)) {
            return res.status(404).json({ error: 'Track not found in library' });
        }
        const ext = path.extname(track.filePath);
        const downloadName = `${track.artist} - ${track.title}${ext}`.replace(/[<>:"/\\|?*]/g, '_');
        res.download(track.filePath, downloadName);
    });

    return router;
}

module.exports = { createStreamRouter, relay };
