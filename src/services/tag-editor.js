/**
 * Reading and writing a library file's tags for the desktop app's Song Info (operator, Tue 01 Dec 2026: edits go
 * into the file's tags, like Apple Music does).
 *
 *   read(file)              ffprobe: the container's and the audio stream's tags (lower-cased), the lyrics, the
 *                           embedded picture (a data: URL), codec / bitrate / sample rate / channels / duration
 *   write(file, changes)    ffmpeg stream copy (no re-encode) into a temporary file beside it, then swapped in;
 *                           the file keeps its modification time (the library's "Date Added").
 *                           changes = { tags: { title, artist, ... } (empty string removes a tag),
 *                                       lyrics: string | null (null: unchanged; '' removes),
 *                                       picture: { data: <base64>, mime } (replaces the embedded picture) }
 *
 * Tag names are ffmpeg's generic ones; each container maps them (MP4 ©nam / ©ART / aART / ©lyr, ID3 TIT2 / TPE1 /
 * TPE2 / USLT, Vorbis TITLE / ARTIST / ALBUMARTIST / LYRICS).
 */

const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const config = require('../config');

const EDITABLE = ['title', 'artist', 'album', 'album_artist', 'composer', 'genre', 'date', 'track', 'disc', 'comment',
    'grouping', 'compilation', 'copyright'];
const LYRICS_KEYS = ['lyrics', 'unsyncedlyrics', 'uslt', 'lyrics-eng', 'lyrics-xxx'];
const MAX_PICTURE_BYTES = 12 * 1024 * 1024;

function run(cmd, args, { timeout = 120000, encoding = 'utf8' } = {}) {
    return new Promise((resolve, reject) => {
        execFile(cmd, args, { timeout, windowsHide: true, maxBuffer: 64 * 1024 * 1024, encoding }, (err, stdout, stderr) => {
            if (err) { err.message = `${path.basename(cmd)}: ${String(stderr || err.message).trim().split('\n').slice(-2).join(' ')}`; reject(err); }
            else resolve(stdout);
        });
    });
}

class TagEditor {
    constructor({ ffmpeg = config.FFMPEG_PATH, ffprobe = config.FFPROBE_PATH } = {}) {
        this.ffmpeg = ffmpeg;
        this.ffprobe = ffprobe;
    }

    async read(file) {
        const out = await run(this.ffprobe, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file]);
        const data = JSON.parse(out);
        const streams = data.streams || [];
        const audio = streams.find(s => s.codec_type === 'audio') || {};
        const pic = streams.find(s => s.codec_type === 'video' && s.disposition && s.disposition.attached_pic);
        const tags = {};
        for (const src of [audio.tags || {}, (data.format && data.format.tags) || {}]) {
            for (const [k, v] of Object.entries(src)) tags[k.toLowerCase()] = String(v);
        }
        const lyricsKey = Object.keys(tags).find(k => LYRICS_KEYS.includes(k) || k.startsWith('lyrics'));
        const lyrics = lyricsKey ? tags[lyricsKey] : null;
        if (lyricsKey) delete tags[lyricsKey];
        let picture = null;
        if (pic) {
            try {
                const buf = await run(this.ffmpeg, ['-v', 'error', '-i', file, '-map', `0:${pic.index}`, '-c', 'copy', '-f', 'image2pipe', '-'], { encoding: 'buffer' });
                const mime = pic.codec_name === 'png' ? 'image/png' : 'image/jpeg';
                if (buf.length) picture = `data:${mime};base64,${buf.toString('base64')}`;
            } catch (_) { /* no picture shown */ }
        }
        const fmt = data.format || {};
        return {
            tags,
            lyrics,
            picture,
            format: {
                container: fmt.format_long_name || fmt.format_name || null,
                codec: audio.codec_name || null,
                codecLong: audio.codec_long_name || null,
                profile: audio.profile || null,
                bitRate: parseInt(audio.bit_rate || fmt.bit_rate, 10) || null,
                sampleRate: parseInt(audio.sample_rate, 10) || null,
                channels: audio.channels || null,
                channelLayout: audio.channel_layout || null,
                bitsPerSample: parseInt(audio.bits_per_raw_sample || audio.bits_per_sample, 10) || null,
                duration: parseFloat(fmt.duration || audio.duration) || null,
                size: parseInt(fmt.size, 10) || null,
            },
        };
    }

    /** The ffmpeg arguments that write `changes` from `file` into `tmp` (exported for the tests). */
    args(file, tmp, { tags = {}, lyrics = null, picture = null } = {}, pictureFile = null) {
        const ext = path.extname(file).toLowerCase();
        const a = ['-v', 'error', '-y', '-i', file];
        if (pictureFile) a.push('-i', pictureFile);
        if (pictureFile) a.push('-map', '0:a', '-map', '1:v');
        else a.push('-map', '0');
        a.push('-c', 'copy', '-map_metadata', '0');
        for (const [k, v] of Object.entries(tags)) {
            if (!EDITABLE.includes(k)) continue;
            a.push('-metadata', `${k}=${v == null ? '' : String(v)}`);
        }
        if (lyrics !== null && lyrics !== undefined) a.push('-metadata', `lyrics=${String(lyrics)}`);
        if (pictureFile) a.push('-disposition:v:0', 'attached_pic');
        if (ext === '.mp3') a.push('-id3v2_version', '3', '-write_id3v1', '1');
        if (ext === '.m4a' || ext === '.mp4' || ext === '.aac') a.push('-f', 'ipod');
        a.push(tmp);
        void picture;
        return a;
    }

    async write(file, changes = {}) {
        const tags = Object.fromEntries(Object.entries(changes.tags || {}).filter(([k]) => EDITABLE.includes(k)));
        const lyrics = changes.lyrics === undefined ? null : changes.lyrics;
        const picture = changes.picture && changes.picture.data ? changes.picture : null;
        if (!Object.keys(tags).length && lyrics === null && !picture) return { changed: false };

        const st = fs.statSync(file);
        const ext = path.extname(file);
        // unique per write: two saves of the same song at once never share a temporary file
        const nonce = `${process.pid}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
        const tmp = path.join(path.dirname(file), `.${path.basename(file, ext)}.vm-tags-${nonce}${ext}`);
        let pictureFile = null;
        try {
            if (picture) {
                const buf = Buffer.from(String(picture.data), 'base64');
                if (!buf.length || buf.length > MAX_PICTURE_BYTES) throw new Error('picture: empty or over 12 MB');
                pictureFile = path.join(path.dirname(file), `.${path.basename(file, ext)}.vm-art-${nonce}${picture.mime === 'image/png' ? '.png' : '.jpg'}`);
                fs.writeFileSync(pictureFile, buf);
            }
            await run(this.ffmpeg, this.args(file, tmp, { tags, lyrics }, pictureFile));
            const out = fs.statSync(tmp);
            if (!out.size) throw new Error('ffmpeg wrote an empty file');
            fs.renameSync(tmp, file);                                       // the original is replaced only now
            fs.utimesSync(file, st.atime, st.mtime);                        // the library's "Date Added" stays
        } finally {
            for (const f of [tmp, pictureFile]) { if (f) { try { fs.unlinkSync(f); } catch (_) {} } }
        }
        return { changed: true };
    }
}

module.exports = { TagEditor, EDITABLE };
