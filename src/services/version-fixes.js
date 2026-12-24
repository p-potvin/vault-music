/**
 * What can be put right about songs whose length says they are not the recording they were matched to
 * (docs/PLAN-20261206-SONG-VERSIONS.md steps 2-4 and to-do 7; the songs come from tag-check-service.js).
 *
 *   folder-release   half or more of a folder is off, and another release fits most of it: linked to that release
 *   single-recording a song alone is off, and the same artist has a recording of that title and length: linked to it
 *   duplicate        the same recording, title and length twice in a folder: the worse file to the recycle bin
 *   folder-no-release, live-version, whole-album-file, clip, other-version, shared-recording, live-own: reported only
 *
 * `plan()` only reads. `apply(finding)` does the first three: links are album.json alone (the audio and its tags are
 * not touched), a duplicate goes to the recycle bin. The local MusicBrainz copy has no disambiguation comments, so a
 * live take filed under the plain title looks like any other recording of that length: links are worth a look first.
 */
const fs = require('fs');
const path = require('path');
const { compareTrack, sameTitle, norm } = require('./tag-check-service');
const { cleanVideoTitle } = require('./youtube-title');
const { isPodcast } = require('./song-kind');
const pipelineRecord = require('./pipeline-record');

const FIT_S = 3;                 // a file fits a track this close to its length (the plan)
const MIN_FOLDER = 3;            // fewer songs say nothing about a whole edition
const MIN_FIT = 0.6;             // "fits most files"
const COPY_S = 10;               // two copies of one song are at most this far apart
// the operator's answers to the review of Sun 06 Dec 2026 (docs/reviews/triage-review-2026-12-06.md; to-do 2): what these
// files are. `recording` null: not on MusicBrainz, so the wrong link goes.
const ANSWERS = [
    { ends: 'Pop Smoke\\Meet The Woo 2\\13 War (feat. Lil Tjay) [Bonus].m4a', artist: 'Pop Smoke', title: 'War' },
    { ends: 'shinigami\\Unknown Album\\the ballad of baphomet [feat. e.m4a', artist: 'shinigami', title: 'the ballad of baphomet', recording: null },
    { ends: 'Unknown Artist\\Disturbed - The Vengeful One (2015)\\Disturbed_-_The_Vengeful_One.m4a', artist: 'Disturbed', title: 'The Vengeful One' },
    { ends: 'Unknown Artist\\Unknown Album\\Young Thug - Pelican Fly.m4a', artist: 'Young Thug', title: 'Pelican Fly' },
];
const MIXED = /^(unknown album|singles?|downloads?)$/i;

const secs = (ms) => (ms ? ms / 1000 : null);
const fits = (duration, ms) => duration != null && ms && Math.abs(duration - ms / 1000) <= FIT_S;
const off = (s) => compareTrack(s.tags, s.rec).some(d => d.startsWith('duration '));

/** The songs of a folder laid on a release's tracks: a track once, same title, closest length first. */
function layOn(songs, tracks) {
    const pairs = [];
    for (const s of songs) {
        for (const t of tracks) {
            if (!fits(s.tags.duration, t.length)) continue;
            const title = cleanVideoTitle(s.tags.title, [s.tags.artist]).title;
            if (norm(title) !== norm(t.name) && !sameTitle(title, t.name)) continue;
            pairs.push({ s, t, exact: norm(title) === norm(t.name), gap: Math.abs(s.tags.duration - secs(t.length)) });
        }
    }
    pairs.sort((a, b) => (b.exact - a.exact) || a.gap - b.gap);
    const usedS = new Set();
    const usedT = new Set();
    const out = [];
    for (const p of pairs) {
        if (usedS.has(p.s) || usedT.has(p.t)) continue;
        usedS.add(p.s);
        usedT.add(p.t);
        out.push(p);
    }
    return out;
}

/**
 * Whether a song's title or folder says it is a live recording. Stricter than versions.js, which only turns releases
 * away: here "Long.Live.A$AP", "Live The Dream" and the band Live must not pass for concerts. Live in brackets, after a
 * dash, or before a place or a year; "live in / on" outside brackets only for a folder.
 */
const LIVE_TEXT = /[([][^)\]]*\b(?:live|unplugged)\b[^)\]]*[)\]]|\s-\s(?:[^-]*\s)?live$|\S.*\blive (?:at|from|(?:19|20)?\d\d)\b|\b(?:mtv )?unplugged\b|\bin concert\b/i;
const isLive = (title, folder) => LIVE_TEXT.test(String(title || '')) || LIVE_TEXT.test(String(folder || '')) || /^live (?:at|from) |\S.*\blive (?:in|on) /i.test(String(folder || ''));

/** A file's own name for its song: no extension, track number or artist ("01. Band - King.m4a" -> "king"). */
function fileTitle(s) {
    const stem = path.basename(s.path).replace(/\.[^.]+$/, '').replace(/^[\d\s.\-_]+/, '');
    const artist = norm(s.tags.artist, false);
    const n = norm(stem.replace(/_/g, ' '));
    return artist && n.startsWith(artist) && n.length > artist.length ? n.slice(artist.length) : n;
}
const VERSION_WORDS = /instrumental|intrumental|acapella|a cappella|clean|explicit|dirty|live|acoustic|demo|remix|mix|edit|radio|extended/g;
const versionOf = (s) => [...new Set(path.basename(s.path).toLowerCase().replace(/_/g, ' ').match(VERSION_WORDS) || [])].sort().join();
/** Two copies of one song: the same title, about the same length, and neither file named after another song. */
function sameSong(a, b) {
    if (norm(a.tags.title, false) !== norm(b.tags.title, false) || a.tags.duration == null || b.tags.duration == null) return false;
    if (Math.abs(a.tags.duration - b.tags.duration) > COPY_S) return false;
    if (versionOf(a) !== versionOf(b)) return false;          // "(clean)" and "(instrumental)" under one tag
    const [x, y] = [fileTitle(a), fileTitle(b)];
    return Boolean(x && y) && (x === y || x.startsWith(y) || y.startsWith(x) || [x, y].every(n => n.includes(norm(a.tags.title))));
}

/** What an off song with no better recording is: by its names, then by its length. */
function classify(s) {
    const rec = secs(s.rec.length);
    const d = s.tags.duration;
    if (isLive(s.tags.title, path.basename(s.dir))) return 'live-version';
    if (d > rec * 3) return 'whole-album-file';
    if (d < 45 && d < rec / 2) return 'clip';
    return 'other-version';
}

class VersionFixes {
    constructor({ tagCheck, recycle = null, ownTitles = null, answers = ANSWERS } = {}) {
        this.tagCheck = tagCheck;
        this.recycle = recycle;
        this.ownTitles = ownTitles;            // Set of "artist|title" keys (norm) of the operator's own library, or null
        this.answers = answers;
        this.byArtist = new Map();
    }

    _sql(sql, params) { return this.tagCheck._sql(sql, params); }

    async _songs() {
        const listed = this.tagCheck.songs();
        const recs = await this.tagCheck.recordings(listed.map(s => s.recordingMbid));
        const out = [];
        for (const s of listed) {
            const rec = recs[s.recordingMbid];
            if (!rec) continue;
            const tags = await this.tagCheck.tagsOf(s.path);
            if (!tags) continue;
            let pipe = {};
            try { pipe = pipelineRecord.get(s.path) || {}; } catch (_) { /* no sidecar */ }
            if (isPodcast({ kind: pipe.kind || null, artist: tags.artist, albumArtist: tags.albumArtist || s.albumArtist })) continue;
            out.push({ ...s, rec, tags: { ...tags, file: s.file }, origin: pipelineRecord.originOf(pipe) });
        }
        return out;
    }

    /** The releases of a release group, and those of the same artist that hold two of the songs: id -> { gid, …, tracks }. */
    async _releases(songs) {
        const ids = new Set();
        const group = songs[0].releaseGroupMbid;
        if (group) {
            for (const r of await this._sql('SELECT rl.id AS id FROM releases rl JOIN release_groups rg ON rg.id = rl.release_group_id WHERE rg.gid = ? LIMIT 60', [group])) ids.add(r.id);
        }
        for (const s of songs.filter(off).slice(0, 2)) {
            const rows = await this._sql(`SELECT DISTINCT m.release_id AS id FROM recordings r JOIN tracks t ON t.recording_id = r.id
                JOIN medium m ON m.id = t.medium_id WHERE r.name = ? COLLATE NOCASE
                AND r.artist_credit_id = (SELECT artist_credit_id FROM recordings WHERE gid = ?) LIMIT 60`, [s.rec.name, s.recordingMbid]);
            for (const r of rows) ids.add(r.id);
        }
        const list = [...ids].slice(0, 150);
        if (!list.length) return [];
        const rows = await this._sql(`SELECT rl.id AS id, rl.gid AS gid, rl.name AS title, rg.gid AS grp, t.name AS name,
                r.gid AS recording, coalesce(t.length, r.length) AS length
            FROM releases rl JOIN medium m ON m.release_id = rl.id JOIN tracks t ON t.medium_id = m.id
            JOIN recordings r ON r.id = t.recording_id LEFT JOIN release_groups rg ON rg.id = rl.release_group_id
            WHERE rl.id IN (${list.map(() => '?').join(', ')})`, list);
        const by = new Map();
        for (const r of rows) {
            if (!by.has(r.id)) by.set(r.id, { gid: String(r.gid).toLowerCase(), group: r.grp ? String(r.grp).toLowerCase() : null, title: r.title, tracks: [] });
            by.get(r.id).tracks.push({ name: r.name, recording: String(r.recording).toLowerCase(), length: r.length });
        }
        return [...by.values()];
    }

    async _recordingsBy(mbid) {
        if (!this.byArtist.has(mbid)) {
            this.byArtist.set(mbid, await this._sql(`SELECT gid, name, length FROM recordings WHERE length IS NOT NULL
                AND artist_credit_id = (SELECT artist_credit_id FROM recordings WHERE gid = ?)`, [mbid]));
        }
        return this.byArtist.get(mbid);
    }

    /** The songs the operator named: linked to the recording by that artist and title whose length fits, or unlinked. */
    async _answers() {
        const out = [];
        for (const s of this.tagCheck.songs()) {
            const a = this.answers.find(x => s.path.toLowerCase().endsWith(x.ends.toLowerCase()));
            if (!a) continue;
            const tags = await this.tagCheck.tagsOf(s.path);
            const base = { kind: 'manual-answer', path: s.path, dir: s.dir, file: s.file, recordingMbid: s.recordingMbid };
            if (a.recording === null) {
                out.push({ ...base, action: 'link', tracks: [{ file: s.file, from: s.recordingMbid, to: null, title: a.title }], reason: `"${a.title}" by ${a.artist} is not on MusicBrainz: the wrong link goes` });
                continue;
            }
            const rows = (await this._sql(`SELECT r.gid AS gid, r.name AS name, r.length AS length FROM recordings r JOIN artist_credits ac ON ac.id = r.artist_credit_id
                WHERE r.name = ? COLLATE NOCASE AND ac.name LIKE ?`, [a.title, `${a.artist}%`])).filter(r => tags && r.length)
                .sort((x, y) => Math.abs(tags.duration - secs(x.length)) - Math.abs(tags.duration - secs(y.length)));
            const best = rows[0];
            if (best && String(best.gid).toLowerCase() === s.recordingMbid) continue;                  // done already
            if (best && Math.abs(tags.duration - secs(best.length)) <= 5) {
                out.push({ ...base, action: 'link', tracks: [{ file: s.file, from: s.recordingMbid, to: String(best.gid).toLowerCase(), title: best.name }], reason: `the operator: "${a.title}" by ${a.artist} (${Math.round(secs(best.length))} s, the file ${tags.duration} s)` });
            } else out.push({ ...base, action: 'report', reason: `the operator: "${a.title}" by ${a.artist}; no recording of the file's length${tags ? ` (${tags.duration} s; nearest ${best ? Math.round(secs(best.length)) : 'none'})` : ''}` });
        }
        return out;
    }

    async plan() {
        const findings = await this._answers();
        const linked = new Set(findings.map(f => f.path));
        const songs = await this._songs();
        const folders = new Map();
        for (const s of songs) { if (!folders.has(s.dir)) folders.set(s.dir, []); folders.get(s.dir).push(s); }

        for (const [dir, list] of folders) {
            const bad = list.filter(off);
            if (list.length < MIN_FOLDER || bad.length * 2 < list.length || MIXED.test(path.basename(dir))) continue;
            const now = list.filter(s => fits(s.tags.duration, s.rec.length)).length;
            let best = null;
            for (const r of await this._releases(list)) {
                const laid = layOn(list, r.tracks);
                // most files fitted, then the release whose track count is nearest the folder's
                const extra = Math.abs(r.tracks.length - list.length);
                if (!best || laid.length > best.laid.length || (laid.length === best.laid.length && extra < best.extra)) best = { r, laid, extra };
            }
            if (best && best.laid.length > now && best.laid.length >= MIN_FOLDER && best.laid.length >= list.length * MIN_FIT) {
                findings.push({ kind: 'folder-release', action: 'link', dir, path: dir, release: best.r.gid, releaseGroup: best.r.group,
                    tracks: best.laid.map(p => ({ file: p.s.file, from: p.s.recordingMbid, to: p.t.recording, title: p.t.name })),
                    reason: `${bad.length} of ${list.length} songs off; "${best.r.title}" fits ${best.laid.length} (now ${now})` });
                best.laid.forEach(p => linked.add(p.s.path));
            } else {
                findings.push({ kind: 'folder-no-release', action: 'report', dir, path: dir,
                    reason: `${bad.length} of ${list.length} songs off; the best release fits ${best ? best.laid.length : 0} (now ${now})` });
            }
        }

        for (const s of songs) {
            if (linked.has(s.path) || !off(s)) continue;
            const want = new Set([norm(cleanVideoTitle(s.tags.title, [s.tags.artist]).title), norm(s.rec.name)].filter(Boolean));
            const near = (await this._recordingsBy(s.recordingMbid))
                .filter(r => fits(s.tags.duration, r.length) && want.has(norm(r.name)) && String(r.gid).toLowerCase() !== s.recordingMbid)
                .sort((a, b) => Math.abs(s.tags.duration - secs(a.length)) - Math.abs(s.tags.duration - secs(b.length)));
            const base = { path: s.path, dir: s.dir, file: s.file, recordingMbid: s.recordingMbid };
            const lengths = `${Math.round(s.tags.duration)} s vs ${Math.round(secs(s.rec.length))} s`;
            // a file that says it is live stays reported: a recording of the same length does not make it the studio one
            const kind = classify(s);
            if (near.length && kind !== 'live-version') {
                findings.push({ ...base, kind: 'single-recording', action: 'link',
                    tracks: [{ file: s.file, from: s.recordingMbid, to: String(near[0].gid).toLowerCase(), title: near[0].name }],
                    reason: `${lengths}; "${near[0].name}" is ${Math.round(secs(near[0].length))} s (${near.length} such recording${near.length === 1 ? '' : 's'})` });
            } else findings.push({ ...base, kind, action: 'report', reason: lengths });
        }

        for (const [dir, list] of folders) {
            const by = new Map();
            for (const s of list) { if (!by.has(s.recordingMbid)) by.set(s.recordingMbid, []); by.get(s.recordingMbid).push(s); }
            for (const group of by.values()) {
                if (group.length < 2) continue;
                const size = (s) => { try { return fs.statSync(s.path).size; } catch (_) { return 0; } };
                const gap = (s) => (s.rec.length && s.tags.duration != null ? Math.abs(s.tags.duration - secs(s.rec.length)) : 1e9);
                const [keep, ...rest] = group.slice().sort((a, b) => Math.round(gap(a) - gap(b)) || size(b) - size(a));
                for (const s of rest) {
                    // one recording on two different songs is a wrong match, not a copy
                    const copy = sameSong(s, keep);
                    findings.push({ kind: copy ? 'duplicate' : 'shared-recording', action: copy ? 'recycle' : 'report', path: s.path, dir, file: s.file,
                        recordingMbid: s.recordingMbid, keep: keep.path, bytes: size(s),
                        reason: copy ? `the same recording as "${keep.file}", which is kept` : `matched to the same recording as "${keep.file}", but not the same song` });
                }
            }
        }

        // to-do 7: live versions among the operator's own songs (their studio version is what they listen to)
        if (this.ownTitles) {
            for (const s of songs) {
                if (s.origin !== 'user_requested' || !isLive(s.tags.title, path.basename(s.dir))) continue;
                const plain = String(s.tags.title).replace(/\s*[([][^)\]]*\blive\b[^)\]]*[)\]]|\s-\s.*\blive\b.*$/gi, '').trim();
                const own = this.ownTitles.has(`${norm(s.tags.artist, false)}|${norm(plain)}`);
                findings.push({ kind: 'live-own', action: 'report', path: s.path, dir: s.dir, file: s.file, recordingMbid: s.recordingMbid, wanted: plain, own,
                    reason: own ? `live; "${plain}" is in the Apple Music library: its studio version is wanted` : `live; "${plain}" is not in the Apple Music library` });
            }
        }
        this.tagCheck.saveCache();
        return { songs: songs.length, folders: folders.size, findings };
    }

    /** Carries out one finding of plan(); null when it is reported only. */
    async apply(f) {
        const file = path.join(f.dir, 'album.json');
        if (f.action !== 'link' && f.action !== 'recycle') return null;
        const data = JSON.parse(fs.readFileSync(file, 'utf8'));
        const save = () => {
            const tmp = `${file}.vm-${process.pid}.tmp`;
            fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
            fs.renameSync(tmp, file);
        };
        const entry = (name) => (data.tracks || []).find(t => String(t.file || '').toLowerCase() === String(name).toLowerCase());
        if (f.action === 'link') {
            let n = 0;
            for (const t of f.tracks) {
                const e = entry(t.file);
                if (!e || String(e.recordingMbid || '').toLowerCase() !== t.from) continue;      // changed since the plan
                if (t.to) e.recordingMbid = t.to; else delete e.recordingMbid;
                if (f.release) { delete e.releaseMbid; delete e.releaseGroupMbid; }
                n++;
            }
            if (!n) throw new Error('album.json has changed since the plan');
            if (f.release) data.musicbrainz = { ...(data.musicbrainz || {}), releaseMbid: f.release, ...(f.releaseGroup ? { releaseGroupMbid: f.releaseGroup } : {}) };
            save();
            return `${n} song(s) linked in album.json`;
        }
        if (!this.recycle) return null;
        if (!fs.existsSync(f.keep)) throw new Error('the copy to keep is gone');
        await this.recycle(f.path);
        data.tracks = (data.tracks || []).filter(t => String(t.file || '').toLowerCase() !== f.file.toLowerCase());
        save();
        return 'sent to the recycle bin';
    }
}

module.exports = { VersionFixes, ANSWERS, layOn, classify, isLive, sameSong, FIT_S };
