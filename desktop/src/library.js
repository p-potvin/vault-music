/**
 * The desktop app's library: the user's own songs, as the server lists them for every app (GET /api/v1/app/library?mine=1,
 * src/services/app-library.js), with the files that are on this PC played from disk (`localize`).
 *
 * The server makes that list here too (`mergeLibrary`): vault-music's tracks (ids, stream URLs, albums), with what
 * vault-raggae knows about each file laid over them, as vault-explorer's Music tab does (src/ipc/music.ipc.js there):
 *
 *   vault-raggae  GET  /v1/music/tracks?under=<root>    title without its track number, artist, album, album
 *                                                       artist, track, disc, year, genre, duration, bitrate,
 *                                                       codec, sample rate, picture (music-art\<vw_id>.jpg)
 *
 * Matched by file path. A file vault-raggae does not know keeps vault-music's tags. `local` says the file is on
 * this PC (played from disk, which the spectrum needs); otherwise it is streamed from the server.
 */

const fs = require('fs');
const path = require('path');

const RAGGAE_URL = process.env.RAGGAE_URL || 'http://127.0.0.1:8750';
const ART_DIR = process.env.RAGGAE_MUSIC_ART_DIR
    || path.join(process.env.LOCALAPPDATA || '', 'VaultWares', 'raggae', 'music-art');

const norm = (p) => String(p || '').replace(/\//g, '\\').toLowerCase();

async function getJson(url, { timeout = 20000, headers = {} } = {}) {
    const res = await fetch(url, { headers, signal: AbortSignal.timeout(timeout) });
    if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
    return res.json();
}

/** The library roots: the folders every track sits under, cut to their first two levels (G:\Music). */
function rootsOf(tracks) {
    const roots = new Set();
    for (const t of tracks) {
        const parts = String(t.filePath || '').split(/[\\/]/);
        if (parts.length > 2) roots.add(parts.slice(0, 2).join('\\'));
    }
    return [...roots];
}

async function raggaeTracks(roots) {
    const byPath = new Map();
    for (const root of roots) {
        try {
            const data = await getJson(`${RAGGAE_URL}/v1/music/tracks?under=${encodeURIComponent(root)}`, {
                headers: { 'x-vw-project': 'vault-music-desktop' },
            });
            for (const it of data.items || []) byPath.set(norm(it.path), it);
        } catch (err) {
            console.warn(`[library] vault-raggae: ${err.message}`);
        }
    }
    return byPath;
}

/** The user's own songs; `serverUrl` is vault-music's base URL. */
async function loadLibrary(serverUrl) {
    const base = serverUrl.replace(/\/$/, '');
    const data = await getJson(`${base}/api/v1/app/library?mine=1`, { timeout: 90000 });
    return { ...data, items: localize(data.items || [], base), here: localize(data.here || [], base), server: base };
}

/** The server's items for this PC: a file that is here is played from disk (which the spectrum needs), as is its picture. */
function localize(items, serverUrl, { artDir = ART_DIR } = {}) {
    const base = serverUrl.replace(/\/$/, '');
    const url = (u) => (u && u.startsWith('/') ? base + u : u);
    return items.map((it) => {
        const local = !/^remote:/.test(it.path) && fs.existsSync(it.path);
        const art = it.vw_id && /^\/api\/v1\/app\/art\//.test(it.coverUrl || '') ? path.join(artDir, `${it.vw_id}.jpg`) : null;
        return { ...it, local, sidecar: local, src: local ? null : url(it.src), artFile: art && fs.existsSync(art) ? art : null, coverUrl: url(it.coverUrl) };
    });
}

/**
 * vault-music's tracks with vault-raggae's `meta` (by path) laid over them: the items the renderer plays.
 *   base      prefixed to the stream and cover URLs ('' in the browser: the page's own server)
 *   browser   the web app (/api/v1/app/library): never `local`, and the song's picture as a URL, not a file
 *   artDir    vault-raggae's music-art folder (the songs' pictures, <vw_id>.jpg)
 *   pictures  the names in that folder, lower case (a Set), instead of a look for each song's file
 * A remote library's tracks (LIBRARY_MODE remote) have no file path here: `remote:<vw_id>` stands for it (the renderer
 * tells songs apart by path), with the server's own tags and no sidecar.
 */
function mergeLibrary(tracks, meta, { base = '', browser = false, artDir = ART_DIR, pictures = null } = {}) {
    return tracks.map((t) => {
        const m = meta.get(norm(t.filePath)) || {};
        const file = t.filePath || `remote:${t.vw_id || t.id}`;
        const local = !browser && Boolean(t.filePath) && fs.existsSync(t.filePath);
        const art = m.vw_id && m.art ? path.join(artDir, `${m.vw_id}.jpg`) : null;
        const artFile = art && (pictures ? pictures.has(`${m.vw_id}.jpg`.toLowerCase()) : fs.existsSync(art)) ? art : null;
        return {
            id: t.id,
            path: file,
            name: t.fileName,
            folder: t.filePath ? path.basename(path.dirname(t.filePath)) : '',
            title: m.title || t.title,
            artist: m.artist || t.artist,
            album: m.album || t.album,
            album_artist: m.album_artist || (t.filePath ? null : t.albumArtist || null),
            albumId: t.albumId,
            track: m.track || (parseInt(t.trackNumber, 10) || null),
            disc: m.disc || null,
            year: m.year || (parseInt(t.year, 10) || null),
            genre: m.genre || t.genre || null,
            duration: t.duration || m.duration || null,     // the file's own length (vault-music's ffprobe) first
            bitrate: m.bitrate || null,
            codec: m.codec || null,
            sample_rate: m.sample_rate || null,
            channels: m.channels || null,
            size: t.fileSize,
            mtime: t.lastModified ? Date.parse(t.lastModified) : null,
            vw_id: m.vw_id || (t.filePath ? null : t.vw_id) || null,
            origin: t.origin || 'user_requested',     // catalog_requested / tastes_build_requested: not the operator's, shown greyed out
            instrumental: !!t.instrumental,           // no lyrics to look for (phase 5)
            lyrics: t.lyrics || null,                 // the pipeline record's lyrics status (search has:lyrics)
            embedded: !!t.embedded,                   // CLaMP 3 vectors made (search has:embedding)
            artFile: browser ? null : artFile,
            coverUrl: browser && artFile ? `${base}/api/v1/app/art/${m.vw_id}` : (t.coverUrl ? `${base}${t.coverUrl}` : null),
            local,
            sidecar: Boolean(t.filePath) && (browser || local),                // its sidecar can be reached (plays, Song Info, options)
            src: local ? null : `${base}${t.streamUrl}`,
        };
    });
}

module.exports = { loadLibrary, localize, mergeLibrary, raggaeTracks, rootsOf, norm, ART_DIR };
