/**
 * Imported songs against the MusicBrainz recording they were matched to (docs/PLAN-20261203-PIPELINE-TRIAGE.md,
 * Part 6; operator, Sat 05 Dec 2026: "imported songs should be checked against musicbrainz").
 *
 * Every song listed in an album.json sidecar (vault-music writes one per imported album, each track with its
 * recordingMbid) is compared with that recording in vault-raggae's MusicBrainz store (POST /v1/sql/musicbrainz, 200
 * MBIDs a read): the file's title and artist tags and its duration (±5 s). A difference is reported, never repaired:
 * a wrong duration usually means the file is another recording (a live take, a radio edit) with the matched tags.
 *
 * ffprobe answers are cached by size and mtime, recordings by MBID (data/triage/tag-cache.json): the first run probes
 * every imported song, later runs only new or changed files.
 */

const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const config = require('../config');

const DURATION_SLACK_S = 5;
const MBID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CHUNK = 200;

/**
 * Letters and digits only, accents and case folded, "&" / "'n'" read as "and", "$" as "s", a featured artist left out of a title:
 * "Who I’ll Never Be" and "Who I'll never be", "Kill Rock & Roll" and "Kill Rock ’n Roll", "ROCKSTAR (feat. Roddy
 * Ricch) - BLM REMIX" and "ROCKSTAR (BLM REMIX)", "Travi$ Scott" and "Travis Scott" compare equal.
 */
function norm(s, dropFeat = true) {
    let t = String(s || '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
    if (dropFeat) t = t.replace(/[([](?:feat|ft|featuring|with)\.?\s[^)\]]*[)\]]/g, ' ').replace(/\s(?:feat|ft|featuring)\.?\s.*$/, '');
    return t.replace(/\s*&\s*|\s+[’'‘]?n[’'‘]?\s+/g, ' and ')
        .replace(/\$/g, 's')
        .replace(/[^\p{L}\p{N}]+/gu, '');
}

/** The first name of a credit ("A feat. B", "A, B", "A & B" -> "A"). */
function primaryArtist(s) {
    return String(s || '').split(/[,;&/]|\s(?:x|feat\.?|ft\.?|featuring|with)\s/i)[0].trim();
}

/** A title without its last trailing version ("(Remastered 2011)", "[Live]", "(Album Version (Explicit))", " - Radio Edit"). */
function peel(title) {
    const t = String(title || '').trim();
    const close = t.endsWith(')') ? '(' : t.endsWith(']') ? '[' : null;
    if (close) {
        let depth = 0;
        for (let i = t.length - 1; i >= 0; i--) {
            if (t[i] === ')' || t[i] === ']') depth++;
            else if (t[i] === '(' || t[i] === '[') depth--;
            if (depth === 0) return i > 0 ? t.slice(0, i).trim() : t;
        }
        return t;
    }
    return t.replace(/\s-\s[^-]+$/, '').trim();
}

/** A title, then the same with its trailing versions taken off one by one: "Cool (Remix) [Mixed]", "Cool (Remix)", "Cool". */
function versions(title) {
    const out = [String(title || '').trim()];
    for (let t = peel(out[0]); t && t !== out[out.length - 1]; t = peel(t)) out.push(t);
    return out;
}

/**
 * Whether two titles name the same song: equal once folded, or one is the other plus version suffixes ("Cool (Jayda G
 * Remix) [Mixed]" and "Cool (Jayda G remix)", "Song - Radio Edit" and "Song"). Two different suffixes ("Dark-Side
 * Mix" and "Bright-Side Mix") differ, and so do "One" and "One More Time".
 */
function sameTitle(a, b) {
    const na = norm(a);
    const nb = norm(b);
    if (na === nb) return true;
    return versions(a).some(v => norm(v) === nb) || versions(b).some(v => norm(v) === na);
}

const mmss = (s) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`;

/**
 * What differs between a song (tags and duration in seconds) and its recording ({ name, length in ms, artist }).
 * Title: sameTitle. Artist: either credit, folded, contains the other's first
 * name ("Sam" and "Sam & Dave"). Duration: more than 5 s apart, when MusicBrainz knows the length. [] when they agree.
 */
function compareTrack(song, rec) {
    const out = [];
    if (norm(song.title) && norm(rec.name) && !sameTitle(song.title, rec.name)) out.push(`title "${song.title}" vs "${rec.name}"`);
    const sa = norm(song.artist, false);            // the whole credit: "A ft. B" holds B
    const ra = norm(rec.artist, false);
    if (sa && ra && !sa.includes(norm(primaryArtist(rec.artist), false)) && !ra.includes(norm(primaryArtist(song.artist), false))) {
        out.push(`artist "${song.artist}" vs "${rec.artist}"`);
    }
    if (rec.length && song.duration != null && Math.abs(song.duration - rec.length / 1000) > DURATION_SLACK_S) {
        out.push(`duration ${mmss(song.duration)} vs ${mmss(rec.length / 1000)}`);
    }
    return out;
}

function probe(ffprobe, file) {
    return new Promise((resolve, reject) => {
        execFile(ffprobe, ['-v', 'error', '-show_entries', 'format=duration:format_tags', '-of', 'json', file],
            { timeout: 30000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => {
                if (err) return reject(err);
                try {
                    const fmt = JSON.parse(stdout).format || {};
                    const tags = Object.fromEntries(Object.entries(fmt.tags || {}).map(([k, v]) => [k.toLowerCase(), v]));
                    const duration = Number(fmt.duration);
                    resolve({ title: tags.title || '', artist: tags.artist || '', duration: Number.isFinite(duration) ? Math.round(duration) : null });
                } catch (e) { reject(e); }
            });
    });
}

class TagCheckService {
    constructor({ roots = config.MUSIC_DIRS, exclude = [config.APPLE_MUSIC_BACKUP_DIR], ffprobe = config.FFPROBE_PATH,
        raggaeUrl = config.RAGGAE_URL, fetchImpl = globalThis.fetch, probeImpl = null, cachePath = null } = {}) {
        this.roots = roots;
        this.exclude = exclude.filter(Boolean).map(p => path.resolve(p).toLowerCase());
        this.raggaeUrl = raggaeUrl.replace(/\/$/, '');
        this.fetch = fetchImpl;
        this.probe = probeImpl || ((file) => probe(ffprobe, file));
        this.cachePath = cachePath;
        this.cache = { files: {}, recordings: {} };
        if (cachePath) try { Object.assign(this.cache, JSON.parse(fs.readFileSync(cachePath, 'utf8'))); } catch (_) { }
    }

    saveCache() {
        if (!this.cachePath) return;
        fs.mkdirSync(path.dirname(this.cachePath), { recursive: true });
        fs.writeFileSync(this.cachePath, JSON.stringify(this.cache));
    }

    /** Imported songs: { path, recordingMbid, dir } of each album.json track whose file exists. */
    songs() {
        const out = [];
        const walk = (dir) => {
            if (this.exclude.includes(path.resolve(dir).toLowerCase())) return;
            let entries;
            try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
            if (entries.some(e => e.isFile() && e.name === 'album.json')) {
                let data = null;
                try { data = JSON.parse(fs.readFileSync(path.join(dir, 'album.json'), 'utf8')); } catch (_) { }
                for (const t of (data && data.tracks) || []) {
                    if (!t.file || !MBID.test(t.recordingMbid || '')) continue;
                    const p = path.join(dir, t.file);
                    if (fs.existsSync(p)) out.push({ path: p, recordingMbid: t.recordingMbid.toLowerCase(), dir });
                }
            }
            for (const e of entries) if (e.isDirectory() && !e.name.startsWith('.')) walk(path.join(dir, e.name));
        };
        for (const root of this.roots) walk(root);
        return out;
    }

    /** A song's tags and duration (cached by size and mtime); null when it cannot be read. */
    async tagsOf(file) {
        let st;
        try { st = fs.statSync(file); } catch (_) { return null; }
        const hit = this.cache.files[file];
        if (hit && hit[0] === st.size && hit[1] === Math.round(st.mtimeMs)) return hit[2];
        let tags;
        try { tags = await this.probe(file); } catch (_) { return null; }
        this.cache.files[file] = [st.size, Math.round(st.mtimeMs), tags];
        return tags;
    }

    /**
     * The recordings of these MBIDs ({ name, length, artist }, or false when MusicBrainz has none), the cached ones
     * kept. Throws when the gateway cannot answer: then nothing is checked today.
     */
    async recordings(mbids) {
        const missing = [...new Set(mbids)].filter(m => !(m in this.cache.recordings));
        for (let i = 0; i < missing.length; i += CHUNK) {
            const part = missing.slice(i, i + CHUNK);
            const r = await this.fetch(`${this.raggaeUrl}/v1/sql/musicbrainz`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'x-vw-project': 'vault-music' },
                body: JSON.stringify({
                    op: 'read',
                    sql: `SELECT r.gid, r.name, r.length, ac.name AS artist FROM recordings r
                          JOIN artist_credits ac ON r.artist_credit_id = ac.id WHERE r.gid IN (${part.map(() => '?').join(', ')})`,
                    params: part,
                }),
                signal: AbortSignal.timeout(60000),
            });
            if (!r.ok) throw new Error(`/v1/sql/musicbrainz: HTTP ${r.status}`);
            const out = await r.json();
            const cols = out.columns || [];
            const found = new Map((out.rows || []).map(row => {
                const o = Object.fromEntries(cols.map((c, j) => [c, row[j]]));
                return [String(o.gid).toLowerCase(), { name: o.name, length: o.length || null, artist: o.artist || '' }];
            }));
            for (const m of part) this.cache.recordings[m] = found.get(m) || false;
        }
        return this.cache.recordings;
    }

    /**
     * Findings { part: 6, kind, path, recordingMbid, action: 'report', reason }: tag-mismatch (title, artist or
     * duration differ), tag-recording-unknown (the MBID is not in MusicBrainz: merged or removed since). Throws when the
     * gateway is down.
     */
    async inspect() {
        const songs = this.songs();
        const recs = await this.recordings(songs.map(s => s.recordingMbid));
        const findings = [];
        for (const s of songs) {
            const rec = recs[s.recordingMbid];
            const base = { part: 6, path: s.path, recordingMbid: s.recordingMbid, action: 'report' };
            if (rec === false) {
                findings.push({ ...base, kind: 'tag-recording-unknown', reason: 'the matched recording is not in MusicBrainz (merged or removed since)' });
                continue;
            }
            const tags = await this.tagsOf(s.path);
            if (!tags) continue;
            const diff = compareTrack(tags, rec);
            if (diff.length) findings.push({ ...base, kind: 'tag-mismatch', reason: diff.join('; ') });
        }
        this.saveCache();
        return findings;
    }
}

module.exports = { TagCheckService, compareTrack, sameTitle, versions, norm, primaryArtist, DURATION_SLACK_S };
