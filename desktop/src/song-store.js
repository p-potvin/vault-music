/**
 * What the app keeps about a song on the PC's disk, for the desktop app's main process and for vault-music's
 * /api/v1/app routes (the web app, docs/PLAN-20261206-WEB-REDESIGN.md): plays and skips (`listening`), the per-song
 * playback options (`playback`), and Song Info's view of the file, its sidecar and the album / artist files the
 * MusicBrainz match wrote. The sidecar is the shared v2 record (sidecar-record.js).
 *
 * Plays and skips follow vault-explorer's src/ipc/music.ipc.js, so both count the same plays.
 */

const fs = require('fs');
const path = require('path');
const sidecarRecord = require('./sidecar-record');

const nowIso = () => new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');

function listeningOf(mediaPath) {
    const rec = sidecarRecord.read(mediaPath).record;
    const l = rec && rec.listening;
    return (l && typeof l === 'object') ? l : null;
}

/** One more play (`kind` 'play') or skip ('skip'). Returns the new `listening`, or null (no such file). */
function bump(mediaPath, kind) {
    if (typeof mediaPath !== 'string' || !fs.existsSync(mediaPath)) return null;
    const now = nowIso();
    const cur = listeningOf(mediaPath) || {};
    const next = { ...cur };
    if (kind === 'skip') {
        next.skips = (cur.skips || 0) + 1;
        next.last_skipped = now;
    } else {
        next.plays = (cur.plays || 0) + 1;
        next.last_played = now;
    }
    return sidecarRecord.update(mediaPath, { listening: next }) ? next : null;
}

/** { path: { plays, skips, last_played, …, playback? } } for the songs that have any. Yields every 50 files. */
async function listeningMany(paths) {
    const out = {};
    let n = 0;
    for (const p of Array.isArray(paths) ? paths : []) {
        if (typeof p !== 'string') continue;
        const rec = sidecarRecord.read(p).record || {};
        const l = (rec.listening && typeof rec.listening === 'object') ? rec.listening : null;
        const pb = (rec.playback && typeof rec.playback === 'object') ? rec.playback : null;
        if (l || pb) out[p] = { ...(l || {}), ...(pb ? { playback: pb } : {}) };
        if (++n % 50 === 0) await new Promise(resolve => setImmediate(resolve));
    }
    return out;
}

/**
 * listeningMany for whoever asks often (the server's song list): what each sidecar said is kept, and read again only
 * once its file has changed. Looking 14,800 files over takes ~80 ms; reading them took over 4 s.
 */
function createListening() {
    const kept = new Map();          // path -> { file, mtime, value }
    const mtimeOf = async (file) => { try { return (await fs.promises.stat(file)).mtimeMs; } catch (_) { return 0; } };
    return async (paths) => {
        const out = {};
        let next = 0, reads = 0;
        await Promise.all(Array.from({ length: Math.min(64, paths.length) }, async () => {
            while (next < paths.length) {
                const p = paths[next++];
                let k = kept.get(p);
                const mtime = k ? await mtimeOf(k.file) : null;
                if (!k || k.mtime !== mtime) {
                    const file = sidecarRecord.read(p).file;
                    const at = await mtimeOf(file);          // before the content: a write in between is read next time
                    k = { file, mtime: at, value: (await listeningMany([p]))[p] || null };
                    kept.set(p, k);
                    if (++reads % 20 === 0) await new Promise(resolve => setImmediate(resolve));
                }
                if (k.value) out[p] = k.value;
            }
        }));
        return out;
    };
}

/**
 * Song Info > Options (operator, Tue 01 Dec 2026): start / stop at, skip when shuffling, volume adjust. Only those
 * keys, cleaned; nothing set removes the key. Returns what was kept, or null.
 */
function setPlayback(mediaPath, playback) {
    if (typeof mediaPath !== 'string' || !fs.existsSync(mediaPath) || !playback || typeof playback !== 'object') return null;
    const clean = {};
    for (const k of ['startAt', 'stopAt']) if (Number(playback[k]) > 0) clean[k] = Math.round(Number(playback[k]) * 1000) / 1000;
    if (playback.skipShuffle) clean.skipShuffle = true;
    const v = Number(playback.volumeAdjust);
    if (v && Math.abs(v) <= 1) clean.volumeAdjust = Math.round(v * 100) / 100;
    return sidecarRecord.update(mediaPath, { playback: Object.keys(clean).length ? clean : undefined }) ? clean : null;
}

function nfoFields(file) {
    try {
        const xml = fs.readFileSync(file, 'utf8');
        const out = {};
        for (const m of xml.matchAll(/<([a-z_]+)>([^<]*)<\/\1>/g)) {
            const v = m[2].replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
            if (out[m[1]] === undefined) out[m[1]] = v;
            else out[m[1]] = [].concat(out[m[1]], v);
        }
        return out;
    } catch (_) {
        return null;
    }
}

/** Song Info (operator, Tue 01 Dec 2026): the file, its sidecar, album.json / album.nfo, artist.nfo. */
function songInfo(mediaPath) {
    if (typeof mediaPath !== 'string' || !fs.existsSync(mediaPath)) return { local: false };
    const st = fs.statSync(mediaPath);
    const albumDir = path.dirname(mediaPath);
    const artistDir = path.dirname(albumDir);
    let albumJson = null;
    try { albumJson = JSON.parse(fs.readFileSync(path.join(albumDir, 'album.json'), 'utf8')); } catch (_) {}
    const { record, file: sidecarFile } = sidecarRecord.read(mediaPath);
    return {
        local: true,
        file: { size: st.size, created: st.birthtime.toISOString(), modified: st.mtime.toISOString() },
        sidecar: record && Object.keys(record).length ? { file: sidecarFile || null, vw: record.vw || null, listening: record.listening || null, master: record.master || null } : null,
        albumJson,
        albumNfo: nfoFields(path.join(albumDir, 'album.nfo')),
        artistNfo: nfoFields(path.join(artistDir, 'artist.nfo')),
    };
}

module.exports = { listeningOf, bump, listeningMany, createListening, setPlayback, songInfo, nfoFields };
