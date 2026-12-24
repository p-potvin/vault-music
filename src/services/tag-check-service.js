/**
 * Imported songs against the MusicBrainz recording they were matched to (docs/PLAN-20261203-PIPELINE-TRIAGE.md,
 * Part 6; operator, Sat 05 Dec 2026: "imported songs should be checked against musicbrainz").
 *
 * Every song listed in an album.json sidecar (vault-music writes one per imported album, each track with its
 * recordingMbid) is compared with that recording in vault-raggae's MusicBrainz store (POST /v1/sql/musicbrainz, 200
 * MBIDs a read): the file's title and artist tags and its duration (±5 s; looser for a YouTube download). A difference
 * is reported, never repaired: a wrong duration usually means the file is another recording (a live take, a radio
 * edit) with the matched tags. The one repair: a title that still holds a video's name (`tag-youtube-title`, docs/
 * PLAN-20261206-SONG-VERSIONS.md step 5) is rewritten by the triage's --apply. Podcasts (song-kind.js) are left out.
 *
 * ffprobe answers are cached by size and mtime, recordings by MBID (data/triage/tag-cache.json): the first run probes
 * every imported song, later runs only new or changed files.
 */

const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const config = require('../config');
const { nameKey, primaryArtist } = require('./names');
const { cleanVideoTitle, isVideoDownload, youtubeSlack } = require('./youtube-title');
const { isPodcast } = require('./song-kind');
const pipelineRecord = require('./pipeline-record');

const DURATION_SLACK_S = 5;
const MBID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CHUNK = 200;
const ONLINE_MAX = 60;                         // musicbrainz.org lookups a run, one a second
const ONLINE_KEEP_MS = 30 * 24 * 3600 * 1000;  // "not there" is asked again after this

/**
 * Letters and digits only, accents and case folded, "&" / "'n'" read as "and", "$" as "s", a featured artist left out of a title:
 * "Who I’ll Never Be" and "Who I'll never be", "Kill Rock & Roll" and "Kill Rock ’n Roll", "ROCKSTAR (feat. Roddy
 * Ricch) - BLM REMIX" and "ROCKSTAR (BLM REMIX)", "Travi$ Scott" and "Travis Scott" compare equal.
 */
function norm(s, dropFeat = true) {
    let t = String(s || '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
    if (dropFeat) t = t.replace(/[([](?:feat|ft|featuring|with)\.?\s[^)\]]*[)\]]/g, ' ').replace(/\s(?:feat|ft|featuring)\.?\s.*$/, '');
    return nameKey(t).replace(/ /g, '');   // the shared comparison, spaces out too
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

/** Whether two artist credits agree: either one, folded, holds the other's first name ("Sam" and "Sam & Dave"). */
function sameArtist(a, b) {
    const na = norm(a, false);                      // the whole credit: "A ft. B" holds B
    const nb = norm(b, false);
    if (!na || !nb) return false;
    return na.includes(norm(primaryArtist(b), false)) || nb.includes(norm(primaryArtist(a), false));
}

/**
 * What differs between a song (tags and duration in seconds; `albumArtist`, `file` when known) and its recording
 * ({ name, length in ms, artist; `composers` and `albumArtists` when looked up }). [] when they agree.
 *   - Title: sameTitle, on the tag as it is or without a video's name (youtube-title.js: "Artist - Song (Official
 *     Video)" is "Song").
 *   - Artist: sameArtist with the recording's credit. Also accepted (docs/PLAN-20261206-SONG-VERSIONS.md, to-do 3):
 *     the song's artist or album artist is a composer of the recording's work (Max Richter's pieces played by Jeroen van
 *     Veen), or the artist of the matched album when the recording is on it under another credit for that one track
 *     (bbno$'s "touch grass" credited to BABY GRAVY).
 *   - Duration: more than 5 s apart, when MusicBrainz knows the length; for a YouTube download, more than 20 s or
 *     10 % (its intro and outro).
 */
function compareTrack(song, rec) {
    const out = [];
    const credits = [song.artist, rec.artist].filter(Boolean);
    const cleaned = cleanVideoTitle(song.title, credits).title;
    if (norm(song.title) && norm(rec.name) && !sameTitle(song.title, rec.name) && !sameTitle(cleaned, rec.name)) {
        out.push(`title "${song.title}" vs "${rec.name}"`);
    }
    if (song.artist && rec.artist && !sameArtist(song.artist, rec.artist)) {
        const mine = [song.artist, song.albumArtist].filter(Boolean);
        const others = [...(rec.composers || []), ...(rec.albumArtists || [])];
        if (!others.some(o => mine.some(m => sameArtist(m, o)))) out.push(`artist "${song.artist}" vs "${rec.artist}"`);
    }
    if (rec.length && song.duration != null) {
        const recS = rec.length / 1000;
        const slack = isVideoDownload({ title: song.title, artist: song.artist, file: song.file }, [rec.artist]) ? youtubeSlack(recS) : DURATION_SLACK_S;
        if (Math.abs(song.duration - recS) > slack) out.push(`duration ${mmss(song.duration)} vs ${mmss(recS)}`);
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
                    resolve({ title: tags.title || '', artist: tags.artist || '', albumArtist: tags.album_artist || tags.albumartist || '',
                        duration: Number.isFinite(duration) ? Math.round(duration) : null });
                } catch (e) { reject(e); }
            });
    });
}

class TagCheckService {
    constructor({ roots = config.MUSIC_DIRS, exclude = [config.APPLE_MUSIC_BACKUP_DIR], ffprobe = config.FFPROBE_PATH,
        raggaeUrl = config.RAGGAE_URL, fetchImpl = globalThis.fetch, probeImpl = null, cachePath = null, online = null, now = Date.now } = {}) {
        this.online = online;                  // a MusicBrainzClient (1 request a second), or null: never ask
        this.now = now;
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

    /**
     * Imported songs: { path, recordingMbid, dir, file, releaseMbid, releaseGroupMbid, albumArtist } of each album.json
     * track whose file exists.
     */
    songs() {
        const out = [];
        const walk = (dir) => {
            if (this.exclude.includes(path.resolve(dir).toLowerCase())) return;
            let entries;
            try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
            if (entries.some(e => e.isFile() && e.name === 'album.json')) {
                let data = null;
                try { data = JSON.parse(fs.readFileSync(path.join(dir, 'album.json'), 'utf8')); } catch (_) { }
                const mb = (data && data.musicbrainz) || {};
                for (const t of (data && data.tracks) || []) {
                    if (!t.file || !MBID.test(t.recordingMbid || '')) continue;
                    const p = path.join(dir, t.file);
                    if (!fs.existsSync(p)) continue;
                    out.push({
                        path: p, recordingMbid: t.recordingMbid.toLowerCase(), dir, file: t.file,
                        releaseMbid: String(t.releaseMbid || mb.releaseMbid || '').toLowerCase() || null,
                        releaseGroupMbid: String(t.releaseGroupMbid || mb.releaseGroupMbid || '').toLowerCase() || null,
                        albumArtist: (data && data.artist) || '',
                    });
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
     * One read of the MusicBrainz store. Reads only, so a connection that breaks is tried once more: reading every
     * song's sidecar takes longer than the gateway keeps an idle connection, and the next read then met a closed one
     * (ECONNRESET, Thu 24 Dec 2026).
     */
    async _ask(opts) {
        const url = `${this.raggaeUrl}/v1/sql/musicbrainz`;
        try { return await this.fetch(url, opts); }
        catch (err) {
            if (err.name === 'TimeoutError') throw err;
            await new Promise(r => setTimeout(r, 200));
            return this.fetch(url, { ...opts, signal: AbortSignal.timeout(60000) });
        }
    }

    /**
     * The recordings of these MBIDs ({ name, length, artist }, or false when MusicBrainz has none), the cached ones
     * kept. Throws when the gateway cannot answer: then nothing is checked today.
     */
    async recordings(mbids) {
        const missing = [...new Set(mbids)].filter(m => !(m in this.cache.recordings));
        for (let i = 0; i < missing.length; i += CHUNK) {
            const part = missing.slice(i, i + CHUNK);
            const r = await this._ask({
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
     * Recordings the local copy lacks, looked up on musicbrainz.org (docs/PLAN-20261206-SONG-VERSIONS.md, to-do 4: most
     * of them are newer than the copy). MBID -> { name, length, artist }, or false when musicbrainz.org has none either;
     * an MBID not in the answer was not asked (no client, over ONLINE_MAX, or no reply).
     */
    async lookUpOnline(mbids) {
        const kept = this.cache.online = this.cache.online || {};
        const out = {};
        let asked = 0;
        for (const m of new Set(mbids)) {
            const hit = kept[m];
            if (hit && (hit.rec || this.now() - hit.at < ONLINE_KEEP_MS)) { out[m] = hit.rec; continue; }
            if (!this.online || asked >= ONLINE_MAX) continue;
            asked += 1;
            try {
                const r = await this.online._getJson(`https://${this.online.host}/ws/2/recording/${m}?inc=artist-credits&fmt=json`);
                const rec = r && r.title ? { name: r.title, length: r.length || null,
                    artist: (r['artist-credit'] || []).map(c => `${c.name || ''}${c.joinphrase || ''}`).join('') } : false;
                kept[m] = { at: this.now(), rec };
                out[m] = rec;
            } catch (_) { break; }                     // out of reach or refusing: the next run asks
        }
        return out;
    }

    async _sql(sql, params) {
        const r = await this._ask({
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-vw-project': 'vault-music' },
            body: JSON.stringify({ op: 'read', sql, params }),
            signal: AbortSignal.timeout(60000),
        });
        if (!r.ok) throw new Error(`/v1/sql/musicbrainz: HTTP ${r.status}`);
        const out = await r.json();
        const cols = out.columns || [];
        return (out.rows || []).map(row => Object.fromEntries(cols.map((c, j) => [c, row[j]])));
    }

    /**
     * For recordings whose artist differs from the song's: the composers (and writers) of their works, and the releases
     * they are on with each release's artist ({ composers: [name], releases: [{ release, group, artist }] } by MBID,
     * cached). Asked only for those few. A store without the relationship tables (vault-raggae older than 0.56.0)
     * gives no composers; a gateway error gives nothing, and the mismatch is reported as before.
     */
    async credits(mbids) {
        this.cache.credits = this.cache.credits || {};
        const missing = [...new Set(mbids)].filter(m => !(m in this.cache.credits));
        for (let i = 0; i < missing.length; i += CHUNK) {
            const part = missing.slice(i, i + CHUNK);
            const marks = part.map(() => '?').join(', ');
            let composers = null;
            let releases = null;
            try {
                composers = await this._sql(`SELECT r.gid AS gid, a.name AS name FROM recordings r
                    JOIN l_recording_work rw ON rw.recording = r.id JOIN l_artist_work x ON x.work = rw.work
                    JOIN links k ON k.id = x.link JOIN link_types lt ON lt.id = k.link_type JOIN artists a ON a.id = x.artist
                    WHERE lt.name IN ('composer', 'writer') AND r.gid IN (${marks})`, part);
            } catch (_) { /* no relationship tables, or the gateway failed: no composers known */ }
            try {
                releases = await this._sql(`SELECT r.gid AS gid, rl.gid AS release, rg.gid AS grp, rac.name AS artist
                    FROM recordings r JOIN tracks t ON t.recording_id = r.id JOIN medium m ON m.id = t.medium_id
                    JOIN releases rl ON rl.id = m.release_id LEFT JOIN artist_credits rac ON rac.id = rl.artist_credit_id
                    LEFT JOIN release_groups rg ON rg.id = rl.release_group_id WHERE r.gid IN (${marks})`, part);
            } catch (_) { /* no releases known */ }
            if (composers === null && releases === null) continue;      // nothing answered: asked again next run
            for (const m of part) this.cache.credits[m] = { composers: [], releases: [] };
            for (const row of composers || []) {
                const c = this.cache.credits[String(row.gid).toLowerCase()];
                if (c && row.name && !c.composers.includes(row.name)) c.composers.push(row.name);
            }
            for (const row of releases || []) {
                const c = this.cache.credits[String(row.gid).toLowerCase()];
                if (c) c.releases.push({ release: String(row.release || '').toLowerCase(), group: String(row.grp || '').toLowerCase(), artist: row.artist || '' });
            }
        }
        return this.cache.credits;
    }

    /**
     * Findings { part: 6, kind, path, recordingMbid, action, reason }:
     *   tag-mismatch           title, artist or duration differ (report)
     *   tag-recording-unknown  the MBID is neither in the local MusicBrainz store nor on musicbrainz.org (report)
     *   tag-youtube-title      the title still holds a video's name (`title`: the song's own; action `retitle`: the
     *                          title tag and album.json are rewritten with --apply, the file name stays)
     * Podcasts (song-kind.js) are left out. Throws when the gateway is down.
     */
    async inspect() {
        const songs = this.songs();
        const recs = { ...await this.recordings(songs.map(s => s.recordingMbid)) };
        const online = await this.lookUpOnline(songs.map(s => s.recordingMbid).filter(m => recs[m] === false));
        for (const [m, rec] of Object.entries(online)) if (rec) recs[m] = rec;      // compared like any other
        const findings = [];
        const checked = [];
        for (const s of songs) {
            const rec = recs[s.recordingMbid];
            const base = { part: 6, path: s.path, recordingMbid: s.recordingMbid, action: 'report' };
            const tags = rec === false ? null : await this.tagsOf(s.path);
            if (rec !== false && !tags) continue;
            let stored = null;
            try { stored = pipelineRecord.get(s.path).kind || null; } catch (_) { }
            if (isPodcast({ kind: stored, artist: tags ? tags.artist : '', albumArtist: (tags && tags.albumArtist) || s.albumArtist })) continue;
            if (rec === false) {
                findings.push({ ...base, kind: 'tag-recording-unknown', reason: s.recordingMbid in online ? 'the matched recording is not on musicbrainz.org (removed since)'
                    : 'the matched recording is not in the local MusicBrainz copy (not checked on musicbrainz.org)' });
                continue;
            }
            const song = { ...tags, albumArtist: tags.albumArtist || s.albumArtist, file: s.file };
            checked.push({ s, song, rec, diff: compareTrack(song, rec) });
            const clean = cleanVideoTitle(tags.title, [tags.artist, rec.artist]);
            if (clean.changed) {
                findings.push({ ...base, kind: 'tag-youtube-title', action: 'retitle', title: clean.title, file: s.file, dir: s.dir,
                    reason: `title "${tags.title}" holds a video's name: "${clean.title}"` });
            }
        }
        // artist differences: the recording's composers and the matched album's artist may account for them
        const artistOff = checked.filter(c => c.diff.some(d => d.startsWith('artist ')));
        if (artistOff.length) {
            const credits = await this.credits(artistOff.map(c => c.s.recordingMbid));
            for (const c of artistOff) {
                const extra = credits[c.s.recordingMbid];
                if (!extra) continue;
                const onAlbum = extra.releases.filter(x => (c.s.releaseMbid && x.release === c.s.releaseMbid)
                    || (c.s.releaseGroupMbid && x.group === c.s.releaseGroupMbid));
                c.diff = compareTrack(c.song, { ...c.rec, composers: extra.composers, albumArtists: onAlbum.map(x => x.artist) });
            }
        }
        for (const c of checked) {
            if (c.diff.length) findings.push({ part: 6, path: c.s.path, recordingMbid: c.s.recordingMbid, action: 'report', kind: 'tag-mismatch', reason: c.diff.join('; ') });
        }
        findings.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
        this.saveCache();
        return findings;
    }
}

module.exports = { TagCheckService, compareTrack, sameTitle, sameArtist, versions, norm, primaryArtist, DURATION_SLACK_S };
