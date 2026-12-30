/**
 * What an app is told about songs (michael, Sat 26 Dec 2026): the songs that are its user's own, with their plays, in
 * one answer. It used to download every song on the disk (11 MB) and then ask for the plays of each, 400 at a time.
 *
 *   list(req)        the user's own songs; `here`: the others they played or that a playlist holds
 *   here(req, body)  the songs an answer names (a taste page, a search, a radio, an album) that are on the disk but not
 *                    the user's: like any song of the catalog, except that these play. The app adds them to what it knows.
 *
 * The owner's own: songs asked for (`origin` user_requested), favourites, songs in a playlist, and songs of their Apple
 * Music library. Copies of a song inside one album are told apart (`copyOf`: the one shown, `copyReview`: nobody has said
 * what to do with it yet); album and artist pages leave them out. Origins are read, never written. Someone else's own (people.js): their import, favourites and what they
 * asked for or kept, and their own playlists.
 */
const fs = require('fs');
const path = require('path');
const desktopLibrary = require('../../desktop/src/library');
const { createListening } = require('../../desktop/src/song-store');
const { findDuplicates } = require('./duplicates');
const { shownOf, JOINED } = require('./artist-names');

const META_MS = 5 * 60 * 1000;
const MAX_HERE = 4000;
const NAMES_WAIT_MS = 1500;

// the renderer's normKey (desktop/renderer/js/util.js): both sides must find the same song
const normKey = (v) => String(v || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').normalize('NFC').toLowerCase()
    .replace(/\([^()]*\)|\[[^[\]]*\]/g, ' ').replace(/\$/g, 's')
    .replace(/\s+/g, ' ').replace(/ ?& ?/g, ' and ').replace(/ ['’‘]?n['’‘]? /g, ' and ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const albumNameKey = require('../../desktop/renderer/js/album-name')(normKey);
const push = (map, key, value) => { const l = map.get(key); if (l) l.push(value); else map.set(key, [value]); };

class AppLibrary {
    constructor({ libraryService, people = null, profileService = null, appleMusic = null, artistNames = null, settingsPath = null,
        reviews = null, raggaeTracks = desktopLibrary.raggaeTracks, artDir = desktopLibrary.ART_DIR, listening = createListening(), now = Date.now } = {}) {
        Object.assign(this, { library: libraryService, people, profiles: profileService, appleMusic, artistNames, settingsPath, reviews, raggaeTracks, artDir, listening, now });
        this.meta = { at: 0, scan: null, map: new Map() };
        this.reading = null;
    }

    _tracks() { return this.library.tracks || []; }
    _scan() { return `${this.library.lastScanTime || 0}|${this._tracks().length}`; }

    /** vault-raggae's tags by path. `fresh`: read now (a list being loaded); else what was read, renewed behind. */
    async _tags(fresh) {
        const read = () => {
            if (this.reading) return this.reading;
            const scan = this._scan();
            this.reading = this.raggaeTracks(desktopLibrary.rootsOf(this._tracks())).then((map) => {
                // the gateway did not answer: the tags read before are better than none
                if (map.size || !this.meta.map.size) { this.meta = { at: this.now(), scan, map }; this.index = null; }
                return this.meta.map;
            }).finally(() => { this.reading = null; });
            return this.reading;
        };
        if (fresh || !this.meta.map.size || this.meta.scan !== this._scan()) return read();
        if (this.now() - this.meta.at > META_MS) read().catch(() => {});
        return this.meta.map;
    }

    /** The tracks by id, path, vw_id, artist|title and album. */
    _index(meta) {
        const of = this._tracks();
        if (this.index && this.index.of === of && this.index.meta === meta) return this.index;
        const x = { of, meta, byId: new Map(), byPath: new Map(), byVw: new Map(), bySong: new Map(), byTitle: new Map(), byAlbum: new Map(), byAlbumId: new Map() };
        for (const t of of) {
            const m = (t.filePath && meta.get(desktopLibrary.norm(t.filePath))) || {};
            const title = normKey(m.title || t.title);
            const album = normKey(m.album || t.album);
            x.byId.set(t.id, t);
            if (t.filePath) x.byPath.set(desktopLibrary.norm(t.filePath), t);
            const vw = m.vw_id || t.vw_id;
            if (vw) x.byVw.set(vw, t);
            push(x.byTitle, title, { t, artist: normKey(m.artist || t.artist) });
            push(x.byAlbumId, t.albumId, t);
            for (const a of new Set([m.artist || t.artist, m.album_artist || t.albumArtist].filter(Boolean).map(normKey))) {
                push(x.bySong, `${a}|${title}`, t);
                if (album) push(x.byAlbum, `${a}|${album}`, t);
            }
        }
        this.index = x;
        return x;
    }

    /** Songs that are in one album twice (an edition is an album of its own), the best copy first: [[track, …], …]. */
    _twice(x) {
        if (!x.twice) {
            const seen = x.of.map((t) => { const m = (t.filePath && x.meta.get(desktopLibrary.norm(t.filePath))) || {}; return { ...t, title: m.title || t.title, artist: m.artist || t.artist, album: m.album || t.album, albumArtist: m.album_artist || t.albumArtist }; });
            const album = new Map(seen.map(t => [t.id, `${normKey(t.albumArtist || t.artist)}|${albumNameKey(t.album)}`]));
            x.twice = findDuplicates(seen).flatMap((g) => {
                const by = new Map();
                for (const s of g.songs) push(by, album.get(s.id), x.byId.get(s.id));
                return [...by.values()].filter(l => l.length > 1);
            });
        }
        return x.twice;
    }

    /**
     * The copies to leave out: id -> { of, review }. Shown: one that was not to be removed in Manual Reviews, the user's own
     * first, then one a playlist holds. "Keep both" shows both.
     */
    _copies(x, mine, listed) {
        const said = this.reviews ? this.reviews.pairs() : new Map();
        const out = new Map();
        for (const group of this._twice(x)) {
            const go = new Set(), stay = new Set();
            if (said.size) {
                for (const a of group) for (const b of group) {
                    const s = a !== b && said.get(`${desktopLibrary.norm(a.filePath)}|${desktopLibrary.norm(b.filePath)}`);
                    if (s === 'keep') { stay.add(a); stay.add(b); } else if (s === 'remove-path') go.add(a); else if (s === 'remove-keep') go.add(b);
                }
            }
            const rank = (t) => (go.has(t) ? 4 : 0) + (mine.has(t.id) ? 0 : 2) + (listed.has(t.id) ? 0 : 1);
            const best = group.reduce((a, b) => (rank(b) < rank(a) ? b : a));
            for (const t of group) if (t !== best && !stay.has(t)) out.set(t.id, { of: best.id, review: !go.has(t) });
        }
        return out;
    }

    _settings(other) {
        if (other) return this.people.settings(other);
        try { return JSON.parse(fs.readFileSync(this.settingsPath, 'utf8')) || {}; } catch (_) { return {}; }
    }

    /** The ids of the songs in the owner's Apple Music library (its playlists, plays and favourites), by artist and title. */
    async _apple(x) {
        const svc = this.appleMusic;
        if (!svc) return new Set();
        try {
            if (!svc.getSnapshotStatus().hasSnapshot) return new Set();
            const stats = svc.readSnapshotStats();
            const of = stats.libraryModified || '';
            if (this.apple && this.apple.of === of && this.apple.x === x) return this.apple.ids;
            if (!this.appleSongs || this.appleSongs.of !== of) {
                const lists = await svc.scanSnapshotPlaylists();
                const songs = new Map();
                for (const s of [...(stats.tracks || []), ...(lists.playlists || []).flatMap(p => p.tracks || [])]) {
                    const title = normKey(s.title), artist = normKey(s.artist);
                    if (title) songs.set(`${artist}|${title}`, { title, artist });
                }
                this.appleSongs = { of, songs };
            }
            const ids = new Set();
            for (const [k, s] of this.appleSongs.songs) {
                const same = x.bySong.get(k);
                if (same) { for (const t of same) ids.add(t.id); continue; }
                // as the app matches a playlist: the only song by that title, when the artists share a word
                const only = x.byTitle.get(s.title) || [];
                if (only.length === 1 && only[0].artist.split(' ').some(w => w.length > 2 && s.artist.includes(w))) ids.add(only[0].t.id);
            }
            this.apple = { of, x, ids };
            return ids;
        } catch (err) {
            console.warn(`[library] Apple Music: ${err.message}`);
            return new Set();
        }
    }

    /** Whose songs: the ids that are the caller's own. */
    async _mine(req, x) {
        const { person = null } = this.people ? this.people.whois(req) : {};
        const other = person && person.separate ? person : null;
        const ids = new Set();
        const all = this.profiles ? this.profiles.listPlaylists() : [];
        const lists = this.people ? this.people.playlistsFor(other, all) : all;
        for (const p of this._settings(other).favorites || []) { const t = x.byPath.get(desktopLibrary.norm(p)); if (t) ids.add(t.id); }
        for (const p of lists) for (const id of p.trackIds || []) if (x.byId.has(id)) ids.add(id);
        const imported = person && this.people.apple(person);
        if (imported) for (const t of this.people.tracksOf(person, imported)) if (t) ids.add(t.id);
        if (other) {
            for (const a of this.people.asked(other)) {
                for (const t of (a.title ? x.bySong.get(`${normKey(a.artist)}|${normKey(a.title)}`) : x.byAlbum.get(`${normKey(a.artist)}|${normKey(a.album)}`)) || []) ids.add(t.id);
            }
        } else {
            for (const t of this._tracks()) if ((t.origin || 'user_requested') === 'user_requested') ids.add(t.id);
            for (const id of await this._apple(x)) ids.add(id);
        }
        return { ids, other, lists };
    }

    async _plays(other, tracks) {
        const files = tracks.map(t => t.filePath).filter(Boolean);
        return other ? this.people.listening(other, files) : this.listening(files);
    }

    /** Tracks as the renderer takes them, with `mine`, the plays (`listening`) and the song's options (`playback`). */
    _items(tracks, meta, mine, plays, copies = new Map()) {
        const items = desktopLibrary.mergeLibrary(tracks, meta, { browser: true, artDir: this.artDir, pictures: this._pictures() });
        items.forEach((it, i) => {
            it.mine = mine.has(it.id);
            const copy = copies.get(it.id);
            if (copy) { it.copyOf = copy.of; if (copy.review) it.copyReview = true; }
            const { playback, ...l } = plays[tracks[i].filePath] || {};
            if (Object.keys(l).length) it.listening = l;
            if (playback) it.playback = playback;
        });
        return items;
    }

    /** The names in the pictures' folder, read once a minute (one look-up a song was the slow part). */
    _pictures() {
        if (!this.pictures || this.now() - this.pictures.at > 60 * 1000) {
            let names = [];
            try { names = fs.readdirSync(this.artDir); } catch (_) { /* no pictures here */ }
            this.pictures = { at: this.now(), names: new Set(names.map(n => n.toLowerCase())) };
        }
        return this.pictures.names;
    }

    /** Who each credit is ({ name: [artist, …] }, only those that are several or shown another way); null when that takes long:
     *  the app asks for them later. */
    async _credits(items) {
        if (!this.artistNames) return {};
        const names = [...new Set(items.flatMap(i => [i.artist, i.album_artist]).filter(n => n && JOINED.test(n)))];
        if (!names.length) return {};
        let timer = null;
        const late = new Promise((r) => { timer = setTimeout(() => r(null), NAMES_WAIT_MS); });
        try { return await Promise.race([this.artistNames.lists(names), late]); } catch (_) { return null; } finally { clearTimeout(timer); }
    }

    /** After a scan: the tags and the plays read ahead (10 s on 14,800 songs), so the first app to ask does not wait. */
    async warm() {
        try {
            this._index(await this._tags(true));
            await this._plays(null, this._tracks());
        } catch (err) { console.warn(`[library] not read ahead: ${err.message}`); }
    }

    async list(req) {
        const meta = await this._tags(true);
        const x = this._index(meta);
        const tracks = this.library.listTracks({ limit: 1000000, sort: 'title' }).tracks || [];
        const { ids, other, lists } = await this._mine(req, x);
        const plays = await this._plays(other, tracks);
        const listed = new Set(lists.flatMap(p => p.trackIds || []));
        const copies = this._copies(x, ids, listed);
        const items = this._items(tracks.filter(t => ids.has(t.id)), meta, ids, plays, copies);
        const here = this._items(tracks.filter(t => !ids.has(t.id) && (listed.has(t.id) || plays[t.filePath])), meta, ids, plays, copies);
        const credits = await this._credits([...items, ...here]);
        // `artists`: the same as text, for the apps before desktop 0.43.0
        return { success: true, items, here, credits, artists: credits && shownOf(credits), raggae: meta.size > 0, server: '' };
    }

    /** For Manual Reviews (reviews.js): the songs by path and by folder, which are the caller's own, favourites (paths) and playlists. */
    async forReviews(req) {
        const x = this._index(await this._tags(false));
        const { ids: mine, other, lists } = await this._mine(req, x);
        if (!x.byDir) {
            x.byDir = new Map();
            for (const t of x.of) if (t.filePath) push(x.byDir, desktopLibrary.norm(path.win32.dirname(t.filePath)), t);
        }
        const playlists = new Map();
        for (const p of lists) for (const id of new Set(p.trackIds || [])) push(playlists, id, p.name);
        return { byPath: x.byPath, byDir: x.byDir, mine, playlists, twice: this._twice(x), favorites: new Set((this._settings(other).favorites || []).map(desktopLibrary.norm)) };
    }

    /** `body` with `here` beside it when it names songs on the disk that are not the caller's own. */
    async here(req, body, { releases = false } = {}) {
        const meta = await this._tags(false);
        const x = this._index(meta);
        const found = new Set();
        const add = (t) => { if (t && found.size < MAX_HERE) found.add(t); };
        const walk = [body];
        while (walk.length) {
            const o = walk.pop();
            if (Array.isArray(o)) { for (const v of o) if (v && typeof v === 'object') walk.push(v); continue; }
            let hit = null;
            for (const id of [o.id, o.trackId]) if (typeof id === 'string') hit = hit || x.byId.get(id);
            if (typeof o.vw_id === 'string') hit = hit || x.byVw.get(o.vw_id);
            if (!hit && typeof o.path === 'string') hit = x.byPath.get(desktopLibrary.norm(o.path));
            add(hit);
            const album = releases || o.kind === 'album' || o.kind === 'release';
            for (const v of Array.isArray(o.vw_ids) ? o.vw_ids : []) {
                const t = x.byVw.get(v);
                if (t && album) (x.byAlbumId.get(t.albumId) || []).forEach(add);
                add(t);
            }
            const artist = o.artist || o.subtitle_or_artist;
            if (!hit && typeof o.title === 'string' && typeof artist === 'string') {
                ((album ? x.byAlbum : x.bySong).get(`${normKey(artist)}|${normKey(o.title)}`) || []).forEach(add);
            }
            for (const v of Object.values(o)) if (v && typeof v === 'object') walk.push(v);
        }
        if (!found.size) return body;
        const { ids, other, lists } = await this._mine(req, x);
        const tracks = [...found].filter(t => !ids.has(t.id));
        if (!tracks.length) return body;
        const copies = this._copies(x, ids, new Set(lists.flatMap(p => p.trackIds || [])));
        return { ...body, here: this._items(tracks, meta, ids, await this._plays(other, tracks), copies) };
    }

    /** For the routes whose answers name songs: `here` added to a good answer; never a reason for one to fail. */
    middleware(options) {
        return (req, res, next) => {
            const send = res.json.bind(res);
            res.json = (body) => {
                if (res.statusCode >= 400 || !body || typeof body !== 'object' || Array.isArray(body)) return send(body);
                this.here(req, body, options).catch((err) => { console.warn(`[library] songs here: ${err.message}`); return body; }).then(send);
                return res;
            };
            next();
        };
    }
}

module.exports = { AppLibrary, normKey };
