/**
 * Download requests from other apps (vault-raggae's catalog first): POST /api/v1/requests.
 *
 *   { "kind": "album",  "artist": "NOFX", "album": "Punk in Drublic", "trackCount": 17 }
 *   { "kind": "track",  "artist": "Mac Miller", "title": "Dang!" }
 *   { "kind": "artist", "artist": "Bones" }
 *   optional: "replace" (damaged library songs this download is for: song-replace.js; the route turns their ids into
 *             paths), "mbid" (release group / recording / artist MBID, kept for the caller), "source" ("vault-raggae")
 *
 * Requests are grabbed without review, one at a time (each costs a few Jackett queries):
 *   - album:  findReleaseForAlbum (exact title + artist, seeders first when downloads are compressed);
 *   - track:  "<artist> <title>" (a single), else the album MusicBrainz puts the recording on; either way the torrent
 *             runs until its metadata is in (qBittorrent then stops it), only the files whose names carry the title
 *             are kept and it starts again, so a track request taken from an album does not download the whole
 *             album (a file list slower than METADATA_WAIT_MS is trimmed by the poll);
 *   - artist: a discography torrent, else one album request per studio album in the MusicBrainz reference
 *             (release groups of type Album, oldest first, at most REQUESTS_MAX_ARTIST_ALBUMS).
 *
 * Torrents are tagged `vmreq-<id>` in the VaultStreaming qBittorrent (8082); a poll marks requests completed and
 * hands their files to the finish hook (compression, tags, library rescan). The queue is kept in data/requests.json.
 *
 * A race (operator, Tue 01 Dec 2026): many torrents never even get their metadata, so the two best releases are added
 * together (tags `vmreq-<id>` and `vmreq-<id>-<n>`) and the first to finish is kept; the other is deleted with its
 * files, and the finish hook skips it (claimFinished). One still waiting for its metadata after METADATA_STALL_MS is
 * replaced by the next release on the list (kept in memory only: a Jackett link carries its API key). No storage cap:
 * qBittorrent checks the free disk space itself.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const config = require('../config');
const { isComplete } = require('./qbit-client');
const { nameKey } = require('./names');
const { preferWantedFiles } = require('./versions');

const KINDS = new Set(['album', 'track', 'artist']);
// waiting: every release failed to be added (qBittorrent unreachable); searched again once qBittorrent answers
const ACTIVE = new Set(['queued', 'searching', 'downloading', 'waiting']);
const MAX_ADD_RETRIES = 3;
const RETRYABLE = new Set(['not-found', 'failed', 'cancelled']);
const POLL_MS = 30000;
const METADATA_WAIT_MS = 20000;              // waited while adding; later, the poll trims the files when they come
const REPLACE_TRIES = 4;                     // releases tried for damaged songs
const RACE_SIZE = 2;
const METADATA_STALL_MS = 15 * 60 * 1000;     // no metadata after this: replaced by a spare release
const GIVE_UP_MS = 6 * 60 * 60 * 1000;        // no spare left and still no metadata after this: failed

function nowIso() {
    return new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
}

const tagsOf = (t) => String((t && t.tags) || '').split(',').map(s => s.trim()).filter(Boolean);
const linkOf = (x) => (x && (x.magnetUrl || x.downloadUrl)) || null;

/** The releases to race, best first: the match's pick, then its other candidates (distinct links, seeded). */
function rankedReleases(match) {
    const out = [];
    const seen = new Set();
    for (const x of [match && match.bestRelease, ...((match && match.candidates) || [])]) {
        const link = linkOf(x);
        if (!link || seen.has(link) || (x.seeders || 0) < 1) continue;
        seen.add(link);
        out.push(x);
    }
    return out;
}

class RequestService {
    constructor({ reconstructor, qbit, localMbDb = null, onTorrentFinished = null, storePath = config.REQUESTS_PATH, autoStart = true } = {}) {
        this.reconstructor = reconstructor;
        this.qbit = qbit;
        this.localMbDb = localMbDb;
        this.onTorrentFinished = onTorrentFinished;
        this.storePath = storePath;
        this.requests = this._load();
        this.working = false;
        this.pollTimer = null;
        this.spares = new Map();          // request id -> releases not added yet (memory only)
        // a request caught mid-search by a restart is searched again
        for (const r of this.requests) if (r.status === 'searching') r.status = 'queued';
        if (autoStart) {
            setImmediate(() => this._pump());
            this._schedulePoll();
        }
    }

    _load() {
        try {
            const data = JSON.parse(fs.readFileSync(this.storePath, 'utf8'));
            return Array.isArray(data.requests) ? data.requests : [];
        } catch (_) {
            return [];
        }
    }

    _save() {
        fs.mkdirSync(path.dirname(this.storePath), { recursive: true });
        const tmp = `${this.storePath}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify({ requests: this.requests }, null, 2));
        fs.renameSync(tmp, this.storePath);
    }

    /** `replace` of a body: library songs by id, with what the new copy must be. Returns { error } or { value }. */
    static validateReplace(list, trackOf) {
        if (!Array.isArray(list) || !list.length || list.length > 50) return { error: 'replace: 1 to 50 songs' };
        const value = [];
        for (const t of list) {
            const track = t && trackOf(String(t.id || ''));
            const title = String((t && t.title) || '').trim();
            const length = Number(t && t.length);
            if (!track) return { error: `replace: ${t && t.id} is not a song of this library` };
            if (!title || !(length > 0)) return { error: 'replace: each song needs its title and length in seconds' };
            value.push({ path: track.filePath, title, length, artist: t.artist ? String(t.artist) : null, album: t.album ? String(t.album) : null, mbid: t.mbid ? String(t.mbid) : null, track: Number.isInteger(t.track) && t.track > 0 ? t.track : null });
        }
        return { value };
    }

    /** Checks a request body; returns { error } or { value } with the normalised request. */
    static validate(body) {
        const b = body || {};
        const kind = String(b.kind || '').toLowerCase();
        if (!KINDS.has(kind)) return { error: 'kind must be one of album, track, artist' };
        const artist = String(b.artist || '').trim();
        if (!artist) return { error: 'artist is required' };
        const album = String(b.album || '').trim();
        const title = String(b.title || '').trim();
        if (kind === 'album' && !album) return { error: 'album is required for kind=album' };
        if (kind === 'track' && !title) return { error: 'title is required for kind=track' };
        const trackCount = parseInt(b.trackCount, 10);
        return {
            value: {
                kind,
                artist,
                album: album || null,
                title: title || null,
                trackCount: Number.isFinite(trackCount) && trackCount > 0 ? trackCount : null,
                mbid: b.mbid ? String(b.mbid) : null,
                source: b.source ? String(b.source).slice(0, 64) : null,
            },
        };
    }

    /** `by`: only what this person (people.js) asked for. */
    list({ status = null, by = null, limit = 200, offset = 0 } = {}) {
        const items = status || by ? this.requests.filter(r => (!status || r.status === status) && (!by || this.askedBy(r, by))) : this.requests;
        const end = items.length - Math.max(0, offset);
        return end > 0 ? items.slice(Math.max(0, end - limit), end).reverse() : [];
    }

    /** The damaged songs a finished torrent's request is for ({ request, kind, targets: those not replaced yet }), or null. */
    replaceFor(torrent) {
        const r = torrent && this._requestOf(torrent);
        return r && Array.isArray(r.replace) ? { request: r.id, kind: r.kind, targets: r.replace.filter(t => !t.done) } : null;
    }

    /**
     * What became of them. Songs left: the release is deleted and kept out of the next search, REPLACE_TRIES times at
     * most (true: searched again); after that the request fails and the damaged files stay as they are.
     */
    async replaced(torrent, { done, left }) {
        const r = this._requestOf(torrent);
        if (!r) return false;
        for (const t of r.replace) {
            if (done.some(d => d.path === t.path)) Object.assign(t, { done: true, reason: null });
            else { const l = left.find(x => x.path === t.path); if (l) t.reason = l.reason; }
        }
        const rest = r.replace.filter(t => !t.done);
        const said = `${r.replace.length - rest.length} of ${r.replace.length} damaged song(s) replaced`;
        if (!rest.length) { this._set(r, { note: said }); return false; }
        r.replaceTries = (r.replaceTries || 0) + 1;
        if (r.replaceTries >= REPLACE_TRIES) {
            this._set(r, { status: 'failed', note: `${said}; the others: ${[...new Set(rest.map(t => t.reason))].join('; ')}`.slice(0, 400) });
            return false;
        }
        await this.triage(r.id, { action: 'reject', hash: torrent.hash, reason: `${said}; another release is looked for` });
        return true;
    }

    count({ status = null, by = null } = {}) {
        return this.requests.filter(r => (!status || r.status === status) && (!by || this.askedBy(r, by))).length;
    }

    /**
     * Retry a request that found nothing (or failed), with its kind and request edited (the Requests tab's Retry
     * modal): same id, the earlier attempt kept in `history`, searched again. Returns { request } or { error }.
     */
    retry(id, body) {
        const r = this.get(id);
        if (!r) return { error: 'No such request', status: 404 };
        if (!RETRYABLE.has(r.status)) return { error: `a ${r.status} request cannot be retried`, status: 409 };
        const { error, value } = RequestService.validate({ ...body, source: r.source, mbid: r.kind === body.kind ? r.mbid : null });
        if (error) return { error, status: 400 };
        const before = { at: nowIso(), kind: r.kind, artist: r.artist, album: r.album, title: r.title, status: r.status, note: r.note };
        this.spares.delete(r.id);
        this._set(r, {
            kind: value.kind, artist: value.artist, album: value.album, title: value.title, mbid: value.mbid,
            trackCount: value.trackCount || (value.kind === r.kind ? r.trackCount : null),
            history: [...(r.history || []), before],
            status: 'queued', note: 'retried', torrents: [], hash: null, winner: null, release: null,
        });
        setImmediate(() => this._pump());
        return { request: r };
    }

    get(id) {
        return this.requests.find(r => r.id === id) || null;
    }

    /** A request this person made, or a part of one (an artist's albums). */
    askedBy(r, by) {
        const parent = r.parentId && !r.askedBy ? this.get(r.parentId) : null;
        return (r.askedBy || (parent && parent.askedBy) || []).includes(by);
    }

    /** Queues a request; an identical one still active is returned instead of a duplicate. `by`: the person asking, when it is not
     *  the owner. */
    add(value, { parentId = null, by = null } = {}) {
        const same = this.requests.find(r => ACTIVE.has(r.status) && r.kind === value.kind
            && this._key(r.artist) === this._key(value.artist)
            && this._key(r.album) === this._key(value.album) && this._key(r.title) === this._key(value.title));
        if (same) {
            if (by && !this.askedBy(same, by)) { same.askedBy = [...(same.askedBy || []), by]; this._save(); }
            return { request: same, duplicate: true };
        }
        const request = {
            id: crypto.randomUUID().slice(0, 8),
            ...value,
            parentId,
            ...(by ? { askedBy: [by] } : {}),
            status: 'queued',
            note: null,
            release: null,
            hash: null,
            children: [],
            createdAt: nowIso(),
            updatedAt: nowIso(),
        };
        this.requests.push(request);
        this._save();
        setImmediate(() => this._pump());
        return { request, duplicate: false };
    }

    /** Cancels a request not yet downloading, or waiting for qBittorrent (a downloading one is left to qBittorrent /
     *  the Downloads tab). */
    cancel(id) {
        const r = this.get(id);
        if (!r) return null;
        if (r.status === 'queued' || r.status === 'waiting') this._set(r, { status: 'cancelled' });
        return r;
    }

    /**
     * What the daily triage (scripts/triage.js --apply) does to a request it found stuck (plan
     * PLAN-20261203-PIPELINE-TRIAGE, Part 1): `fail` (downloading for 48 h with nothing moving), `requeue` (its winner
     * is gone and was never imported), `reject` (the winning release holds no audio: deleted with its files, kept out
     * of the next search, the request searched again). Returns the request, or null when there is none.
     */
    async triage(id, { action, reason = '', hash = null } = {}) {
        const r = this.get(id);
        if (!r) return null;
        const note = `triage: ${reason || action}`.slice(0, 300);
        if (action === 'fail') {
            this.spares.delete(r.id);
            this._set(r, { status: 'failed', note });
        } else if (action === 'requeue' || action === 'reject') {
            if (action === 'reject') {
                const entry = (r.torrents || []).find(e => e.hash === hash);
                const title = (entry && entry.title) || (r.release && r.hash === hash && r.release.title) || null;
                if (title) r.excluded = [...new Set([...(r.excluded || []), title])];
                if (hash) await this.qbit.remove([hash], { deleteFiles: true });
            }
            this.spares.delete(r.id);
            this._set(r, { status: 'queued', note, torrents: [], hash: null, winner: null, release: null });
            setImmediate(() => this._pump());
        } else {
            throw new Error('action must be fail, requeue or reject');
        }
        return r;
    }

    _key(v) {
        return nameKey(v);   // phase 6: the shared comparison (case, accents, $ as s, & as and, every script)
    }

    _set(r, fields) {
        Object.assign(r, fields, { updatedAt: nowIso() });
        this._save();
    }

    async _pump() {
        if (this.working) return;
        this.working = true;
        try {
            let next;
            while ((next = this.requests.find(r => r.status === 'queued'))) {
                this._set(next, { status: 'searching' });
                try {
                    await this._process(next);
                } catch (err) {
                    this._set(next, { status: 'failed', note: err.message });
                }
            }
        } finally {
            this.working = false;
        }
    }

    async _process(r) {
        if (r.kind === 'album') return this._processAlbum(r);
        if (r.kind === 'track') return this._processTrack(r);
        return this._processArtist(r);
    }

    async _processAlbum(r) {
        const match = await this.reconstructor.findReleaseForAlbum(r.artist, r.album, { tag: 'music', trackCount: r.trackCount || 12 });
        if (!match.bestRelease) return this._set(r, { status: 'not-found', note: match.tierLabel || 'No release found' });
        return this._grab(r, rankedReleases(match), { note: match.tierLabel });
    }

    async _processTrack(r) {
        // 1. the track as a single / its own release
        const releases = await this.reconstructor.searchJackett(`${r.artist} ${r.title}`, { tag: 'music', timeout: 10000 });
        // one already rejected for this request is no single: the album is looked for then
        const out = new Set((r.excluded || []).map(t => this._key(t)));
        const single = this.reconstructor._selectBestRelease(releases.filter(x => !out.has(this._key(x.title))), { artist: r.artist, targetTitle: r.title, trackCount: 3 });
        if (single.bestRelease) return this._grab(r, rankedReleases(single), { onlyTitle: r.title, note: 'single / title match' });

        // 2. the album the recording is on (MusicBrainz reference through vault-raggae)
        let album = r.album;
        if (!album && this.localMbDb) {
            const hit = await this.localMbDb.searchRecording({ title: r.title, artist: r.artist }).catch(() => null);
            album = hit && hit.album ? hit.album : null;
        }
        if (!album) return this._set(r, { status: 'not-found', note: 'No single, and no album known for the track' });
        const match = await this.reconstructor.findReleaseForAlbum(r.artist, album, { tag: 'music', trackCount: 12 });
        if (!match.bestRelease) return this._set(r, { status: 'not-found', note: `Album "${album}": ${match.tierLabel || 'no release'}` });
        return this._grab(r, rankedReleases(match), { onlyTitle: r.title, note: `from album "${album}"` });
    }

    async _processArtist(r) {
        // 1. a discography torrent: the artist's name and "discography" / "complete", most seeded
        const releases = await this.reconstructor.searchJackett(`${r.artist} discography`, { tag: 'music', timeout: 10000 });
        const disco = releases
            .filter(x => (x.magnetUrl || x.downloadUrl) && (x.seeders || 0) >= 3)
            .filter(x => /\b(discography|discografia|complete|anthology|collection)\b/i.test(x.title))
            .filter(x => this.reconstructor._isExactReleaseMatch(x.title, r.artist, r.artist))
            .sort((a, b) => (b.seeders || 0) - (a.seeders || 0));
        if (disco.length) return this._grab(r, disco, { note: 'discography' });

        // 2. one album request per studio album in the MusicBrainz reference
        const albums = await this._artistAlbums(r.artist);
        if (!albums.length) return this._set(r, { status: 'not-found', note: 'No discography torrent and no albums in the MusicBrainz reference' });
        const children = albums.map(a => this.add({ kind: 'album', artist: r.artist, album: a.name, trackCount: a.tracks || null, mbid: a.gid, source: r.source }, { parentId: r.id }).request.id);
        return this._set(r, { status: 'split', children, note: `${children.length} album request(s)` });
    }

    async _artistAlbums(artist) {
        if (!this.localMbDb) return [];
        const rows = await this.localMbDb.query(
            `SELECT rg.gid, rg.name, rg.first_year
               FROM artists a
               JOIN artist_credit_names acn ON acn.artist = a.id
               JOIN releases rl ON rl.artist_credit_id = acn.artist_credit   -- release_groups has no index by artist
               JOIN release_groups rg ON rg.id = rl.release_group_id
              WHERE a.name = ? COLLATE NOCASE AND rg.type = 'Album' AND rl.status = 'Official'
              GROUP BY rg.id
              ORDER BY rg.first_year IS NULL, rg.first_year
              LIMIT ?`,
            [artist, config.REQUESTS_MAX_ARTIST_ALBUMS * 2],
        );
        // live albums and compilations have no secondary type in the reference: leave the obvious ones out by name
        // (live: the words of versions.js, docs/PLAN-20261206-SONG-VERSIONS.md step 1)
        const skip = /\b(live|greatest hits|best of|anthology|collection|remix(es)?|unplugged|concert|bootleg|sessions?)\b/i;
        const seen = new Set();
        const out = [];
        for (const row of rows) {
            const key = this._key(row.name);
            if (skip.test(row.name) || seen.has(key)) continue;
            seen.add(key);
            out.push({ gid: row.gid, name: row.name, year: row.first_year });
            if (out.length >= config.REQUESTS_MAX_ARTIST_ALBUMS) break;
        }
        return out;
    }

    static _summary(x) {
        return { title: x.title, size: x.size, seeders: x.seeders, tracker: x.tracker, quality: x.quality };
    }

    /**
     * Adds the best RACE_SIZE releases (a single list or one release) to qBittorrent with the request's tags; the
     * others wait as spares. With `onlyTitle`, each keeps only the matching files.
     */
    async _grab(r, releases, { onlyTitle = null, note = null } = {}) {
        // releases the triage rejected for this request (no audio in them) are not taken again
        const excluded = new Set((r.excluded || []).map(t => this._key(t)));
        const pool = [].concat(releases).filter(linkOf).filter(x => !excluded.has(this._key(x.title)));
        if (!pool.length) return this._set(r, { status: 'not-found', note: 'No release with a link' });
        this.spares.set(r.id, pool.slice(RACE_SIZE));
        this._set(r, { status: 'downloading', release: RequestService._summary(pool[0]), note, onlyTitle: onlyTitle || null, torrents: [] });
        await Promise.all(pool.slice(0, RACE_SIZE).map(x => this._addCandidate(r, x)));
        if (RequestService._addsAllFailed(r)) this._wait(r);
    }

    /** Every release of the request failed to be added: nothing is downloading for it. */
    static _addsAllFailed(r) {
        const t = r.torrents || [];
        return t.length > 0 && t.every(e => String(e.dropped || '').startsWith('add failed'));
    }

    /** Waits for qBittorrent, then is searched again (the links are not kept); failed after MAX_ADD_RETRIES. */
    _wait(r) {
        const tries = (r.addRetries || 0) + 1;
        const why = (r.torrents || []).map(e => e.dropped).find(Boolean) || 'add failed';
        this.spares.delete(r.id);
        if (tries > MAX_ADD_RETRIES) return this._set(r, { status: 'failed', note: `qBittorrent refused every release (${why})` });
        return this._set(r, { status: 'waiting', addRetries: tries, note: `waiting for qBittorrent (${why})` });
    }

    /** One release of the race: added with `vmreq-<id>` and its own `vmreq-<id>-<n>`, then found again by that tag. */
    async _addCandidate(r, release) {
        r.torrents = r.torrents || [];
        const n = r.torrents.length + 1;
        const entry = { n, tag: `vmreq-${r.id}-${n}`, ...RequestService._summary(release), hash: null, addedAt: nowIso(), dropped: null };
        r.torrents.push(entry);
        try {
            await this.qbit.add(linkOf(release), { tags: ['vault-music', `vmreq-${r.id}`, entry.tag], untilMetadata: Boolean(r.onlyTitle) });
        } catch (err) {
            entry.dropped = `add failed: ${err.message}`;
            this._set(r, {});
            return;
        }
        this._set(r, {});
        const torrent = await this._findTorrent(entry.tag);
        if (!torrent) return;
        entry.hash = torrent.hash;
        this._set(r, r.hash ? {} : { hash: torrent.hash });
        if (r.onlyTitle) await this._trim(r, entry, torrent.hash, METADATA_WAIT_MS);
    }

    /**
     * A track request's torrent: once its file list is in (qBittorrent stopped it there), only the files named after
     * the title are kept, then it starts. No file list yet: left for the poll (`entry.trim`), still fetching it.
     */
    async _trim(r, entry, hash, waitMs) {
        const files = await this._files(hash, waitMs);
        if (!files.length) {
            entry.trim = true;
            entry.kept = 'waiting for the file list';
            return this._set(r, {});
        }
        entry.trim = false;
        entry.kept = await this._keepOnly(hash, r.onlyTitle, files, `${r.artist || ''} ${r.onlyTitle}`);
        this._set(r, {});
        await this.qbit.start(hash);
    }

    async _files(hash, waitMs) {
        const until = Date.now() + waitMs;
        for (;;) {
            const files = await this.qbit.files(hash).catch(() => []);
            if (files.length || Date.now() >= until) return files;
            await new Promise(res => setTimeout(res, 2000));
        }
    }

    async _findTorrent(tag, waitMs = 15000) {
        const until = Date.now() + waitMs;
        while (Date.now() < until) {
            const [t] = await this.qbit.torrents({ tag });
            if (t) return t;
            await new Promise(res => setTimeout(res, 1000));
        }
        return null;
    }

    /**
     * Skips the files of the torrent's list that do not carry the title, and among those that do, the ones that say
     * live or clean when another does not (docs/PLAN-20261206-SONG-VERSIONS.md, step 1; `wanted`: the request's
     * artist and title, so a requested live take is kept).
     */
    async _keepOnly(hash, title, files, wanted = title) {
        const words = this._key(title).split(' ').filter(Boolean);
        const audio = /\.(mp3|flac|m4a|aac|ogg|opus|wav|wma|aiff?|ape|wv)$/i;
        const named = files.filter(f => audio.test(f.name) && words.every(w => ` ${this._key(path.basename(f.name))} `.includes(` ${w} `)));
        const matching = preferWantedFiles(named, wanted, f => path.basename(f.name));
        if (!matching.length) return 'no file named after the track: whole torrent kept';
        const keep = new Set(matching.map(f => f.index));
        await this.qbit.setFilePriority(hash, files.filter(f => !keep.has(f.index)).map(f => f.index), 0);
        return `${matching.length} of ${files.length} file(s) kept`;
    }

    _schedulePoll() {
        clearInterval(this.pollTimer);
        this.pollTimer = setInterval(() => this.poll().catch(() => {}), POLL_MS);
        if (this.pollTimer.unref) this.pollTimer.unref();
    }

    /**
     * Marks downloading requests whose torrent is complete (the race's winner), hands it to the finish hook once,
     * and replaces releases that never got their metadata.
     */
    async poll() {
        const downloading = this.requests.filter(r => r.status === 'downloading');
        const waiting = this.requests.filter(r => r.status === 'waiting');
        if (!downloading.length && !waiting.length) return;
        const torrents = await this.qbit.torrents({ tag: 'vault-music' });      // throws while qBittorrent is down
        // qBittorrent answers: the requests that could not be added are searched again
        for (const r of waiting) this._set(r, { status: 'queued', torrents: [], hash: null, note: `searched again (try ${r.addRetries || 1})` });
        if (waiting.length) setImmediate(() => this._pump());
        for (const r of downloading) {
            if (RequestService._addsAllFailed(r)) {  // nothing was ever added (e.g. before the waiting status existed)
                const spares = this.spares.get(r.id) || [];
                if (spares.length) await this._addCandidate(r, spares.shift());
                else this._wait(r);
                continue;
            }
            const mine = torrents.filter(x => (r.hash && x.hash === r.hash) || tagsOf(x).includes(`vmreq-${r.id}`));
            for (const e of r.torrents || []) {
                if (e.hash) continue;
                const t = mine.find(x => tagsOf(x).includes(e.tag));
                if (t) e.hash = t.hash;
            }
            if (!r.hash && mine.length) this._set(r, { hash: mine[0].hash });
            // track requests whose file list came after they were added: trim, then start
            for (const e of (r.torrents || []).filter(x => x.trim && !x.dropped && x.hash)) {
                const t = mine.find(x => x.hash === e.hash);
                if (t && t.total_size > 0) await this._trim(r, e, t.hash, 0).catch(err => this._set(r, { note: `trim: ${err.message}` }));
            }
            // track torrents never trimmed (added stopped by an older version, or a restart cut the file-list wait):
            // stopped without metadata they never get it, so start them; the loop above trims them once it is in
            for (const e of (r.torrents || []).filter(x => r.onlyTitle && !x.trim && x.kept == null && !x.dropped && x.hash)) {
                const t = mine.find(x => x.hash === e.hash);
                if (!t) continue;
                e.trim = true;
                this._set(r, {});
                if (t.total_size > 0) await this._trim(r, e, t.hash, 0).catch(err => this._set(r, { note: `trim: ${err.message}` }));
                else if (/^(stopped|paused)DL$/.test(t.state || '')) await this.qbit.start(t.hash).catch(() => {});
            }
            // a release dropped for its metadata that got it after all and finished is whole: it can still win
            const done = mine.find(x => isComplete(x) && !this._isDropped(r, x.hash)) || mine.find(x => isComplete(x));
            if (done) {
                if (r.status === 'downloading') await this._settle(r, done.hash, mine);
                if (this.onTorrentFinished) {
                    await this.onTorrentFinished(done.hash).catch(err => this._set(r, { note: `finish: ${err.message}` }));
                }
                continue;
            }
            await this._replaceStalled(r, mine).catch(err => this._set(r, { note: `replace: ${err.message}` }));
        }
    }

    _isDropped(r, hash) {
        return (r.torrents || []).some(e => e.hash === hash && e.dropped);
    }

    /** The request a torrent was added for (by its `vmreq-<id>` tag or its hash), or null. */
    _requestOf(torrent) {
        const ids = tagsOf(torrent).map(t => /^vmreq-([0-9a-f]{8})$/i.exec(t)).filter(Boolean).map(m => m[1]);
        return this.requests.find(r => ids.includes(r.id))
            || this.requests.find(r => (r.torrents || []).some(e => e.hash === torrent.hash))
            || null;
    }

    /**
     * Who a request's songs are for (pipeline-record origins): the Taste Pages build (`source: taste-pages`, vault-raggae
     * scripts/Build-TastePages.ps1) is `tastes_build_requested`; everything else (the app, the web UI) the operator's.
     */
    static originOf(source) {
        return /^taste-pages\b/i.test(String(source || '')) ? 'tastes_build_requested' : 'user_requested';
    }

    /**
     * A request for songs the library already holds with a weaker origin (an extra, `catalog_requested`; or a Taste
     * Pages song the operator now asks for): they take the request's origin at once and nothing is downloaded
     * (docs/PLAN-20261205-CATALOG-MATCHING.md, phase 4). Returns the tracks promoted ([] when there is none, and the
     * request goes on as usual). Track: same artist and title; album: same artist and album. Artist requests are not
     * matched (a whole discography is never "already here").
     */
    promoteInLibrary(value, libraryService, deps) {
        return this.promote(this.inLibrary(value, libraryService), RequestService.originOf(value.source), deps);
    }

    /** Gives `matches` the origin where theirs is weaker; the ones changed. */
    promote(matches, origin, { setOrigin = require('./pipeline-record').setOrigin, ORIGINS = require('./pipeline-record').ORIGINS } = {}) {
        const weaker = matches.filter(t => ORIGINS.indexOf(t.origin || 'user_requested') > ORIGINS.indexOf(origin));
        const promoted = [];
        for (const t of weaker) {
            const now = setOrigin(t.filePath, origin, { request: null });
            if (now === origin) {
                t.origin = origin;
                promoted.push({ id: t.id, title: t.title, album: t.album, artist: t.artist });
            }
        }
        return promoted;
    }

    /** The library's songs a track or album request names. */
    inLibrary(value, libraryService) {
        if (!libraryService || !Array.isArray(libraryService.tracks) || !['track', 'album'].includes(value.kind)) return [];
        const artist = this._key(value.artist);
        const want = value.kind === 'track' ? this._key(value.title) : this._key(value.album);
        const albumArtist = (t) => {
            const a = libraryService.albums && libraryService.albums.get ? libraryService.albums.get(t.albumId) : null;
            return a ? a.artist : null;
        };
        return libraryService.tracks.filter(t => !t.remote
            && (this._key(t.artist) === artist || this._key(albumArtist(t)) === artist)
            && (value.kind === 'track' ? this._key(t.title) === want : this._key(t.album) === want));
    }

    /** The finish hook's question: { origin, request } for a torrent's asked-for songs (the operator's when no request). */
    originFor(torrent) {
        const r = torrent && this._requestOf(torrent);
        return r ? { origin: RequestService.originOf(r.source), request: r.id } : { origin: 'user_requested', request: null };
    }

    /**
     * The finish hook asks before importing a torrent: false when another torrent of the same request won the
     * race (it is then deleted). The first to ask wins; a torrent no request added is always imported.
     */
    async claimFinished(torrent) {
        const r = torrent && this._requestOf(torrent);
        if (!r) return true;
        if (r.winner) {
            if (r.winner === torrent.hash) return true;
            await this.qbit.remove([torrent.hash], { deleteFiles: true }).catch(() => {});
            return false;
        }
        // dropped (no metadata in time) but its deletion failed and it finished anyway (Thu 03 Dec 2026: "Jump Around"
        // and "LOVE." stayed "downloading" for a day beside a complete release nothing imported): nothing won yet,
        // so this one does
        await this._settle(r, torrent.hash);
        return true;
    }

    /**
     * Which of a finished torrent's audio files the request asked for (operator, Tue 01 Dec 2026): the files named
     * after a track request's title, or those under a folder named after an album request's album when the torrent
     * holds several folders (a discography). Returns { keep, extras } (extras are embedded, then deleted with the
     * torrent), or null to import everything: no request, an artist request, or nothing / everything matching.
     */
    splitFiles(torrent, files) {
        const r = torrent && this._requestOf(torrent);
        if (!r || !Array.isArray(files) || !files.length || !['album', 'track'].includes(r.kind)) return null;
        const has = (text, words) => words.every(w => ` ${this._key(text)} `.includes(` ${w} `));
        let keep;
        if (r.kind === 'track') {
            const words = this._key(r.title).split(' ').filter(Boolean);
            const named = files.filter(f => has(path.basename(f, path.extname(f)), words));
            keep = preferWantedFiles(named, `${r.artist || ''} ${r.title}`, f => path.basename(f, path.extname(f)));
        } else {
            if (new Set(files.map(f => path.dirname(f).toLowerCase())).size <= 1) return null;   // one folder: the album
            const root = torrent.content_path || '';
            const words = this._key(r.album).split(' ').filter(Boolean);
            keep = files.filter(f => has(path.relative(root, path.dirname(f)), words));
        }
        if (!keep.length || keep.length === files.length) return null;
        const kept = new Set(keep);
        return { keep, extras: files.filter(f => !kept.has(f)) };
    }

    /** `hash` won: the request is completed, the other torrents of the race are deleted with their files. */
    async _settle(r, hash, known = null) {
        const entry = (r.torrents || []).find(e => e.hash === hash);
        if (entry && entry.dropped) delete entry.dropped;
        this._set(r, { status: 'completed', winner: hash, hash, ...(entry ? { release: RequestService._summary(entry) } : {}) });
        this.spares.delete(r.id);
        let others = known;
        if (!others) others = await this.qbit.torrents({ tag: `vmreq-${r.id}` }).catch(() => []);
        const losers = others.filter(x => x.hash !== hash).map(x => x.hash);
        for (const e of r.torrents || []) {
            if (e.hash && e.hash !== hash && !e.dropped) e.dropped = 'another release finished first';
        }
        this._set(r, {});
        if (losers.length) await this.qbit.remove(losers, { deleteFiles: true }).catch(() => {});
    }

    /**
     * A release still without its metadata METADATA_STALL_MS after being added (or gone from qBittorrent) is deleted
     * and replaced by the next spare. With no spare left, the race keeps waiting until GIVE_UP_MS, then fails.
     */
    async _replaceStalled(r, mine, now = Date.now()) {
        if (!(r.torrents && r.torrents.length)) return;      // a request from before the race: left as it was
        const live = r.torrents.filter(e => !e.dropped);
        const torrentOf = (e) => mine.find(x => x.hash === e.hash || tagsOf(x).includes(e.tag));
        const noMetadata = (e) => {
            const t = torrentOf(e);
            return !t || /metaDL/i.test(t.state || '') || (/^(stopped|paused)DL$/.test(t.state || '') && !t.total_size);
        };
        const age = (e) => now - Date.parse(e.addedAt);
        const spares = this.spares.get(r.id) || [];
        let changed = false;
        for (const e of live) {
            if (!spares.length || age(e) < METADATA_STALL_MS || !noMetadata(e)) continue;
            const t = torrentOf(e);
            if (t) await this.qbit.remove([t.hash], { deleteFiles: true }).catch(() => {});
            e.dropped = 'no metadata: replaced';
            changed = true;
            await this._addCandidate(r, spares.shift());
        }
        if (changed) this._set(r, { note: `${(r.torrents || []).filter(e => e.dropped).length} release(s) replaced (no metadata)` });
        const stillLive = (r.torrents || []).filter(e => !e.dropped);
        if (!spares.length && (!stillLive.length || stillLive.every(e => noMetadata(e) && age(e) > GIVE_UP_MS))) {
            const hashes = stillLive.map(torrentOf).filter(Boolean).map(t => t.hash);
            if (hashes.length) await this.qbit.remove(hashes, { deleteFiles: true }).catch(() => {});
            stillLive.forEach(e => { e.dropped = 'no metadata: given up'; });
            this._set(r, { status: 'failed', note: 'No release received its metadata' });
        }
    }

    stop() {
        clearInterval(this.pollTimer);
    }
}

module.exports = { RequestService };
