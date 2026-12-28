/**
 * An album's whole song list, owned or not (michael, Thu 24 Dec 2026: "an album not in the library should open just like
 * any other album"), each song with the library's copy of it when there is one.
 *
 *   1. the MusicBrainz reference behind vault-raggae's gateway (a few ms);
 *   2. musicbrainz.org for a release it does not hold yet, through the server's one client (1 request a second);
 *      its answers are kept in data/album-tracks.json, a miss for a day.
 *
 * Which edition: with songs of the album in the library, the one that holds most of them (a song that is there twice
 * counts once), a longer one than the plain album for a "(Deluxe Edition)"; else the one asked for, or
 * the official one of that name (digital first, then CD, the earliest).
 *
 * A library song is a track's when it is the same recording and about as long, else when title, artist and length
 * agree and neither is another version (live, remix, …): a live take never shows a studio song as owned.
 */

const fs = require('fs');
const path = require('path');
const { nameKey, primaryArtist } = require('./names');
const { sameTitle, sameArtist, norm } = require('./tag-check-service');

const SAME_REC_S = 10;           // a file linked to the recording but further off than this is another version, linked wrong
const SAME_TITLE_S = 5;
const KEEP_MS = 30 * 24 * 3600 * 1000;
const MISS_MS = 24 * 3600 * 1000;
const EDITIONS = 40;             // editions whose songs are read
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const VERSION = /\b(live|unplugged|remix|mix|acoustic|instrumental|karaoke|demo|clean|edit|acapella|a cappella|sped up|slowed|nightcore|reprise|extended)\b/gi;

const LONGER = /\b(deluxe|expanded|bonus|special|anniversary|complete|platinum|collector)/i;   // editions with more songs than the album

const versionOf = (title) => [...new Set((String(title || '').toLowerCase().match(VERSION) || []))].sort().join();
const near = (a, b, s) => a == null || b == null || Math.abs(a - b) <= s;

/** The library song (of `songs`) each track is, a song once: Map track -> song. */
function ownedOf(tracks, songs, albumTitle = '') {
    // a file with no artist tag is taken when its album (often the torrent's name) holds the album's
    const nameless = (s) => /^unknown artist$/i.test(s.artist || '') && nameKey(albumTitle) && nameKey(s.album).includes(nameKey(albumTitle));
    const byRec = new Map();
    const byTitle = new Map();
    const push = (m, k, s) => { if (!k) return; if (!m.has(k)) m.set(k, []); m.get(k).push(s); };
    for (const s of songs) { push(byRec, s.recordingMbid, s); push(byTitle, norm(s.title).slice(0, 6), s); }
    const used = new Set();
    const out = new Map();
    const closest = (t, list) => list.filter(s => !used.has(s))
        .sort((a, b) => Math.abs((a.duration || 0) - (t.length || 0)) - Math.abs((b.duration || 0) - (t.length || 0)))[0];
    const take = (t, s) => { if (s) { used.add(s); out.set(t, s); } };
    for (const t of tracks) take(t, closest(t, (byRec.get(t.recording_mbid) || []).filter(s => near(s.duration, t.length, SAME_REC_S))));
    for (const t of tracks) {
        if (out.has(t)) continue;
        take(t, closest(t, (byTitle.get(norm(t.title).slice(0, 6)) || []).filter(s => s.duration != null && t.length != null
            && near(s.duration, t.length, SAME_TITLE_S) && versionOf(s.title) === versionOf(t.title) && sameTitle(s.title, t.title)
            && (nameless(s) || sameArtist(s.artist, t.artist) || (s.albumArtist && sameArtist(s.albumArtist, t.artist))))));
    }
    return out;
}

const FORMAT = (f) => (/digital/i.test(f || '') ? 2 : /^(hd)?cd/i.test(f || '') ? 1 : 0);

class AlbumTracks {
    /** `read(sql, params)`: the reference's rows, throws when it does not answer; `client`: MusicBrainzClient. */
    constructor({ read, client = null, library = null, file = null, now = Date.now } = {}) {
        this.read = read;
        this.client = client;
        this.library = library;
        this.file = file;
        this.now = now;
        this.kept = new Map();                 // what musicbrainz.org said: key -> { at, editions }
        this.asking = new Map();               // key -> the request on its way
        try { this.kept = new Map(Object.entries(JSON.parse(fs.readFileSync(file, 'utf8')))); } catch (_) { /* none yet */ }
    }

    /** { album, tracks: [{ disc, n, title, artist, length, recording_mbid, id }] }, or null when nobody knows it. */
    async open({ rg = null, release = null, title = '', artist = '', ids = [] } = {}) {
        rg = UUID.test(rg || '') ? rg : null;
        release = UUID.test(release || '') ? release : null;
        const songs = (this.library && this.library.tracks) || [];
        const wanted = new Set(ids);
        const mine = songs.filter(s => wanted.has(s.id));
        const groups = new Set([rg, ...this._groupsOf(mine)].filter(Boolean));
        let editions = [];
        let error = null;
        try { editions = await this._local({ groups: [...groups], release, title, artist }); } catch (err) { error = err; }
        let best = this._best(editions, { release, title, mine });
        let source = 'local';
        if (!best && this.client) {
            source = 'musicbrainz.org';
            best = this._best(await this._remote({ rg: rg || [...groups][0], release, title, artist }), { release, title, mine });
        }
        if (!best) { if (error) throw error; return null; }
        // this album's own files first, then the same recording from another one (the user's own before what was fetched)
        const owned = ownedOf(best.tracks, mine, best.title);
        const used = new Set(owned.values());
        const others = songs.filter(s => !used.has(s));
        for (const list of [others.filter(s => (s.origin || 'user_requested') === 'user_requested'), others]) {
            for (const [t, s] of ownedOf(best.tracks.filter(x => !owned.has(x)), list, best.title)) owned.set(t, s);
        }
        const { tracks, fit, ...album } = best;
        return { source, album, tracks: tracks.map(t => ({ ...t, id: owned.has(t) ? owned.get(t).id : null })) };
    }

    /** The release groups album.json names for these songs. */
    _groupsOf(songs) {
        const out = new Set();
        for (const dir of new Set(songs.filter(s => s.filePath).map(s => path.dirname(s.filePath)))) {
            try {
                const mb = JSON.parse(fs.readFileSync(path.join(dir, 'album.json'), 'utf8')).musicbrainz || {};
                if (UUID.test(mb.releaseGroupMbid || '')) out.add(mb.releaseGroupMbid);
            } catch (_) { /* not matched yet */ }
            if (out.size >= 5) break;
        }
        return out;
    }

    async _local({ groups, release, title, artist }) {
        const cols = `rl.id, rl.gid, rl.name, rl.status, rl.date_year AS y, rl.date_month AS m, rl.date_day AS d, rg.gid AS rg, rg.type, ac.name AS artist
            FROM releases rl LEFT JOIN release_groups rg ON rg.id = rl.release_group_id LEFT JOIN artist_credits ac ON ac.id = rl.artist_credit_id`;
        const rows = [];
        for (const g of groups) rows.push(...await this.read(`SELECT ${cols} WHERE rl.release_group_id = (SELECT id FROM release_groups WHERE gid = ?) LIMIT 200`, [g]));
        if (release) {
            rows.push(...await this.read(`SELECT ${cols} WHERE rl.gid = ?
                OR rl.release_group_id = (SELECT release_group_id FROM releases WHERE gid = ?) LIMIT 200`, [release, release]));
        }
        if (title && artist) {
            const who = nameKey(primaryArtist(artist));
            const named = await this.read(`SELECT ${cols} WHERE rl.name = ? COLLATE NOCASE LIMIT 500`, [title]);
            rows.push(...named.filter(r => who && nameKey(r.artist).includes(who)));
        }
        const by = new Map(rows.map(r => [r.id, { gid: r.gid, title: r.name, artist: r.artist, status: r.status, type: r.type, rg_mbid: r.rg,
            date: r.y ? [r.y, r.m, r.d].filter(Boolean).map(v => String(v).padStart(2, '0')).join('-') : null, format: null, tracks: [] }]));
        // the official ones and those of the name asked for first, when there are more than can be read
        const list = [...by].sort((a, b) => rank(b[1], { title, release }) - rank(a[1], { title, release })).slice(0, EDITIONS);
        if (!list.length) return [];
        const songs = await this.read(`SELECT m.release_id AS rel, m.position AS disc, m.format, m.track_count AS count, t.position AS n, t.name, t.length AS tl,
            r.length AS rlen, r.gid AS rec, ac.name AS artist FROM medium m LEFT JOIN tracks t ON t.medium_id = m.id
            LEFT JOIN recordings r ON r.id = t.recording_id LEFT JOIN artist_credits ac ON ac.id = t.artist_credit_id
            WHERE m.release_id IN (${list.map(() => '?').join(',')}) ORDER BY m.release_id, m.position, t.position`, list.map(([id]) => id));
        for (const s of songs) {
            const e = by.get(s.rel);
            if (!e.format) e.format = s.format;
            if (!s.name) { e.holes = true; continue; }        // a disc whose songs nobody has entered
            const ms = s.tl || s.rlen;
            e.tracks.push({ disc: s.disc, n: s.n, title: s.name, artist: s.artist, length: ms ? ms / 1000 : null, recording_mbid: s.rec });
        }
        return list.map(([, e]) => e);
    }

    /** The edition to show, or null. */
    _best(editions, { release, title, mine }) {
        const whole = editions.filter(e => e.tracks.length && !e.holes);
        for (const e of whole) e.fit = mine.length ? ownedOf(e.tracks, mine).size : 0;
        const songs = new Set(mine.map(s => s.recordingMbid || `${norm(s.title)}|${versionOf(s.title)}`)).size;
        const list = whole.filter(e => !mine.length || e.fit >= Math.max(1, songs / 2));           // else: another album
        const plain = Math.min(...list.filter(e => e.status === 'Official').map(e => e.tracks.length));
        const longer = LONGER.test(title || '');
        const size = (e) => e.tracks.length + (longer && e.tracks.length <= plain ? 1000 : 0);
        return list.sort((a, b) => b.fit - a.fit || rank(b, { title, release }) - rank(a, { title, release })
            || FORMAT(b.format) - FORMAT(a.format) || (mine.length || longer ? size(a) - size(b) : 0)
            || String(a.date || '9').localeCompare(String(b.date || '9')) || b.tracks.length - a.tracks.length)[0] || null;
    }

    /** musicbrainz.org's editions of a release group (or of the best release of that name), kept. */
    async _remote({ rg, release, title, artist }) {
        const key = rg || release || `${nameKey(artist)}|${nameKey(title)}`;
        const hit = this.kept.get(key);
        if (hit && this.now() - hit.at < (hit.editions.length ? KEEP_MS : MISS_MS)) return hit.editions;
        if (!this.asking.has(key)) {
            this.asking.set(key, this._ask({ rg, release, title, artist }).then((editions) => {
                this.kept.set(key, { at: this.now(), editions });
                this._save();
                return editions;
            }).finally(() => this.asking.delete(key)));
        }
        return this.asking.get(key);
    }

    async _ask({ rg, release, title, artist }) {
        const ws = `https://${this.client.host}/ws/2`;
        const inc = 'inc=media+recordings+artist-credits+release-groups&fmt=json';
        if (rg) return ((await this.client._getJson(`${ws}/release?release-group=${rg}&limit=25&${inc}`) || {}).releases || []).map(fromWs);
        if (!release && title && artist) {
            const quote = (s) => `"${String(s).replace(/["\\]/g, ' ').trim()}"`;
            const q = `release:${quote(title)} AND artist:${quote(primaryArtist(artist))}`;
            const found = ((await this.client._getJson(`${ws}/release/?query=${encodeURIComponent(q)}&limit=5&fmt=json`) || {}).releases || [])
                .find(r => nameKey(r.title) === nameKey(title));
            release = found && found.id;
        }
        if (!release) return [];
        const one = await this.client._getJson(`${ws}/release/${release}?${inc}`);
        return one ? [fromWs(one)] : [];
    }

    _save() {
        if (!this.file) return;
        try {
            fs.mkdirSync(path.dirname(this.file), { recursive: true });
            fs.writeFileSync(this.file, JSON.stringify(Object.fromEntries([...this.kept].slice(-2000))));
        } catch (err) { console.warn(`[album-tracks] not saved: ${err.message}`); }
    }
}

const rank = (e, { title, release }) => (title && nameKey(e.title) === nameKey(title) ? 4 : 0) + (e.status === 'Official' ? 2 : 0) + (release && e.gid === release ? 1 : 0);

const credit = (list) => (list || []).map(c => (c.name || (c.artist && c.artist.name) || '') + (c.joinphrase || '')).join('');
function fromWs(r) {
    const tracks = [];
    let holes = false;
    for (const m of r.media || []) {
        if (!(m.tracks || []).length && m['track-count'] !== 0) holes = true;
        for (const t of m.tracks || []) {
            const ms = t.length || (t.recording && t.recording.length);
            tracks.push({ disc: m.position, n: t.position, title: t.title, artist: credit(t['artist-credit'] || (t.recording && t.recording['artist-credit'])),
                length: ms ? ms / 1000 : null, recording_mbid: (t.recording && t.recording.id) || null });
        }
    }
    const group = r['release-group'] || {};
    return { gid: r.id, title: r.title, artist: credit(r['artist-credit']), status: r.status || null, type: group['primary-type'] || null, rg_mbid: group.id || null,
        date: r.date || null, format: ((r.media || [])[0] || {}).format || null, tracks, ...(holes ? { holes } : {}) };
}

module.exports = { AlbumTracks, ownedOf };
