/**
 * What a Manual Reviews finding is shown with (michael, Sun 27 Dec 2026: "artist + album + song + duration and a clear
 * demarcation of which is the physical file, which is just a catalog entry").
 *
 *   files      the file, and the other one for a finding about two: { id, path, title, artist, album, duration, … }
 *   match      the MusicBrainz entry it is matched to: { mbid, title, artist, album, year, more, duration, off }
 *   suggested  the entry the version fixes found, in the same shape
 *   songs      a folder's songs, each with its match and suggested track; `album`, `suggestedAlbum`: the two albums
 *   off        title | artist | duration that differ: on the match, or on each file when there are two
 *
 * Read when a page is shown (reports hold paths and ids only): the library's tags, album.json, and the local MusicBrainz
 * copy, whose answers are kept in memory. When that does not answer, the entries come with their id alone (`unread`).
 */
const fs = require('fs');
const path = require('path');
const { norm } = require('../../desktop/src/library');
const { sameTitle, sameArtist, DURATION_SLACK_S } = require('./tag-check-service');

const CHUNK = 200;
const KEEP = 20000;                        // entries kept in memory, all let go at once past that
const low = (v) => String(v || '').toLowerCase();
const readJson = (p) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (_) { return {}; } };

function differs(song, rec) {
    if (!song || !rec || !rec.title) return [];
    const off = [];
    if (song.title && !sameTitle(song.title, rec.title)) off.push('title');
    if (song.artist && rec.artist && !sameArtist(song.artist, rec.artist)) off.push('artist');
    if (song.duration != null && rec.duration != null && Math.abs(song.duration - rec.duration) > DURATION_SLACK_S) off.push('duration');
    return off;
}

class ReviewDetails {
    /** read(sql, params): rows of the local MusicBrainz copy. */
    constructor({ read }) {
        this.read = read;
        this.recordings = new Map();
        this.albums = new Map();
        this.releases = new Map();
    }

    /** What `sql` says of these ids, kept: `into` gets id -> take(rows). False when the copy did not answer. */
    async _fill(into, ids, sql, take) {
        if (into.size > KEEP) into.clear();
        const missing = [...new Set(ids.filter(Boolean).map(low))].filter(id => !into.has(id));
        for (let i = 0; i < missing.length; i += CHUNK) {
            const part = missing.slice(i, i + CHUNK);
            let rows;
            try { rows = await this.read(sql(part.map(() => '?').join(', ')), part); } catch (err) { console.warn(`[reviews] MusicBrainz copy: ${err.message}`); return false; }
            const by = new Map();
            for (const r of rows) { const id = low(r.gid); if (!by.has(id)) by.set(id, []); by.get(id).push(r); }
            for (const id of part) into.set(id, take(by.get(id) || []));
        }
        return true;
    }

    _recordings(ids) {
        return this._fill(this.recordings, ids, (q) => `SELECT r.gid AS gid, r.name AS title, r.length AS length, ac.name AS artist
            FROM recordings r JOIN artist_credits ac ON ac.id = r.artist_credit_id WHERE r.gid IN (${q})`,
        ([r]) => (r ? { title: r.title, artist: r.artist || '', duration: r.length ? r.length / 1000 : null } : null));
    }

    _albums(ids) {
        return this._fill(this.albums, ids, (q) => `SELECT DISTINCT r.gid AS gid, rl.gid AS release, rl.name AS title, rg.gid AS grp, rg.type AS type,
            rg.first_year AS year, rl.status AS status FROM recordings r JOIN tracks t ON t.recording_id = r.id JOIN medium m ON m.id = t.medium_id
            JOIN releases rl ON rl.id = m.release_id LEFT JOIN release_groups rg ON rg.id = rl.release_group_id WHERE r.gid IN (${q})`, (rows) => rows);
    }

    _releases(ids) {
        return this._fill(this.releases, ids, (q) => `SELECT rl.gid AS gid, rl.name AS title, ac.name AS artist, rg.first_year AS year,
            (SELECT count(*) FROM medium m JOIN tracks t ON t.medium_id = m.id WHERE m.release_id = rl.id) AS tracks
            FROM releases rl LEFT JOIN artist_credits ac ON ac.id = rl.artist_credit_id LEFT JOIN release_groups rg ON rg.id = rl.release_group_id WHERE rl.gid IN (${q})`,
        ([r]) => (r ? { title: r.title, artist: r.artist || '', year: r.year || null, tracks: r.tracks || null } : null));
    }

    /** The album an entry is shown under: the one the folder is linked to when the entry is on it, else the first album. */
    _album(mbid, { release = null, group = null } = {}) {
        const rows = this.albums.get(low(mbid)) || [];
        if (!rows.length) return {};
        const rank = (r) => (release && low(r.release) === release ? 0 : group && low(r.grp) === group ? 1
            : (r.status === 'Official' ? 2 : 6) + (r.type === 'Album' ? 0 : r.type === 'EP' ? 1 : r.type === 'Single' ? 2 : 3));
        const [best] = rows.slice().sort((a, b) => rank(a) - rank(b) || (a.year || 9999) - (b.year || 9999));
        return { album: best.title, year: best.year || null, more: new Set(rows.map(r => r.grp || r.release)).size - 1 };
    }

    _entry(mbid, link) {
        if (!mbid) return null;
        const id = low(mbid);
        if (!this.recordings.has(id)) return { mbid: id, unread: true };
        const rec = this.recordings.get(id);
        return rec ? { mbid: id, ...rec, ...(link ? this._album(id, link) : {}) } : { mbid: id, gone: true };
    }

    _file(t, library, role) {
        return { role, id: t.id, path: t.filePath, title: t.title, artist: t.artist, album: t.album === 'Unknown Album' ? '' : t.album, year: t.year || null,
            duration: t.duration || null, size: t.fileSize || null, mine: library.mine.has(t.id),
            favorite: library.favorites.has(norm(t.filePath)), playlists: library.playlists.get(t.id) || [] };
    }

    /** The details of these findings, in their order. */
    async of(findings, library) {
        if (!library) return findings.map(() => ({}));
        const linked = new Map();                                // a folder's album.json, once a page
        const linkOf = (dir) => {
            if (!linked.has(dir)) {
                const d = readJson(path.join(dir, 'album.json'));
                const mb = d.musicbrainz || {};
                linked.set(dir, { title: d.album || '', artist: d.artist || '', year: d.year || null, release: low(mb.releaseMbid) || null, group: low(mb.releaseGroupMbid) || null,
                    tracks: new Map((d.tracks || []).filter(t => t.file).map(t => [low(t.file), low(t.recordingMbid) || null])) });
            }
            return linked.get(dir);
        };
        const folder = (f) => f.kind.startsWith('folder-');
        const single = [], every = [], releases = [];
        for (const f of findings) {
            if (folder(f)) {
                const l = linkOf(f.path);
                every.push(...l.tracks.values(), ...(f.tracks || []).map(t => t.to));
                releases.push(l.release, f.release);
            } else single.push(f.recordingMbid, ...(f.tracks || []).map(t => t.to));
        }
        await Promise.all([this._recordings([...single, ...every]), this._albums(single), this._releases(releases)]);

        return findings.map((f) => {
            if (folder(f)) {
                const l = linkOf(f.path);
                const to = new Map((f.tracks || []).map(t => [low(t.file), t.to]));
                const uses = new Map();
                for (const m of l.tracks.values()) if (m) uses.set(m, (uses.get(m) || 0) + 1);
                const songs = (library.byDir.get(norm(f.path)) || []).slice().sort((a, b) => a.fileName.localeCompare(b.fileName, undefined, { numeric: true })).map((t) => {
                    const file = this._file(t, library, 'path');
                    const mbid = l.tracks.get(low(t.fileName));
                    const match = this._entry(mbid);
                    const suggested = this._entry(to.get(low(t.fileName)));
                    if (match) { match.off = differs(file, match); match.shared = (uses.get(mbid) || 0) > 1; }
                    if (suggested) suggested.off = differs(file, suggested);
                    return { ...file, match, suggested };
                });
                const album = this.releases.get(l.release) || { title: l.title, artist: l.artist, year: l.year, tracks: null };
                return { folder: { title: path.basename(f.path), artist: l.artist || path.basename(path.dirname(f.path)), songs: songs.length },
                    album: { ...album, mbid: l.release, fits: songs.filter(s => s.match && s.match.title && !s.match.off.includes('duration')).length },
                    suggestedAlbum: f.release ? { ...(this.releases.get(low(f.release)) || {}), mbid: low(f.release), fits: (f.tracks || []).length } : null, songs };
            }
            const link = linkOf(path.dirname(f.path));
            const files = [this._file(library.byPath.get(norm(f.path)), library, 'path')];
            if (f.keep) files.push(this._file(library.byPath.get(norm(f.keep)), library, 'keep'));
            const match = this._entry(f.recordingMbid, link);
            const next = (f.tracks || [])[0];
            const suggested = next ? this._entry(next.to, link) : null;
            if (files.length > 1) for (const x of files) x.off = differs(x, match);
            else if (match) match.off = differs(files[0], match);
            if (suggested) suggested.off = differs(files[0], suggested);
            return { files, match, suggested, ...(next && !next.to ? { unlink: true } : {}), ...(f.kind === 'live-own' ? { own: Boolean(f.own), wanted: f.wanted || null } : {}) };
        });
    }
}

module.exports = { ReviewDetails, differs };
