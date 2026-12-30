/**
 * The people who use this server beside its owner (michael, 24 and 25 Dec 2026: "each person's import builds their own
 * taste and must never mix into michael's").
 *
 * Who is calling: the device's name on the tailnet decides (michael, 30 Dec 2026): `clopeux-*` is the owner's
 * (config.OWNER_DEVICES), any other is someone else's and gets a person of its own the first time, known by the device id it
 * sends (`x-device-id`), else by its address. This PC always is the owner's. While Tailscale gives no name, the addresses in
 * data/people/people.json (`owner`) decide; without that list either, everyone is the owner, except who imported a library
 * as someone else.
 *
 * A person has a folder, data/people/<id>/: their Apple Music import (apple.json), settings (favourites, pins, macros),
 * plays, and their listening (history.jsonl). None of it reaches the owner's history, sidecars or settings. Their import
 * and listening go to vault-raggae under their own profile once it takes them (`PUT /v1/taste/<id>/import`, contract D):
 * before that route has answered, nothing is sent, since an older gateway would file it as the owner's.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const config = require('../config');
const { callerAddress } = require('../middleware/tailnet-only');
const { nameKey, primaryArtist } = require('./names');
const { norm, sameArtist } = require('./tag-check-service');

const PART = 2000;                         // songs a request to vault-raggae
const EVENTS = 1000;
const LIMITS = { songs: 60000, playlists: 5000, chunk: 1000 };
const LENGTH_S = 10;
// an iPhone gives no favourites, only the system's own playlist of them, named in the phone's language
const FAVORITES_LIST = /^(favou?rite songs|chansons favorites|morceaux favoris|chansons préférées|morceaux préférés)$/i;
const VERSION = /\b(live|unplugged|remix|mix|acoustic|instrumental|karaoke|demo|clean|edit|acapella|sped up|slowed|nightcore)\b/gi;
const versionOf = (s) => [...new Set((String(s || '').toLowerCase().match(VERSION) || []))].sort().join();
const hash = (s) => crypto.createHash('sha256').update(String(s)).digest('hex').slice(0, 12);
const read = (file, none) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { return none; } };
const write = (file, value) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(value));
    fs.renameSync(`${file}.tmp`, file);
};
const text = (v, n = 300) => (typeof v === 'string' ? v.trim().slice(0, n) : '');
const count = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Math.min(1e6, Math.floor(Number(v))) : 0);

/** One song of an import as kept; null without a title. */
function cleanSong(s) {
    const title = text(s && s.title);
    if (!title) return null;
    const at = s.lastPlayed ? new Date(s.lastPlayed) : null;
    const rating = Number(s.rating);
    return { id: text(String(s.id ?? ''), 40) || null, title, artist: text(s.artist), album: text(s.album) || null, length: Number(s.length) > 0 ? Math.round(Number(s.length) * 10) / 10 : null,
        plays: count(s.plays), skips: count(s.skips), lastPlayed: at && !isNaN(at) ? at.toISOString() : null,
        favorite: typeof s.favorite === 'boolean' ? s.favorite : null, rating: rating >= 1 && rating <= 5 ? Math.round(rating) : null };
}

/** Finds an import's songs in the library: title, artist and version agree, then album and length decide. */
function matcher(tracks) {
    const by = new Map();
    for (const t of tracks || []) {
        const k = norm(t.title);
        if (!k) continue;
        if (!by.has(k)) by.set(k, []);
        by.get(k).push(t);
    }
    return (s) => {
        let best = null;
        for (const t of by.get(norm(s.title)) || []) {
            if (versionOf(t.title) !== versionOf(s.title) || !s.artist || !(sameArtist(t.artist, s.artist) || nameKey(primaryArtist(t.artist)) === nameKey(primaryArtist(s.artist)))) continue;
            const gap = t.duration && s.length ? Math.abs(t.duration - s.length) : null;
            if (gap !== null && gap > LENGTH_S) continue;
            const score = (s.album && nameKey(t.album) === nameKey(s.album) ? 4 : 0) + (gap === null ? 0 : 2 - gap / LENGTH_S);
            if (!best || score > best.score) best = { t, score };
        }
        return best ? best.t : null;
    };
}

class People {
    constructor({ dir = config.PEOPLE_DIR, libraryService = null, raggaeUrl = config.RAGGAE_URL, fetchImpl = globalThis.fetch, now = () => new Date(), names = null, ownerDevices = config.OWNER_DEVICES } = {}) {
        this.dir = dir;
        this.library = libraryService;
        this.raggaeUrl = raggaeUrl;
        this.fetch = fetchImpl;
        this.now = now;
        this.names = names;                // TailnetNames
        this.ownerDevices = new RegExp(ownerDevices, 'i');
        this.file = path.join(dir, 'people.json');
        this.data = { owner: null, people: {}, ...read(this.file, {}) };
        this.matched = new Map();          // person id -> { of: library scan + import, songs: [track | null] }
        this.busy = null;
    }

    _save() { write(this.file, this.data); }
    _path(p, name) { return path.join(this.dir, p.id, name); }

    /** What the caller is: { role: 'owner' | 'person' | 'unknown', person, device, address }. */
    whois(req) {
        const device = text(req.headers['x-device-id'], 80) || null;
        const address = callerAddress(req);
        const here = address === '127.0.0.1' || address === '::1';
        const name = this.names && !here ? this.names.nameOf(address) : null;
        const owners = Array.isArray(this.data.owner) ? this.data.owner : null;
        const own = here || (name ? this.ownerDevices.test(name) : owners && owners.includes(address));      // null: nobody can say
        const all = Object.values(this.data.people).filter(p => !name || p.separate !== own);
        let person = (device && all.find(p => p.devices.includes(device))) || (!here && all.find(p => p.addresses.includes(address))) || null;
        if (!person && own === false) person = this._add({ separate: true, device, address, name });
        if (person && person.separate && device && !person.devices.includes(device)) { person.devices.push(device); this._save(); }
        return { role: person && person.separate ? 'person' : own === null ? 'unknown' : 'owner', person, device, address };
    }

    /** The person calling when it is not the owner, else null: what of theirs must stay theirs. */
    other(req) { const { person } = this.whois(req); return person && person.separate ? person : null; }

    /** Whose playlist: a person's id, or null for the owner's. One from before 1.62.0 only says which device made it. */
    playlistOf(pl) {
        if (pl.personId !== undefined) return pl.personId;
        const p = Object.values(this.data.people).find(x => x.separate && x.devices.includes(pl.ownerDeviceId));
        return p ? p.id : null;
    }

    /** The playlists that are the caller's (`other`: whose, null for the owner). */
    playlistsFor(other, lists) { return lists.filter(pl => this.playlistOf(pl) === (other ? other.id : null)); }

    _add({ separate, device, address, name = null }) {
        const id = `p-${hash(`${device || ''}|${address}|${separate}`)}`;
        const p = this.data.people[id] || { id, name, separate, devices: device ? [device] : [], addresses: [], createdAt: this.now().toISOString() };
        // an address stands for a person's own phone only; the owner's are never tied to an import's profile
        if (separate && address && address !== '127.0.0.1' && address !== '::1' && !p.addresses.includes(address)) p.addresses.push(address);
        this.data.people[id] = p;
        this._save();
        return p;
    }

    // ── A person's own settings, plays and listening ──
    settings(p) { return read(this._path(p, 'settings.json'), {}); }
    saveSettings(p, next) { write(this._path(p, 'settings.json'), next); }
    /** What they asked for or kept (their own songs, app-library.js): { artist, title } or { artist, album }. */
    asked(p) { return read(this._path(p, 'asked.json'), []); }
    ask(p, { kind, artist, title, album }) {
        if (!['track', 'album'].includes(kind)) return;
        const one = kind === 'track' ? { artist, title } : { artist, album };
        const all = this.asked(p);
        if (!all.some(a => a.artist === one.artist && a.title === one.title && a.album === one.album)) write(this._path(p, 'asked.json'), [...all, one]);
    }
    listening(p, paths) {
        const all = read(this._path(p, 'plays.json'), {});
        return Object.fromEntries(paths.filter(f => all[f]).map(f => [f, all[f]]));
    }
    bump(p, file, kind) {
        const all = read(this._path(p, 'plays.json'), {});
        const cur = all[file] || {};
        const at = this.now().toISOString().replace(/\.\d{3}Z$/, 'Z');
        all[file] = kind === 'skip' ? { ...cur, skips: (cur.skips || 0) + 1, last_skipped: at } : { ...cur, plays: (cur.plays || 0) + 1, last_played: at };
        write(this._path(p, 'plays.json'), all);
        return all[file];
    }
    /** Their listening events: kept here, sent on under their profile when vault-raggae has one. */
    record(p, events) {
        const file = this._path(p, 'history.jsonl');
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.appendFileSync(file, events.map(e => JSON.stringify(e)).join('\n') + '\n');
        if (p.taste === 'live') this.sync();
        return events.length;
    }

    // ── The import: sent in parts, put in place whole ──
    begin(req, { source, songs, playlists, separate }) {
        const { role, person, device, address } = this.whois(req);
        if (!device) throw Object.assign(new Error('x-device-id: which device this library is of'), { status: 400 });
        const n = { songs: count(songs), playlists: count(playlists) };
        if (!n.songs) throw Object.assign(new Error('the library is empty'), { status: 400 });
        if (n.songs > LIMITS.songs || n.playlists > LIMITS.playlists) throw Object.assign(new Error('the library is too large'), { status: 413 });
        const apart = role === 'person' || (role === 'unknown' && separate !== false);
        const p = person && person.separate === apart ? person : this._add({ separate: apart, device, address });
        const upload = read(this._path(p, 'upload.json'), null);
        // the same library again after an interruption goes on where it stopped
        if (upload && upload.source === source && upload.expect.songs === n.songs && upload.expect.playlists === n.playlists && Date.now() - Date.parse(upload.startedAt) < 24 * 3600 * 1000) return this._progress(p, upload);
        fs.rmSync(this._path(p, 'upload'), { recursive: true, force: true });
        const next = { id: crypto.randomUUID(), source: source === 'apple-windows' ? 'apple-windows' : 'apple-ios', device, expect: n, have: { songs: {}, playlists: {} }, startedAt: this.now().toISOString() };
        write(this._path(p, 'upload.json'), next);
        return this._progress(p, next);
    }

    _upload(req, id) {
        const { person, device } = this.whois(req);
        const u = person && read(this._path(person, 'upload.json'), null);
        if (!u || u.id !== id || u.device !== device) throw Object.assign(new Error('no such import under way for this device'), { status: 404 });
        return { p: person, u };
    }
    _missing(u, kind) {
        const got = Object.entries(u.have[kind]).map(([from, n]) => [Number(from), n]).sort((a, b) => a[0] - b[0]);
        let at = 0;
        for (const [from, n] of got) { if (from > at) break; at = Math.max(at, from + n); }
        return at < u.expect[kind] ? at : null;
    }
    _progress(p, u) {
        return { id: u.id, person: p.id, separate: p.separate, chunk: 500, next: { songs: this._missing(u, 'songs'), playlists: this._missing(u, 'playlists') } };
    }

    /** One part (`kind`: songs | playlists), at its place `from`; the same part again replaces it. */
    part(req, id, kind, from, items) {
        const { p, u } = this._upload(req, id);
        if (!['songs', 'playlists'].includes(kind) || !Number.isInteger(from) || from < 0 || !Array.isArray(items) || !items.length || items.length > LIMITS.chunk
            || from + items.length > u.expect[kind]) throw Object.assign(new Error('a part: from, and 1 to 1000 items within the library'), { status: 400 });
        const clean = kind === 'songs' ? items.map(cleanSong)
            : items.map(l => ({ id: text(String((l && l.id) ?? ''), 60), name: text(l && l.name) || 'Playlist', songs: ((l && Array.isArray(l.songs) && l.songs) || []).filter(i => Number.isInteger(i) && i >= 0 && i < u.expect.songs).slice(0, 20000) }));
        write(path.join(this._path(p, 'upload'), `${kind}-${from}.json`), clean);
        u.have[kind][from] = items.length;
        write(this._path(p, 'upload.json'), u);
        return this._progress(p, u);
    }

    /** Every part is here: the import takes the place of the earlier one. */
    finish(req, id) {
        const { p, u } = this._upload(req, id);
        const progress = this._progress(p, u);
        if (progress.next.songs !== null || progress.next.playlists !== null) throw Object.assign(new Error('some parts are missing'), { status: 409, progress });
        const all = (kind) => { const out = []; for (const from of Object.keys(u.have[kind]).map(Number).sort((a, b) => a - b)) read(path.join(this._path(p, 'upload'), `${kind}-${from}.json`), []).forEach((x, i) => { out[from + i] = x; }); return out; };
        const songs = all('songs'), playlists = all('playlists').filter(l => l.songs.length);
        if (u.source === 'apple-ios') for (const l of playlists) if (FAVORITES_LIST.test(l.name.normalize('NFC'))) for (const i of l.songs) if (songs[i]) songs[i].favorite = true;
        write(this._path(p, 'apple.json'), { importId: u.id, source: u.source, at: this.now().toISOString(), songs, playlists });
        fs.rmSync(this._path(p, 'upload'), { recursive: true, force: true });
        fs.rmSync(this._path(p, 'upload.json'), { force: true });
        this.matched.delete(p.id);
        p.importSent = null;
        this._save();
        if (p.separate) { this._favourites(p); this.sync(); }
        return this.summary(p);
    }

    forget(req) {
        const { person } = this.whois(req);
        if (!person || !fs.existsSync(this._path(person, 'apple.json'))) return false;
        fs.rmSync(this._path(person, 'apple.json'), { force: true });
        this.matched.delete(person.id);
        if (person.separate && person.taste === 'live') { person.forget = true; this.sync(); }
        this._save();
        return true;
    }

    // ── What the import gives ──
    apple(p) { return p ? read(this._path(p, 'apple.json'), null) : null; }
    /** The library track of each imported song (null: not here), worked out again after a scan. */
    tracksOf(p, data = this.apple(p)) {
        const of = `${this.library && this.library.lastScanTime}|${this.library && this.library.tracks.length}|${data.importId}`;
        const kept = this.matched.get(p.id);
        if (kept && kept.of === of) return kept.songs;
        const find = matcher(this.library ? this.library.tracks : []);
        const songs = data.songs.map(s => (s ? find(s) : null));
        this.matched.set(p.id, { of, songs });
        return songs;
    }
    summary(p) {
        const data = this.apple(p);
        if (!data) return null;
        const here = this.tracksOf(p, data);
        const songs = data.songs.filter(Boolean);
        return { source: data.source, at: data.at, separate: p.separate, songs: songs.length, inLibrary: here.filter(Boolean).length, playlists: data.playlists.length,
            favorites: songs.filter(s => s.favorite || s.rating >= 4).length, plays: songs.reduce((n, s) => n + s.plays, 0),
            taste: !p.separate ? 'none' : p.importSent === data.importId ? 'sent' : 'waiting' };
    }
    /** The playlists as the Apple Music section shows them; songs not here carry no `id`. */
    playlists(p) {
        const data = this.apple(p);
        if (!data) return [];
        const here = this.tracksOf(p, data);
        return data.playlists.map((l, k) => ({ id: `apple-${p.id}-${l.id || k}`, name: l.name, source: 'import', isSystem: false, trackCount: l.songs.length,
            tracks: l.songs.map(i => data.songs[i] && { title: data.songs[i].title, artist: data.songs[i].artist, album: data.songs[i].album, duration: data.songs[i].length, id: here[i] ? here[i].id : null }).filter(Boolean) }));
    }
    stats(p) {
        const data = this.apple(p);
        return data ? data.songs.map((s, i) => s && (s.plays || s.favorite || s.rating >= 4) && { id: s.id || `${i}`, title: s.title, artist: s.artist, album: s.album, plays: s.plays, skips: s.skips, lastPlayed: s.lastPlayed, favorite: Boolean(s.favorite || s.rating >= 4) }).filter(Boolean) : [];
    }
    /** Favourites (or 4 and 5 stars) that are here join the person's own, once each: removing one here sticks. */
    _favourites(p) {
        const data = this.apple(p);
        const here = this.tracksOf(p, data);
        const mine = this.settings(p);
        const seen = new Set(mine.appleFavoritesImported || []);
        const favs = new Set(mine.favorites || []);
        data.songs.forEach((s, i) => {
            const t = here[i];
            if (!s || !(s.favorite || s.rating >= 4) || !t || !t.filePath || seen.has(s.id || t.id)) return;
            seen.add(s.id || t.id);
            favs.add(t.filePath);
        });
        this.saveSettings(p, { ...mine, favorites: [...favs], appleFavoritesImported: [...seen] });
    }

    // ── To vault-raggae, under the person's profile ──
    async _raggae(method, route, body = null) {
        const r = await this.fetch(`${this.raggaeUrl}${route}`, { method, signal: AbortSignal.timeout(60000),
            headers: { 'X-Raggae-Project': 'vault-music', ...(body ? { 'Content-Type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
        const out = await r.json().catch(() => ({}));
        if (!r.ok) throw Object.assign(new Error(`${route}: HTTP ${r.status}`), { status: r.status });
        return out;
    }
    /** Sends what waits, one person after the other; never throws. */
    sync() {
        if (this.busy) { this.again = true; return this.busy; }
        this.busy = (async () => {
            do {
                this.again = false;
                for (const p of Object.values(this.data.people).filter(x => x.separate)) {
                    try { await this._send(p); } catch (err) { if (err.status !== 404 && err.status !== 405) console.warn(`[people] ${err.message}`); }
                }
            } while (this.again);
        })().finally(() => { this.busy = null; });
        return this.busy;
    }
    async _send(p) {
        if (p.forget && !this.apple(p)) { await this._raggae('DELETE', `/v1/taste/${p.id}/import`).catch(e => { if (e.status !== 404) throw e; }); delete p.forget; this._save(); }
        const data = this.apple(p);
        if (data && p.importSent !== data.importId) {
            const here = this.tracksOf(p, data);
            const songs = data.songs.map((s, i) => s && { vw_id: null, recording_mbid: (here[i] && here[i].recordingMbid) || null, title: s.title, artist: s.artist, album: s.album, length_s: s.length,
                plays: s.plays, skips: s.skips, last_played: s.lastPlayed, favorite: s.favorite, rating: s.rating }).filter(Boolean);
            const parts = Math.max(1, Math.ceil(songs.length / PART));
            let last = null;
            for (let k = 0; k < parts; k++) last = await this._raggae('PUT', `/v1/taste/${p.id}/import`, { import_id: data.importId, part: k, parts, source: data.source, songs: songs.slice(k * PART, (k + 1) * PART) });
            if (!last || last.profile !== p.id || last.complete !== true) throw new Error(`vault-raggae did not take the import of ${p.id}`);
            p.importSent = data.importId;
            p.taste = 'live';                  // the gateway keeps people apart: their listening can follow
            p.pagesDue = true;
            this._save();
        }
        if (p.taste !== 'live') return;
        if (p.pagesDue) {
            // their pages from this import now, not at the next daily build
            try { await this._raggae('POST', `/v1/taste/${p.id}/pages/rebuild`); } catch (err) { if (![404, 409].includes(err.status)) throw err; }
            delete p.pagesDue;
            this._save();
        }
        const file = this._path(p, 'history.jsonl');
        const sent = p.eventsSent || 0;
        let lines = [];
        try { lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean); } catch (_) { return; }
        for (let i = sent; i < lines.length; i += EVENTS) {
            const events = lines.slice(i, i + EVENTS).map(l => { try { return { ...JSON.parse(l), profile: p.id }; } catch (_) { return null; } }).filter(Boolean);
            if (events.length) await this._raggae('POST', '/v1/history/events', { events });
            p.eventsSent = Math.min(lines.length, i + EVENTS);
            this._save();
        }
    }
}

module.exports = { People, matcher, cleanSong };
