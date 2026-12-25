/**
 * Shrinks songs to AAC 128 kbps (.m4a) to keep the library small while staying listenable.
 *
 * A file is re-encoded only when it saves space:
 *   - lossless (FLAC, ALAC, WAV, AIFF, APE, WavPack): always;
 *   - lossy above COMPRESS_SKIP_KBPS (170: anything ~160k or below is left alone, since a second lossy pass costs
 *     quality and saves little);
 *   - and only when the estimated result is under 90 % of the file (checked again on the real result).
 *
 * Tags and the cover picture are copied. The result replaces the original: `song.mp3` becomes `song.m4a`, and the
 * sidecars named after the full file name (`song.mp3.json`, `song.mp3.meta.json`, vault-explorer's sidecar-names.js)
 * are renamed with it; stem-named ones (`song.nfo`, `song.json`) need nothing.
 *
 * Measured Sat 28 Nov 2026 on the Ryzen 5 7600X, one ffmpeg per core: ~100-130x real time for AAC; the whole
 * 87 h library is ~7-8 min with 12 workers. Audio encoders are CPU-only (NVENC/AMF are video encoders).
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const config = require('../config');
const { fixTags } = require('./tag-text');
const { TagEditor } = require('./tag-editor');

const LOSSLESS_CODECS = new Set(['flac', 'alac', 'ape', 'wavpack', 'tta', 'mlp', 'truehd']);
const AUDIO_EXT = new Set(['.mp3', '.flac', '.m4a', '.wav', '.ogg', '.aac', '.opus', '.wma', '.aiff', '.aif', '.ape', '.wv']);

function run(cmd, args, { timeout = 10 * 60 * 1000 } = {}) {
    return new Promise((resolve, reject) => {
        execFile(cmd, args, { timeout, windowsHide: true, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
            if (err) {
                err.stderr = stderr;
                reject(err);
            } else {
                resolve(stdout);
            }
        });
    });
}

let made = 0;
/** A temporary file no other encode uses: two songs of one name (a FLAC and its MP3, `Track01` of three albums) used to
 *  be written into the same one at once, which left 12 broken songs (found Thu 24 Dec 2026). */
const tmpName = (stem) => `.${stem}.${process.pid}-${++made}.vwtmp.m4a`;

class CompressionService {
    constructor({
        ffmpeg = config.FFMPEG_PATH,
        ffprobe = config.FFPROBE_PATH,
        bitrateKbps = config.COMPRESS_BITRATE_KBPS,
        skipKbps = config.COMPRESS_SKIP_KBPS,
        concurrency = Math.max(1, os.cpus().length - 2),
    } = {}) {
        this.ffmpeg = ffmpeg;
        this.ffprobe = ffprobe;
        this.bitrateKbps = bitrateKbps;
        this.skipKbps = skipKbps;
        this.concurrency = concurrency;
    }

    run(args) { return run(this.ffmpeg, args); }

    async probe(file, { timeout = 60000 } = {}) {
        const out = await run(this.ffprobe, [
            '-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file,
        ], { timeout });
        const data = JSON.parse(out);
        const audio = (data.streams || []).find(s => s.codec_type === 'audio');
        const cover = (data.streams || []).find(s => s.codec_type === 'video');
        const duration = parseFloat((data.format && data.format.duration) || (audio && audio.duration) || 0);
        const size = parseInt((data.format && data.format.size) || 0, 10) || fs.statSync(file).size;
        const coverBytes = cover ? (parseInt(cover.tags && cover.tags.NUMBER_OF_BYTES, 10) || 0) : 0;
        // the audio stream's own bitrate when given (a cover inflates the container's), else the container's
        let kbps = parseInt((audio && audio.bit_rate) || 0, 10) / 1000;
        if (!kbps && duration > 0) kbps = ((size - coverBytes) * 8) / duration / 1000;
        // tag names differ by container (ID3 TPE2 -> album_artist, Vorbis ALBUMARTIST); compare lower-cased
        // text a tagger wrote in the wrong UTF-16 byte order is put right (tag-text.js); `fixedTags` lists it
        const { tags: raw, changed: fixedTags } = fixTags({ ...((audio && audio.tags) || {}), ...((data.format && data.format.tags) || {}) });
        const tags = {};
        for (const [k, v] of Object.entries(raw)) tags[k.toLowerCase().replace(/[^a-z]/g, '')] = v;
        return {
            codec: audio ? audio.codec_name : null,
            kbps: Math.round(kbps),
            duration,
            size,
            hasCover: Boolean(cover),
            fixedTags,
            tags: {
                artist: tags.artist || null,
                albumArtist: tags.albumartist || null,
                album: tags.album || null,
                title: tags.title || null,
            },
        };
    }

    /**
     * Brings a finished download into the library without touching it (it keeps seeding): compressed to AAC when
     * that saves space, copied as it is otherwise, into <libraryRoot>\<album artist>\<album>\ from its tags
     * (`fallbackAlbum`, the torrent's name, when it has none). Its full-name sidecar (`song.flac.json`) is copied
     * along. Returns { file, action: 'compressed'|'copied'|'skipped'|'error', reason, output, before, after }.
     */
    async importFile(file, { libraryRoot, fallbackAlbum = 'Unknown Album', finalRoot = null, taken = new Map() }) {
        let info;
        try {
            info = await this.probe(file);
        } catch (err) {
            return { file, action: 'error', reason: `probe failed: ${(err.stderr || err.message).trim()}` };
        }
        const safe = (s) => String(s || '').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[. ]+$/, '').trim().slice(0, 120);
        const artistDir = safe(info.tags.albumArtist || info.tags.artist) || 'Unknown Artist';
        const albumDir = safe(info.tags.album || fallbackAlbum) || 'Unknown Album';
        const destDir = path.join(libraryRoot, artistDir, albumDir);
        const decision = this.decide(info);
        const stem = path.basename(file, path.extname(file));
        let output = decision.compress ? path.join(destDir, `${stem}.m4a`) : path.join(destDir, path.basename(file));
        // `taken`: what this download already writes. The same song twice (FLAC and MP3) is written once; another song of
        // that name gets a name of its own
        const outExt = path.extname(output);
        for (let n = 2; taken.has(output.toLowerCase()); n++) {
            const other = taken.get(output.toLowerCase());
            if (Math.abs(other.duration - info.duration) <= 2 && (other.tags.title || '') === (info.tags.title || '')) {
                return { file, action: 'skipped', reason: 'the same song twice in this download', before: info.size };
            }
            output = path.join(destDir, `${stem} (${n})${outExt}`);
        }
        taken.set(output.toLowerCase(), info);
        if (fs.existsSync(output)) return { file, action: 'skipped', reason: 'already in the library', output, before: info.size };
        // written to a staging folder (finish-service): the song may already be in the library it is headed for
        if (finalRoot && fs.existsSync(path.join(finalRoot, path.relative(libraryRoot, output)))) {
            return { file, action: 'skipped', reason: 'already in the library', output: path.join(finalRoot, path.relative(libraryRoot, output)), before: info.size };
        }
        fs.mkdirSync(destDir, { recursive: true });
        try {
            if (!decision.compress) {
                fs.copyFileSync(file, output);
                // the copy, not the seeding original, gets its tags put right
                if (Object.keys(info.fixedTags || {}).length) await new TagEditor({ ffmpeg: this.ffmpeg, ffprobe: this.ffprobe }).write(output, { tags: info.fixedTags });
            } else {
                const tmp = path.join(destDir, tmpName(stem));
                try {
                    try {
                        await run(this.ffmpeg, this._encodeArgs(file, tmp, info.hasCover, info.fixedTags));
                    } catch (err) {
                        if (!info.hasCover) throw err;
                        await run(this.ffmpeg, this._encodeArgs(file, tmp, false, info.fixedTags));
                    }
                    await this.checkDuration(file, info, await this.probe(tmp));
                    fs.renameSync(tmp, output);
                } finally {
                    if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
                }
            }
            if (fs.existsSync(`${file}.json`) && !fs.existsSync(`${output}.json`)) fs.copyFileSync(`${file}.json`, `${output}.json`);
            const after = fs.statSync(output).size;
            return { file, action: decision.compress ? 'compressed' : 'copied', reason: decision.reason, output, before: info.size, after };
        } catch (err) {
            return { file, action: 'error', reason: (err.stderr || err.message || String(err)).trim().slice(0, 300) };
        }
    }

    /** importFile for every audio file under `paths`, `concurrency` at a time. */
    async importPaths(paths, { libraryRoot, fallbackAlbum, finalRoot = null, onResult = null } = {}) {
        const files = this.collect(paths, { skipHidden: false });
        const results = [];
        const taken = new Map();
        let cursor = 0;
        const worker = async () => {
            while (cursor < files.length) {
                const file = files[cursor++];
                const r = await this.importFile(file, { libraryRoot, fallbackAlbum, finalRoot, taken });
                results.push(r);
                if (onResult) onResult(r, results.length, files.length);
            }
        };
        await Promise.all(Array.from({ length: Math.min(this.concurrency, files.length) }, worker));
        const done = results.filter(r => r.action === 'compressed' || r.action === 'copied');
        return {
            scanned: files.length,
            compressed: results.filter(r => r.action === 'compressed').length,
            copied: results.filter(r => r.action === 'copied').length,
            skipped: results.filter(r => r.action === 'skipped').length,
            errors: results.filter(r => r.action === 'error'),
            bytesBefore: done.reduce((n, r) => n + (r.before || 0), 0),
            bytesAfter: done.reduce((n, r) => n + (r.after || 0), 0),
            outputs: results.filter(r => r.output && (r.action === 'compressed' || r.action === 'copied')).map(r => r.output),
            results,
        };
    }

    /** { compress: bool, reason } for a probed file. Pure: tests call it directly. */
    decide(info) {
        if (!info.codec) return { compress: false, reason: 'no audio stream' };
        if (!(info.duration > 0)) return { compress: false, reason: 'unknown duration' };
        const lossless = LOSSLESS_CODECS.has(info.codec) || info.codec.startsWith('pcm_');
        if (!lossless && info.kbps <= this.skipKbps) {
            return { compress: false, reason: `already ${info.kbps} kbps (<= ${this.skipKbps})` };
        }
        const estimate = (info.duration * this.bitrateKbps * 1000) / 8 + 64 * 1024; // + container and cover margin
        if (estimate >= info.size * 0.9) {
            return { compress: false, reason: 'would not save space' };
        }
        return {
            compress: true,
            reason: lossless ? `lossless ${info.codec}` : `${info.codec} ${info.kbps} kbps`,
            estimatedBytes: Math.round(estimate),
        };
    }

    /**
     * Throws when the encode lost or gained audio. The probe's duration is not always the audio's: an MP3 without a
     * Xing/Info header gets one estimated from its bitrate, and its embedded cover counts as audio there (Tue 08 Dec
     * 2026: "11. Cutthroat.mp3" probed 191.1 s, decodes to 169.7 s, and every such file of 14 torrents failed the
     * import as "duration changed", so they were never tagged imported and Clean up kept them). On a mismatch the
     * source is decoded to measure it, and that is what the result must match.
     */
    async checkDuration(source, info, out) {
        const close = (a, b) => Math.abs(a - b) <= Math.max(1, b * 0.01);
        if (close(out.duration, info.duration)) return;
        const real = await this.decodedDuration(source).catch(() => null);
        if (real && close(out.duration, real)) return;
        const measured = real ? `, ${real.toFixed(1)} s decoded` : '';
        throw new Error(`duration changed (${info.duration.toFixed(1)} s${measured} -> ${out.duration.toFixed(1)} s)`);
    }

    /** The audio's length found by decoding it (ffmpeg's last "time=" of a null output), in seconds. */
    decodedDuration(file) {
        return new Promise((resolve, reject) => {
            execFile(this.ffmpeg, ['-hide_banner', '-nostdin', '-i', file, '-map', '0:a:0', '-f', 'null', '-'],
                { timeout: 10 * 60 * 1000, windowsHide: true, maxBuffer: 64 * 1024 * 1024 }, (err, _stdout, stderr) => {
                    if (err) return reject(err);
                    const times = String(stderr).match(/time=(\d+):(\d+):(\d+(?:\.\d+)?)/g) || [];
                    const last = times.length ? times[times.length - 1].slice(5).split(':').map(Number) : null;
                    if (!last) return reject(new Error('no time= in the decode'));
                    resolve(last[0] * 3600 + last[1] * 60 + last[2]);
                });
        });
    }

    _encodeArgs(input, output, withCover, fixedTags = {}) {
        const args = ['-v', 'error', '-y', '-i', input, '-map', '0:a:0'];
        if (withCover) args.push('-map', '0:v:0?', '-c:v', 'copy', '-disposition:v:0', 'attached_pic');
        args.push('-c:a', 'aac', '-b:a', `${this.bitrateKbps}k`, '-map_metadata', '0');
        for (const [k, v] of Object.entries(fixedTags || {})) args.push('-metadata', `${k}=${v}`);
        args.push('-movflags', '+faststart', output);
        return args;
    }

    /** Renames the sidecars named after the whole file (`song.mp3.json` -> `song.m4a.json`). */
    _moveSidecars(from, to) {
        if (from === to) return;
        for (const suffix of ['.json', '.meta.json']) {
            const src = from + suffix;
            const dst = to + suffix;
            if (fs.existsSync(src) && !fs.existsSync(dst)) fs.renameSync(src, dst);
        }
    }

    /**
     * Compresses one file in place (see the header). Returns { file, action: 'compressed'|'skipped'|'planned'|'error',
     * reason, before, after, output }.
     */
    async compressFile(file, { dryRun = false } = {}) {
        let info;
        try {
            info = await this.probe(file);
        } catch (err) {
            return { file, action: 'error', reason: `probe failed: ${(err.stderr || err.message).trim()}` };
        }
        const decision = this.decide(info);
        if (!decision.compress) return { file, action: 'skipped', reason: decision.reason, before: info.size };

        const dir = path.dirname(file);
        const stem = path.basename(file, path.extname(file));
        const target = path.join(dir, `${stem}.m4a`);
        if (target.toLowerCase() !== file.toLowerCase() && fs.existsSync(target)) {
            return { file, action: 'skipped', reason: `${stem}.m4a already exists`, before: info.size };
        }
        if (dryRun) {
            return { file, action: 'planned', reason: decision.reason, before: info.size, after: decision.estimatedBytes, output: target };
        }

        const tmp = path.join(dir, tmpName(stem));
        try {
            try {
                await run(this.ffmpeg, this._encodeArgs(file, tmp, info.hasCover));
            } catch (err) {
                if (!info.hasCover) throw err;
                await run(this.ffmpeg, this._encodeArgs(file, tmp, false)); // a cover ffmpeg cannot carry: drop it
            }
            const out = await this.probe(tmp);
            await this.checkDuration(file, info, out);
            if (out.size >= info.size * 0.95) {
                fs.unlinkSync(tmp);
                return { file, action: 'skipped', reason: 'result was not smaller', before: info.size };
            }
            if (target.toLowerCase() !== file.toLowerCase() && fs.existsSync(target)) {
                fs.unlinkSync(tmp);              // another file of that name became it meanwhile
                return { file, action: 'skipped', reason: `${stem}.m4a already exists`, before: info.size };
            }
            fs.renameSync(tmp, target); // replaces `file` itself when it was already .m4a (ALAC, high-bitrate AAC)
            if (target.toLowerCase() !== file.toLowerCase()) fs.unlinkSync(file);
            this._moveSidecars(file, target);
            return { file, action: 'compressed', reason: decision.reason, before: info.size, after: out.size, output: target };
        } catch (err) {
            if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
            return { file, action: 'error', reason: (err.stderr || err.message || String(err)).trim().slice(0, 300) };
        }
    }

    /**
     * Audio files under the given files / folders, skipping `exclude` folders and our own temp files. Inside a folder
     * walked, `skipHidden` (the default) leaves out dot folders (.downloads, .incomplete: torrents still seeding) and
     * AppleMusic_Backup, as the library scan does.
     */
    collect(paths, { exclude = [], skipHidden = true } = {}) {
        const excluded = exclude.map(p => path.resolve(p).toLowerCase());
        const files = [];
        const walk = (p) => {
            const resolved = path.resolve(p);
            if (excluded.some(e => resolved.toLowerCase() === e || resolved.toLowerCase().startsWith(e + path.sep))) return;
            let stat;
            try { stat = fs.statSync(resolved); } catch (_) { return; }
            if (stat.isDirectory()) {
                for (const name of fs.readdirSync(resolved)) {
                    if (skipHidden && (name.startsWith('.') || name.toLowerCase() === 'applemusic_backup')) continue;
                    walk(path.join(resolved, name));
                }
            } else if (AUDIO_EXT.has(path.extname(resolved).toLowerCase()) && !path.basename(resolved).includes('.vwtmp.')) {
                files.push(resolved);
            }
        };
        for (const p of [].concat(paths)) walk(p);
        return files;
    }

    /** Compresses every audio file under `paths` with `concurrency` ffmpeg processes; returns a summary. */
    async compressPaths(paths, { dryRun = false, exclude = [], onResult = null } = {}) {
        const files = this.collect(paths, { exclude });
        const results = [];
        let cursor = 0;
        const worker = async () => {
            while (cursor < files.length) {
                const file = files[cursor++];
                const result = await this.compressFile(file, { dryRun });
                results.push(result);
                if (onResult) onResult(result, results.length, files.length);
            }
        };
        await Promise.all(Array.from({ length: Math.min(this.concurrency, files.length) }, worker));
        const changed = results.filter(r => r.action === 'compressed' || r.action === 'planned');
        const before = changed.reduce((n, r) => n + (r.before || 0), 0);
        const after = changed.reduce((n, r) => n + (r.after || 0), 0);
        return {
            dryRun,
            scanned: files.length,
            compressed: results.filter(r => r.action === 'compressed').length,
            planned: results.filter(r => r.action === 'planned').length,
            skipped: results.filter(r => r.action === 'skipped').length,
            errors: results.filter(r => r.action === 'error'),
            bytesBefore: before,
            bytesAfter: after,
            bytesSaved: before - after,
            results,
        };
    }
}

module.exports = { CompressionService, LOSSLESS_CODECS };
