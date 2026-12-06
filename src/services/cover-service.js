/**
 * Album covers in the library (docs/PLAN-20261203-PIPELINE-TRIAGE.md, Part 4; operator, Sat 05 Dec 2026: embed the
 * cover into every song file and keep cover.jpg beside them).
 *
 * For each album folder under the music library (dot folders and AppleMusic_Backup left out) whose songs lack an
 * embedded picture or which has no cover.jpg:
 *   - a cover.jpg (or folder / front picture) beside the songs is embedded into those without one;
 *   - none: the release in album.json (vault-music's MusicBrainz sidecar) gives vault-raggae's kept cover
 *     (GET /v1/music/cover/{mbid}?fetch=false: never asks the Cover Art Archive), written as cover.jpg, then embedded;
 *   - no kept cover: reported. Music Drop's covers pass (vault-raggae app.music.meta --covers) asks the Cover Art
 *     Archive for songs with no picture, so it is there the next day;
 *   - songs that all carry a picture but no cover.jpg: the embedded picture is written out as cover.jpg;
 *   - "Unknown Album" folders hold songs of several albums: reported only (one picture would be wrong for most).
 *
 * Embedding rewrites the file with the audio stream copied (`-c copy`, the tags kept), then replaces it. Ogg / Opus /
 * WAV files are left alone (ffmpeg cannot write a picture into them that players read).
 */

const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const config = require('../config');

const AUDIO = /\.(mp3|flac|m4a|aac|ogg|opus|wav|wma|aiff?|ape|wv|alac)$/i;
const EMBEDDABLE = /\.(mp3|flac|m4a)$/i;
const FOLDER_PICTURE = /^(cover|folder|front)\.(jpe?g|png)$/i;
const MIXED_FOLDER = /^unknown album$/i;          // vault-music's folder for songs with no album tag

function run(cmd, args, timeout = 120000) {
    return new Promise((resolve, reject) => {
        execFile(cmd, args, { timeout, windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => {
            if (err) {
                err.message = `${err.message} ${String(stderr || '').trim()}`.trim();
                reject(err);
            } else resolve(stdout);
        });
    });
}

/** The release of an album folder from its album.json (vault-music's sidecar), or {}. */
function releaseOf(dir) {
    let data;
    try { data = JSON.parse(fs.readFileSync(path.join(dir, 'album.json'), 'utf8')); } catch (_) { return {}; }
    const mb = data.musicbrainz || {};
    const track = (data.tracks || []).find(t => t.releaseMbid) || {};
    return { release: mb.releaseMbid || track.releaseMbid || null, group: mb.releaseGroupMbid || track.releaseGroupMbid || null };
}

class CoverService {
    constructor({ roots = config.MUSIC_DIRS, exclude = [config.APPLE_MUSIC_BACKUP_DIR], ffmpeg = config.FFMPEG_PATH,
        ffprobe = config.FFPROBE_PATH, raggaeUrl = config.RAGGAE_URL, fetchImpl = globalThis.fetch, cachePath = null } = {}) {
        this.roots = roots;
        this.exclude = exclude.filter(Boolean).map(p => path.resolve(p).toLowerCase());
        this.ffmpeg = ffmpeg;
        this.ffprobe = ffprobe;
        this.raggaeUrl = raggaeUrl.replace(/\/$/, '');
        this.fetch = fetchImpl;
        this.cachePath = cachePath;      // path -> [size, mtimeMs, hasPicture]: ffprobe once per file version
        this.cache = {};
        if (cachePath) try { this.cache = JSON.parse(fs.readFileSync(cachePath, 'utf8')); } catch (_) { }
    }

    saveCache() {
        if (!this.cachePath) return;
        fs.mkdirSync(path.dirname(this.cachePath), { recursive: true });
        fs.writeFileSync(this.cachePath, JSON.stringify(this.cache));
    }

    /** Album folders: { dir, songs: [paths], picture: path|null }, every folder that holds songs. */
    albums() {
        const out = [];
        const walk = (dir) => {
            if (this.exclude.includes(path.resolve(dir).toLowerCase())) return;
            let entries;
            try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
            const songs = entries.filter(e => e.isFile() && AUDIO.test(e.name)).map(e => path.join(dir, e.name));
            const pic = entries.find(e => e.isFile() && FOLDER_PICTURE.test(e.name));
            if (songs.length) out.push({ dir, songs, picture: pic ? path.join(dir, pic.name) : null });
            for (const e of entries) if (e.isDirectory() && !e.name.startsWith('.')) walk(path.join(dir, e.name));
        };
        for (const root of this.roots) walk(root);
        return out;
    }

    /** Whether a song carries an embedded picture (cached by size and mtime). */
    async hasPicture(file) {
        let st;
        try { st = fs.statSync(file); } catch (_) { return null; }
        const hit = this.cache[file];
        if (hit && hit[0] === st.size && hit[1] === Math.round(st.mtimeMs)) return hit[2];
        let pic = false;
        try {
            const out = JSON.parse(await run(this.ffprobe, ['-v', 'error', '-show_entries', 'stream=codec_type:stream_disposition=attached_pic', '-of', 'json', file], 30000));
            pic = (out.streams || []).some(s => s.codec_type === 'video' && s.disposition && s.disposition.attached_pic);
        } catch (_) { return null; }
        this.cache[file] = [st.size, Math.round(st.mtimeMs), pic];
        return pic;
    }

    /**
     * What each album folder needs. Returns findings { kind, path, files, release?, action, reason }:
     * cover-not-embedded, cover-kept, cover-miss, cover-no-release, cover-file-missing.
     */
    async inspect({ onAlbum = null } = {}) {
        const findings = [];
        for (const album of this.albums()) {
            if (onAlbum) onAlbum(album);
            const bare = [];
            for (const f of album.songs) if ((await this.hasPicture(f)) === false && EMBEDDABLE.test(f)) bare.push(f);
            const base = { part: 4, path: album.dir, files: bare.length };
            if (MIXED_FOLDER.test(path.basename(album.dir))) {
                // songs of different albums: one picture would be the wrong cover for most of them
                if (bare.length) findings.push({ ...base, kind: 'cover-mixed-folder', action: 'report', reason: 'songs of several albums in one folder: no single cover' });
                continue;
            }
            if (album.picture) {
                if (bare.length) findings.push({ ...base, kind: 'cover-not-embedded', picture: album.picture, action: `embed the folder picture into ${bare.length} file(s)`, reason: 'a picture beside the songs, not in them' });
                continue;
            }
            if (!bare.length) {
                const withPic = album.songs.find(f => EMBEDDABLE.test(f) && this.cache[f] && this.cache[f][2]);
                if (withPic) findings.push({ ...base, kind: 'cover-file-missing', from: withPic, action: 'write cover.jpg from the embedded picture', reason: 'the songs carry a picture, no cover.jpg beside them' });
                continue;
            }
            const { release, group } = releaseOf(album.dir);
            if (!release) {
                findings.push({ ...base, kind: 'cover-no-release', action: 'report', reason: 'no picture and no MusicBrainz release in album.json' });
                continue;
            }
            const kept = await this.keptCover(release, group, { probeOnly: true });
            if (kept) findings.push({ ...base, kind: 'cover-kept', release, group, action: `write cover.jpg from the kept cover, embed into ${bare.length} file(s)`, reason: 'vault-raggae keeps this release\'s cover' });
            else findings.push({ ...base, kind: 'cover-miss', release, action: 'report: Music Drop\'s covers pass asks the Cover Art Archive', reason: 'no kept cover for this release yet' });
        }
        this.saveCache();
        return findings;
    }

    /** vault-raggae's kept cover of a release (JPEG bytes), never fetched from the Cover Art Archive; null if none. */
    async keptCover(release, group, { probeOnly = false } = {}) {
        const q = new URLSearchParams({ fetch: 'false' });
        if (group) q.set('rg', group);
        try {
            const r = await this.fetch(`${this.raggaeUrl}/v1/music/cover/${encodeURIComponent(release)}?${q}`, { signal: AbortSignal.timeout(30000) });
            if (!r.ok) return null;
            const buf = Buffer.from(await r.arrayBuffer());
            return probeOnly ? true : buf;
        } catch (_) {
            return null;
        }
    }

    /** Embeds a picture into one song, the audio stream copied; the file is replaced only once the copy is whole. */
    async embed(file, picture) {
        const ext = path.extname(file);
        const tmp = `${file}.cover-tmp${ext}`;
        const args = ['-v', 'error', '-y', '-i', file, '-i', picture, '-map', '0:a', '-map', '1:0', '-c', 'copy',
            '-disposition:v:0', 'attached_pic', '-map_metadata', '0'];
        if (/\.mp3$/i.test(file)) args.push('-id3v2_version', '3');
        args.push(tmp);
        try {
            await run(this.ffmpeg, args, 5 * 60 * 1000);
            if (!fs.existsSync(tmp) || fs.statSync(tmp).size < 1024) throw new Error('ffmpeg wrote nothing');
            fs.renameSync(tmp, file);
        } finally {
            if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
        }
        delete this.cache[file];
    }

    /** Carries out one finding of inspect(); returns { done, errors }. */
    async apply(f) {
        const res = { done: 0, errors: [] };
        const bareFiles = async (dir) => {
            const out = [];
            for (const name of fs.readdirSync(dir)) {
                const p = path.join(dir, name);
                if (EMBEDDABLE.test(name) && (await this.hasPicture(p)) === false) out.push(p);
            }
            return out;
        };
        let picture = f.picture;
        if (f.kind === 'cover-kept') {
            const bytes = await this.keptCover(f.release, f.group);
            if (!bytes) return { done: 0, errors: ['the kept cover went away'] };
            picture = path.join(f.path, 'cover.jpg');
            fs.writeFileSync(picture, bytes);
        } else if (f.kind === 'cover-file-missing') {
            await run(this.ffmpeg, ['-v', 'error', '-y', '-i', f.from, '-an', '-map', '0:v:0', '-c:v', 'copy', '-frames:v', '1', path.join(f.path, 'cover.jpg')]);
            return { done: 1, errors: [] };
        } else if (f.kind !== 'cover-not-embedded') {
            return res;
        }
        for (const file of await bareFiles(f.path)) {
            try {
                await this.embed(file, picture);
                res.done += 1;
            } catch (err) {
                res.errors.push(`${path.basename(file)}: ${err.message.slice(0, 160)}`);
            }
        }
        this.saveCache();
        return res;
    }
}

module.exports = { CoverService, releaseOf, EMBEDDABLE, FOLDER_PICTURE };
