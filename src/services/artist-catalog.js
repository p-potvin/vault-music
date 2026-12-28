/**
 * An artist's page as the catalog has it (michael, Mon 28 Dec 2026: "mainly a representation of the Catalog with the user's
 * library adding details over it"): every album, EP and single of theirs from the MusicBrainz reference behind
 * vault-raggae's gateway, each once, with its editions. The app lays the library over it.
 *
 *   - Who: artists share names ("Future": 14 of them). The one the library's matched songs are by, else the one most
 *     recordings are credited to. Found by the name they are credited under, which may not be their name any more
 *     ("Kanye West" is Ye).
 *   - What: official releases only. The reference has no secondary types: live albums, compilations and remixes are told
 *     by their names (`other`).
 *     `guest`: on someone else's ("X feat. them").
 *   - An edition is one of the names an album was released under ("X", "X (Deluxe)"), as in the library
 *     (desktop/renderer/js/album-name.js).
 *
 * Kept in memory for a day; nothing is asked of musicbrainz.org.
 */

const { nameKey } = require('./names');

const KEEP_MS = 24 * 3600 * 1000;
const MAX_KEPT = 300;
const VOTES = 200;               // matched songs that say which artist of that name it is
const OTHER = /\b(live|unplugged|concert|bootleg|sessions?|greatest hits|best of|the hits|anthology|collection|essentials?|remix(es|ed)?|instrumentals?|karaoke|tribute|interview|box set)\b/i;
const TYPES = { Album: 'album', EP: 'ep', Single: 'single' };
const printed = (n) => [...new Set([n, n.replace(/-/g, '‐').replace(/'/g, '’')])];        // the reference's own hyphen and apostrophe
const marks = (list) => list.map(() => '?').join(',');
const dateOf = (r) => (r.y ? [r.y, r.m, r.d].filter(Boolean).map(v => String(v).padStart(2, '0')).join('-') : null);

class ArtistCatalog {
    /** `read(sql, params)`: the reference's rows, throws when it does not answer; `library`: { tracks }. */
    constructor({ read, library = null, now = Date.now } = {}) {
        this.read = read;
        this.library = library;
        this.now = now;
        this.kept = new Map();               // lower-case name -> { at, answer: a promise }
    }

    /** { artist: { gid, name }, groups: [{ rg_mbid, title, kind, year, date, artist, other, guest, editions }] }; null: not known. */
    async open(name) {
        const key = String(name || '').trim().toLowerCase();
        if (!key) return null;
        const hit = this.kept.get(key);
        if (hit && this.now() - hit.at < KEEP_MS) return hit.answer;
        const answer = this._open(name.trim());
        this.kept.delete(key);
        this.kept.set(key, { at: this.now(), answer });
        if (this.kept.size > MAX_KEPT) this.kept.delete(this.kept.keys().next().value);
        answer.catch(() => { if ((this.kept.get(key) || {}).answer === answer) this.kept.delete(key); });
        return answer;
    }

    async _open(name) {
        const who = await this._who(name);
        return who ? { artist: { gid: who.gid, name: who.name }, groups: await this._groups(who.id) } : null;
    }

    async _who(name) {
        const names = printed(name);
        const rows = await this.read(`SELECT a.id, a.gid, a.name,
              (SELECT COUNT(*) FROM (SELECT 1 FROM recordings r WHERE r.artist_credit_id = ac.id LIMIT 500)) AS uses
            FROM artist_credits ac JOIN artist_credit_names n ON n.artist_credit = ac.id JOIN artists a ON a.id = n.artist
            WHERE ac.name COLLATE NOCASE IN (${marks(names)})
              AND NOT EXISTS (SELECT 1 FROM artist_credit_names o WHERE o.artist_credit = ac.id AND o.position <> n.position)`, names);
        const by = new Map();
        for (const r of rows) { const had = by.get(r.id); if (had) had.uses += r.uses; else by.set(r.id, { ...r }); }
        if (by.size < 2) return [...by.values()][0] || null;
        for (const [id, n] of await this._votes(name)) if (by.has(id)) by.get(id).votes = n;
        return [...by.values()].sort((a, b) => (b.votes || 0) - (a.votes || 0) || b.uses - a.uses)[0];
    }

    /** The library's songs with that artist in the credit: some are not among those the app has loaded. */
    songs(name) {
        const k = nameKey(name);
        const has = (a) => a && (nameKey(a) === k || String(a).split(/[;,&/]|\s(?:feat|ft)\.?\s/i).some(p => nameKey(p) === k));
        return k ? ((this.library && this.library.tracks) || []).filter(t => has(t.artist) || has(t.albumArtist)) : [];
    }

    /** Which artists the library's matched songs of that name are by: artist id -> songs. */
    async _votes(name) {
        const ids = [...new Set(this.songs(name).map(t => t.recordingMbid).filter(Boolean))].slice(0, VOTES);
        if (!ids.length) return new Map();
        const rows = await this.read(`SELECT n.artist AS id, COUNT(*) AS songs FROM recordings r JOIN artist_credit_names n ON n.artist_credit = r.artist_credit_id
            WHERE r.gid IN (${marks(ids)}) GROUP BY n.artist`, ids);
        return new Map(rows.map(r => [r.id, r.songs]));
    }

    async _groups(id) {
        // through the releases: release_groups has no index by artist
        const rows = await this.read(`SELECT g.gid AS rg, g.name AS title, g.type, g.first_year AS gy, g.first_month AS gm, g.first_day AS gd,
              rl.gid, rl.name, rl.date_year AS y, rl.date_month AS m, rl.date_day AS d, ac.name AS artist,
              EXISTS (SELECT 1 FROM artist_credit_names b WHERE b.artist_credit = n.artist_credit AND b.position < n.position AND b.join_phrase LIKE '%f%t%') AS guest,
              (SELECT SUM(k.track_count) FROM medium k WHERE k.release_id = rl.id AND COALESCE(k.format, '') NOT LIKE '%DVD%' AND COALESCE(k.format, '') NOT LIKE '%Blu%') AS songs
            FROM artist_credit_names n JOIN releases rl ON rl.artist_credit_id = n.artist_credit
            JOIN release_groups g ON g.id = rl.release_group_id JOIN artist_credits ac ON ac.id = rl.artist_credit_id
            WHERE n.artist = ? AND rl.status = 'Official' AND g.type IN ('Album', 'EP', 'Single') LIMIT 5000`, [id]);
        const groups = new Map();
        for (const r of rows) {
            if (!groups.has(r.rg)) {
                groups.set(r.rg, { rg_mbid: r.rg, title: r.title, kind: TYPES[r.type], year: r.gy || r.y || null, date: dateOf({ y: r.gy, m: r.gm, d: r.gd }) || dateOf(r),
                    artist: r.artist, other: OTHER.test(r.title), guest: true, editions: new Map() });
            }
            const g = groups.get(r.rg);
            if (!r.guest) g.guest = false;
            const k = r.name.toLowerCase();
            const had = g.editions.get(k);
            const e = { title: r.name, release_mbid: r.gid, date: dateOf(r), songs: r.songs || null };
            if (!had) { g.editions.set(k, { ...e, counts: [r.songs].filter(Boolean) }); continue; }
            if (r.songs) had.counts.push(r.songs);
            if (e.date && (!had.date || e.date < had.date)) Object.assign(had, { release_mbid: e.release_mbid, date: e.date });
        }
        return [...groups.values()].map(g => ({ ...g, editions: [...g.editions.values()].map(({ counts, ...e }) => ({ ...e, songs: usual(counts) }))
            .sort((a, b) => a.title.length - b.title.length || a.title.localeCompare(b.title)) }))
            .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')) || a.title.localeCompare(b.title));
    }
}

/** How many songs an edition has: the count most of its releases have (a bonus track in one country does not count). */
function usual(counts) {
    const n = new Map();
    for (const c of counts) n.set(c, (n.get(c) || 0) + 1);
    return [...n].sort((a, b) => b[1] - a[1] || a[0] - b[0]).map(([c]) => c)[0] || null;
}

module.exports = { ArtistCatalog };
