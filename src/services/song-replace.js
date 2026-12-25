/**
 * Damaged library songs put right with a new download (michael, Thu 24 Dec 2026: 13 songs ffmpeg cannot decode whole).
 * A request carries `replace: [{ path, title, artist, album, length, mbid }]`; when its torrent is finished, each of
 * these files is replaced by the download's copy of the song, or left exactly as it is.
 *
 * A copy is taken only when it is the song (title, version words, artist when tagged), decodes to its end without one
 * ffmpeg error, and is as long as the recording (LENGTH_S). What is made from it is checked the same way before the
 * damaged file is touched.
 *
 * The song stays the same song: same path (vault-music's id, playlists and favourites go by it), its sidecar (plays, who
 * it is here for), and its `vw.id` stream, which vault-raggae knows it by. The damaged file goes to the recycle bin.
 */

const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const sidecarRecord = require('../../desktop/src/sidecar-record');
const { norm, sameArtist } = require('./tag-check-service');
const { nameKey } = require('./names');

const LENGTH_S = 3;
const VERSION = /\b(live|unplugged|remix|mix|acoustic|instrumental|karaoke|demo|clean|censored|edited|edit|acapella|a cappella|sped up|slowed|nightcore|extended|cover|tribute|rehearsal)\b/gi;
const words = (s) => new Set(nameKey(s).match(VERSION) || []);
const ID_STREAM = 'vw.id';

class SongReplacer {
    constructor({ compression, recycle, afterwards = null } = {}) {
        this.compression = compression;
        this.recycle = recycle;                    // (path) => Promise: the Windows recycle bin
        this.afterwards = afterwards;              // (paths) => Promise: vault-raggae reads their tags again
    }

    /** Decodes the whole song: { clean, seconds, error }. */
    decode(file) {
        return new Promise((resolve) => {
            execFile(this.compression.ffmpeg, ['-v', 'error', '-nostdin', '-nostats', '-progress', 'pipe:1', '-i', file, '-map', '0:a:0', '-f', 'null', '-'],
                { timeout: 10 * 60 * 1000, windowsHide: true, maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
                    const at = [...String(stdout).matchAll(/out_time_us=(\d+)/g)].pop();
                    const said = String(stderr || '').trim();
                    resolve({ clean: !err && !said, seconds: at ? Number(at[1]) / 1e6 : 0, error: said.split('\n')[0].slice(0, 160) || (err ? err.message.slice(0, 160) : null) });
                });
        });
    }

    /** Why a file of the download is not this song, or null when it is (its length and soundness come after). */
    static notTheSong(target, file, tags = {}) {
        const name = path.basename(file, path.extname(file));
        const bare = (s) => norm(String(s || '').replace(VERSION, ' '));
        const inName = nameKey(String(target.title).replace(VERSION, ' ')).split(' ').filter(Boolean);
        // a rip with neither titles nor names (`Track03`): by its number, in a folder named after the album
        const n = /^(?:track|piste)?\s*0*(\d{1,2})$/i.exec(name);
        if (!tags.title && target.track && target.album && n && Number(n[1]) === target.track
            && nameKey(path.basename(path.dirname(file))).includes(nameKey(target.album))) return null;
        const titled = tags.title ? bare(tags.title) === bare(target.title) : inName.every(w => ` ${nameKey(name)} `.includes(` ${w} `));
        if (!titled) return 'another title';
        // a word of the artist's name is no version (the band Live)
        const theirs = words(target.artist);
        const said = (s) => new Set([...words(s)].filter(w => !theirs.has(w)));
        const want = said(target.title);
        const has = said(`${tags.title || ''} ${name}`);
        const around = said(`${path.basename(path.dirname(file))} ${tags.album || ''}`);
        if ([...has].some(w => !want.has(w)) || [...want].some(w => !has.has(w) && !around.has(w))) return 'another version';
        if (!want.has('live') && around.has('live')) return 'a live album';
        if (tags.artist && target.artist && !sameArtist(tags.artist, target.artist)) return `by ${tags.artist}`;
        return null;
    }

    /** Replaces what it can: { done: [{ path, from }], left: [{ path, reason }], used: files that were some target's song }. */
    async replace(targets, files) {
        const done = [];
        const left = [];
        const used = new Set();
        const probed = [];
        for (const file of files) {
            try { probed.push({ file, info: await this.compression.probe(file) }); } catch (_) { /* unreadable: no candidate */ }
        }
        for (const target of targets) {
            if (!fs.existsSync(target.path)) { left.push({ path: target.path, reason: 'no longer in the library' }); continue; }
            const mine = probed.filter(p => !SongReplacer.notTheSong(target, p.file, p.info.tags))
                .sort((a, b) => b.info.kbps - a.info.kbps);                       // the best copy first
            let why = 'not in this release';
            let took = null;
            for (const p of mine) used.add(p.file);              // another copy of it is no extra song
            for (const p of mine) {
                const heard = await this.decode(p.file);
                if (!heard.clean) { why = `the new copy is damaged too (${heard.error})`; continue; }
                if (Math.abs(heard.seconds - target.length) > LENGTH_S) { why = `another version: ${Math.round(heard.seconds)} s instead of ${Math.round(target.length)} s`; continue; }
                try { await this._swap(target, p); took = p; break; } catch (err) { why = `not replaced: ${(err.stderr || err.message).trim().slice(0, 200)}`; }
            }
            if (took) done.push({ path: target.path, from: path.basename(took.file) });
            else left.push({ path: target.path, reason: why });
        }
        if (done.length && this.afterwards) await Promise.resolve(this.afterwards(done.map(d => d.path))).catch(() => {});
        return { done, left, used: [...used] };
    }

    _args(target, { file, info }, out, cover) {
        const ext = path.extname(target.path).toLowerCase();
        const c = this.compression;
        const a = ['-v', 'error', '-y', '-i', file, '-map', '0:a:0'];
        if (cover) a.push('-map', '0:v:0?', '-c:v', 'copy', '-disposition:v:0', 'attached_pic');
        if (ext === '.m4a') a.push(...(info.codec === 'aac' && info.kbps <= c.skipKbps ? ['-c:a', 'copy'] : ['-c:a', 'aac', '-b:a', `${c.bitrateKbps}k`]), '-movflags', '+faststart');
        else if (ext === '.mp3') a.push(...(info.codec === 'mp3' ? ['-c:a', 'copy'] : ['-c:a', 'libmp3lame', '-q:a', '2']), '-id3v2_version', '3');
        else throw new Error(`a ${ext} file is not replaced`);
        a.push('-map_metadata', '0');
        for (const k of ['title', 'artist', 'album']) if (target[k]) a.push('-metadata', `${k}=${target[k]}`);
        return [...a, out];
    }

    async _swap(target, candidate) {
        const old = target.path;
        const ext = path.extname(old);
        const tmp = path.join(path.dirname(old), `.${path.basename(old, ext)}.${process.pid}-${Date.now().toString(36)}.vwtmp${ext}`);
        try {
            try { await this.compression.run(this._args(target, candidate, tmp, candidate.info.hasCover)); } catch (err) {
                if (!candidate.info.hasCover) throw err;
                await this.compression.run(this._args(target, candidate, tmp, false));       // a cover this container does not take
            }
            const heard = await this.decode(tmp);
            if (!heard.clean || Math.abs(heard.seconds - target.length) > LENGTH_S) throw new Error(`the file made from it is not sound (${heard.error || `${heard.seconds} s`})`);
            const st = fs.statSync(old);
            let id = null;
            try { id = fs.readFileSync(`${old}:${ID_STREAM}`); } catch (_) { /* not in the media index yet */ }
            if (id) fs.writeFileSync(`${tmp}:${ID_STREAM}`, id);
            fs.utimesSync(tmp, st.atime, st.mtime);                                          // "Date Added" stays
            await this.recycle(old);
            if (fs.existsSync(old)) throw new Error('the damaged file is in use');
            for (let k = 0; ; k++) {
                try { fs.renameSync(tmp, old); break; } catch (err) { if (k >= 9) throw err; await new Promise(r => setTimeout(r, 1000)); }
            }
        } finally {
            if (fs.existsSync(old)) try { fs.unlinkSync(tmp); } catch (_) { /* renamed */ }  // never the only copy left
        }
        const { record } = sidecarRecord.read(old);
        const { origin, originAt, originRequest, kind } = record.pipeline || {};
        const at = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
        // what the damaged file was matched to and heard as is worked out again; plays, options and origin stay
        sidecarRecord.update(old, {
            pipeline: JSON.parse(JSON.stringify({ origin, originAt, originRequest, kind, compressed: { at, action: 'compressed', reason: 'replaced a damaged file', error: null }, replaced: { at, from: path.basename(candidate.file) } })),
            ...('isValid' in record ? { isValid: true, isValidReason: 'replaced: decodes whole', isValidCheckedAt: at } : {}),
        });
    }
}

module.exports = { SongReplacer, LENGTH_S };
