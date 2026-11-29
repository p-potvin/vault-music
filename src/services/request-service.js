/**
 * Download requests from other apps (vault-raggae's catalog first): POST /api/v1/requests.
 *
 *   { "kind": "album",  "artist": "NOFX", "album": "Punk in Drublic", "trackCount": 17 }
 *   { "kind": "track",  "artist": "Mac Miller", "title": "Dang!" }
 *   { "kind": "artist", "artist": "Bones" }
 *   optional: "mbid" (release group / recording / artist MBID, kept for the caller), "source" ("vault-raggae")
 *
 * Requests are grabbed without review, one at a time (each costs a few Jackett queries):
 *   - album:  findReleaseForAlbum (exact title + artist, seeders first when downloads are compressed);
 *   - track:  "<artist> <title>" (a single), else the album MusicBrainz puts the recording on; either way the torrent
 *             is added stopped and only the files whose names carry the title are kept, so a track request taken
 *             from an album does not download the whole album;
 *   - artist: a discography torrent, else one album request per studio album in the MusicBrainz reference
 *             (release groups of type Album, oldest first, at most REQUESTS_MAX_ARTIST_ALBUMS).
 *
 * Torrents are tagged `vmreq-<id>` in the VaultStreaming qBittorrent (8082); a poll marks requests completed and
 * hands their files to the finish hook (compression, tags, library rescan). The queue is kept in data/requests.json.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const config = require('../config');
const { isComplete } = require('./qbit-client');

const KINDS = new Set(['album', 'track', 'artist']);
const ACTIVE = new Set(['queued', 'searching', 'downloading']);
const POLL_MS = 30000;
const METADATA_WAIT_MS = 120000;

function nowIso() {
    return new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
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

    list({ status = null, limit = 200 } = {}) {
        const items = status ? this.requests.filter(r => r.status === status) : this.requests;
        return items.slice(-limit).reverse();
    }

    get(id) {
        return this.requests.find(r => r.id === id) || null;
    }

    /** Queues a request; an identical one still active is returned instead of a duplicate. */
    add(value, { parentId = null } = {}) {
        const same = this.requests.find(r => ACTIVE.has(r.status) && r.kind === value.kind
            && this._key(r.artist) === this._key(value.artist)
            && this._key(r.album) === this._key(value.album) && this._key(r.title) === this._key(value.title));
        if (same) return { request: same, duplicate: true };
        const request = {
            id: crypto.randomUUID().slice(0, 8),
            ...value,
            parentId,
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

    /** Cancels a request not yet downloading (a downloading one is left to qBittorrent / the Downloads tab). */
    cancel(id) {
        const r = this.get(id);
        if (!r) return null;
        if (r.status === 'queued') this._set(r, { status: 'cancelled' });
        return r;
    }

    _key(v) {
        return (v || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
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
        return this._grab(r, match.bestRelease, { note: match.tierLabel });
    }

    async _processTrack(r) {
        // 1. the track as a single / its own release
        const releases = await this.reconstructor.searchJackett(`${r.artist} ${r.title}`, { tag: 'music', timeout: 10000 });
        const single = this.reconstructor._selectBestRelease(releases, { artist: r.artist, targetTitle: r.title, trackCount: 3 });
        if (single.bestRelease) return this._grab(r, single.bestRelease, { onlyTitle: r.title, note: 'single / title match' });

        // 2. the album the recording is on (MusicBrainz reference through vault-raggae)
        let album = r.album;
        if (!album && this.localMbDb) {
            const hit = await this.localMbDb.searchRecording({ title: r.title, artist: r.artist }).catch(() => null);
            album = hit && hit.album ? hit.album : null;
        }
        if (!album) return this._set(r, { status: 'not-found', note: 'No single, and no album known for the track' });
        const match = await this.reconstructor.findReleaseForAlbum(r.artist, album, { tag: 'music', trackCount: 12 });
        if (!match.bestRelease) return this._set(r, { status: 'not-found', note: `Album "${album}": ${match.tierLabel || 'no release'}` });
        return this._grab(r, match.bestRelease, { onlyTitle: r.title, note: `from album "${album}"` });
    }

    async _processArtist(r) {
        // 1. a discography torrent: the artist's name and "discography" / "complete", most seeded
        const releases = await this.reconstructor.searchJackett(`${r.artist} discography`, { tag: 'music', timeout: 10000 });
        const disco = releases
            .filter(x => (x.magnetUrl || x.downloadUrl) && (x.seeders || 0) >= 3)
            .filter(x => /\b(discography|discografia|complete|anthology|collection)\b/i.test(x.title))
            .filter(x => this.reconstructor._isExactReleaseMatch(x.title, r.artist, r.artist))
            .sort((a, b) => (b.seeders || 0) - (a.seeders || 0));
        if (disco.length) return this._grab(r, disco[0], { note: 'discography' });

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
               JOIN release_groups rg ON rg.artist_credit_id = acn.artist_credit
              WHERE a.name = ? COLLATE NOCASE AND rg.type = 'Album'
              GROUP BY rg.id
              ORDER BY rg.first_year IS NULL, rg.first_year
              LIMIT ?`,
            [artist, config.REQUESTS_MAX_ARTIST_ALBUMS * 2],
        );
        // live albums and compilations have no secondary type in the reference: leave the obvious ones out by name
        const skip = /\b(live|greatest hits|best of|anthology|collection|remix(es)?|unplugged|in concert)\b/i;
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

    /** Adds the release to qBittorrent with the request's tag; with `onlyTitle`, keeps only the matching files. */
    async _grab(r, release, { onlyTitle = null, note = null } = {}) {
        const target = release.magnetUrl || release.downloadUrl;
        const tag = `vmreq-${r.id}`;
        const storage = this.reconstructor.getLibraryStorageUsage();
        if (storage.usedBytes + (release.size || 0) > storage.maxGb * 1024 ** 3) {
            return this._set(r, { status: 'failed', note: `Storage cap ${storage.maxGb} GB would be exceeded` });
        }
        await this.qbit.add(target, { tags: ['vault-music', tag], stopped: Boolean(onlyTitle) });
        const summary = { title: release.title, size: release.size, seeders: release.seeders, tracker: release.tracker, quality: release.quality };
        this._set(r, { status: 'downloading', release: summary, note });

        const torrent = await this._findTorrent(tag);
        if (torrent) this._set(r, { hash: torrent.hash });
        if (onlyTitle && torrent) {
            const kept = await this._keepOnly(torrent.hash, onlyTitle);
            this._set(r, { note: `${note || ''}${note ? '; ' : ''}${kept}` });
            await this.qbit.start(torrent.hash);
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

    /** Waits for the torrent's file list (a magnet needs its metadata first), then skips files without the title. */
    async _keepOnly(hash, title) {
        const until = Date.now() + METADATA_WAIT_MS;
        let files = [];
        while (Date.now() < until) {
            files = await this.qbit.files(hash);
            if (files.length) break;
            await new Promise(res => setTimeout(res, 3000));
        }
        if (!files.length) return 'metadata not received: whole torrent kept';
        const words = this._key(title).split(' ').filter(Boolean);
        const audio = /\.(mp3|flac|m4a|aac|ogg|opus|wav|wma|aiff?|ape|wv)$/i;
        const matching = files.filter(f => audio.test(f.name) && words.every(w => ` ${this._key(path.basename(f.name))} `.includes(` ${w} `)));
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

    /** Marks downloading requests whose torrent is complete, and hands each torrent to the finish hook once. */
    async poll() {
        const downloading = this.requests.filter(r => r.status === 'downloading');
        if (!downloading.length) return;
        const torrents = await this.qbit.torrents({ tag: 'vault-music' });
        for (const r of downloading) {
            const t = torrents.find(x => (r.hash && x.hash === r.hash) || (x.tags || '').split(', ').includes(`vmreq-${r.id}`));
            if (!t) continue;
            if (!r.hash) this._set(r, { hash: t.hash });
            if (!isComplete(t)) continue;
            this._set(r, { status: 'completed' });
            if (this.onTorrentFinished) {
                await this.onTorrentFinished(t.hash).catch(err => this._set(r, { note: `finish: ${err.message}` }));
            }
        }
    }

    stop() {
        clearInterval(this.pollTimer);
    }
}

module.exports = { RequestService };
