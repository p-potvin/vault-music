/**
 * Catalog Matching jobs (docs/PLAN-20261205-CATALOG-MATCHING.md, phase 1): the buttons of the desktop app's Catalog
 * Matching tab. One job at a time, over every library song (G:\Music without its dot folders and the Apple Music
 * backup, as the library scan reads it). Each song's sidecar keeps what each step did (`pipeline`,
 * pipeline-record.js), so a second press skips what is done.
 *
 *   tag-new     songs with no `pipeline.matched` (or a failed one; "not found" again after MATCH_RETRY_DAYS, or when
 *               the file changed): catalog entry, cover art, lyrics
 *   retag       every song, matched again (album.json links ignored)
 *   tag         the songs given (`paths`), matched again (the song menu's "Match with MusicBrainz")
 *   lyrics      no `pipeline.lyrics`, or missing / plain / untagged / failed and older than LYRICS_RETRY_DAYS
 *   covers      album folders with a song whose `pipeline.cover` is not ok
 *   compress    no `pipeline.compressed` (AAC 128k, the compression service's rules)
 *   embed       no `pipeline.embedded` (CLaMP 3 through vault-raggae), or one still queued / failed
 *
 * A job emits `row` (one per song: what each step did, and its `issues`: not found, no cover, no lyrics), `totals`,
 * `active` (the folders in hand and what each waits on) and `end`; the route relays them as server-sent events
 * (routes/catalog.js) and keeps the rows of the last job for a page opened later.
 *
 * Folders are worked on FOLDERS_AT_ONCE at a time (operator, Sun 06 Dec 2026: the log stalled for up to a minute):
 * a song the local MusicBrainz copy cannot settle asks musicbrainz.org, one request a second (3.5-5 s a song), and
 * a folder's rows come once its cover and lyrics are known, so one folder of such songs held every other one back.
 */

const EventEmitter = require('events');
const fs = require('fs');
const path = require('path');
const config = require('../config');
const record = require('./pipeline-record');
const { rescanOf } = require('./library-service');
const { titleSaysInstrumental } = require('./vocals');
const { isPodcast } = require('./song-kind');

const NOT_FOUND = 'not found';
const MATCH_RETRY_DAYS = 30;
const LYRICS_RETRY_DAYS = 30;                 // vault-raggae's LRCLIB_RETRY_DAYS
const FOLDERS_AT_ONCE = 3;
const RETRY_MS = [2000, 8000, 30000];          // a gateway request that got no answer is sent again after these waits
const FOLDER_PICTURE = /^(cover|folder|front)\.(jpe?g|png)$/i;

const JOBS = {
    'tag-new': { label: 'Tag New Songs', steps: ['entry', 'cover', 'lyrics'] },
    retag: { label: 'Re-Tag Whole Library', steps: ['entry', 'cover', 'lyrics'], force: true },
    tag: { label: 'Match songs', steps: ['entry', 'cover', 'lyrics'], force: true },
    lyrics: { label: 'Match Lyrics', steps: ['lyrics'] },
    covers: { label: 'Download Cover Art', steps: ['cover'] },
    compress: { label: 'Compress Songs', steps: ['compress'] },
    embed: { label: 'Embed Songs', steps: ['embed'] },
};

const daysAgo = (iso) => (Date.now() - Date.parse(iso || 0)) / 86400e3;

const changedSince = (file, iso) => { try { return !!file && fs.statSync(file).mtimeMs > Date.parse(iso) + 1000; } catch (_) { return false; } };

/** Whether a song still needs this job, from its pipeline block. */
function needs(type, p, file = null) {
    switch (type) {
        // MusicBrainz said there is no such song: not asked again for a while, unless the file changed (its tags)
        case 'tag-new': return !p.matched || (!!p.matched.error && !(p.matched.error === NOT_FOUND && daysAgo(p.matched.at) <= MATCH_RETRY_DAYS && !changedSince(file, p.matched.at)));
        case 'retag': case 'tag': return true;
        case 'lyrics': {
            const l = p.lyrics;
            if (record.isInstrumental(p)) return false;     // phase 5: an instrumental is never asked about again
            if (!l) return true;
            if (l.status === 'synced') return false;
            return daysAgo(l.at) > LYRICS_RETRY_DAYS;
        }
        case 'covers': return !p.cover || !p.cover.ok;
        case 'compress': return !p.compressed || !!p.compressed.error;
        case 'embed': return !p.embedded || !!p.embedded.queued || !!p.embedded.error;
        default: return false;
    }
}

function groupByFolder(files) {
    const out = new Map();
    for (const f of files) {
        const d = path.dirname(f);
        if (!out.has(d)) out.set(d, []);
        out.get(d).push(f);
    }
    return out;
}

class CatalogJobs extends EventEmitter {
    constructor({ libraryService, metadataService, compression, covers = null, raggaeUrl = config.RAGGAE_URL,
        fetchImpl = globalThis.fetch, pipeline = record, retryMs = RETRY_MS } = {}) {
        super();
        this.retryMs = retryMs;
        this.library = libraryService;
        this.metadata = metadataService;
        this.compression = compression;
        this.covers = covers;                  // CoverService: whether a song carries a picture
        this.raggaeUrl = raggaeUrl.replace(/\/$/, '');
        this.fetch = fetchImpl;
        this.pipeline = pipeline;
        this.job = null;                       // the running job, or the last one
        this.setMaxListeners(50);
    }

    static get types() { return JOBS; }

    get running() { return !!(this.job && !this.job.finishedAt); }

    /** The current (or last) job without its rows, or null. */
    summary() {
        if (!this.job) return null;
        const { rows, active, mbStart, ...rest } = this.job;
        return { ...rest, rows: rows.length, active: Object.values(active) };
    }

    /** Marks what a folder is waiting on (null: done with it). */
    _active(job, dir, text) {
        if (text) job.active[dir] = `${path.basename(dir)}: ${text}`;
        else delete job.active[dir];
        this.emit('active', Object.values(job.active));
    }

    /** Library songs on this PC (a remote library's songs are read-only). */
    songs() {
        return (this.library.tracks || []).filter(t => t.filePath && !t.remote).map(t => t.filePath);
    }

    /**
     * Starts a job; returns its summary. Throws when one is running or the type is unknown. `paths` / `trackIds`
     * (library ids): the songs of a `tag` job.
     */
    start(type, { paths = [], trackIds = [] } = {}) {
        if (trackIds.length && this.library.getTrack) {
            paths = paths.concat(trackIds.map(id => this.library.getTrack(id)).filter(t => t && !t.remote && t.filePath).map(t => t.filePath));
        }
        if (!JOBS[type]) throw Object.assign(new Error(`unknown job: ${type}`), { status: 400 });
        if (this.running) throw Object.assign(new Error(`${this.job.label} is running`), { status: 409 });
        const all = type === 'tag' ? paths.filter(p => typeof p === 'string' && fs.existsSync(p)) : this.songs();
        if (type === 'tag' && !all.length) throw Object.assign(new Error('no song to match'), { status: 400 });
        const podcast = this._podcastCheck(type);
        const todo = all.filter(f => needs(type, this.pipeline.get(f), f) && !podcast(f));
        this.job = {
            id: Date.now().toString(36), type, label: JOBS[type].label, steps: JOBS[type].steps,
            startedAt: new Date().toISOString(), finishedAt: null, cancelled: false,
            totals: {
                songs: all.length, todo: todo.length, done: 0, skipped: all.length - todo.length, failed: 0,
                notFound: 0, noCover: 0, noLyrics: 0,                          // done, but something is missing
                apiCalls: 0, musicbrainz: 0, lrclib: 0, covers: 0,             // musicbrainz.org requests, LRCLIB lookups, cover downloads
            },
            rows: [],
            active: {},
            mbStart: this.metadata && this.metadata.client ? this.metadata.client.requests || 0 : 0,
        };
        const job = this.job;
        this.emit('totals', job.totals);
        this._run(job, todo).catch((err) => { job.error = err.message; })
            .finally(() => {
                job.finishedAt = new Date().toISOString();
                this.emit('totals', job.totals);
                this.emit('end', this.summary());
            });
        return this.summary();
    }

    /**
     * For a job that matches, fetches covers or looks up lyrics: whether a song is a podcast (song-kind.js), which it
     * leaves out (counted as skipped). Other jobs (compress, embed) take every song.
     */
    _podcastCheck(type) {
        if (!JOBS[type].steps.some(s => ['entry', 'cover', 'lyrics'].includes(s))) return () => false;
        const byPath = new Map((this.library.tracks || []).filter(t => t.filePath).map(t => [t.filePath, t]));
        return (f) => {
            const t = byPath.get(f);
            if (t && t.kind) return t.kind === 'podcast';
            return isPodcast({ kind: this.pipeline.get(f).kind, artist: t && t.artist, albumArtist: t && t.albumArtist });
        };
    }

    cancel() {
        if (!this.running) return false;
        this.job.cancelled = true;
        return true;
    }

    _row(job, file, steps, error = null) {
        const issues = [];
        if (steps.entry && steps.entry.error === 'not found') issues.push('not found');
        if (steps.cover && !steps.cover.ok) issues.push('no cover');
        if (steps.lyrics && ['missing', 'untagged', 'unknown', 'error'].includes(steps.lyrics.status)) issues.push('no lyrics');
        const real = error && error !== 'not found' ? error : null;
        const row = { n: job.rows.length + 1, path: file, name: path.basename(file), steps, error: real, issues };
        job.rows.push(row);
        const t = job.totals;
        if (real) t.failed += 1;
        else t.done += 1;
        if (issues.includes('not found')) t.notFound += 1;
        if (issues.includes('no cover')) t.noCover += 1;
        if (issues.includes('no lyrics')) t.noLyrics += 1;
        if (this.metadata && this.metadata.client) t.musicbrainz = (this.metadata.client.requests || 0) - job.mbStart;
        t.apiCalls = t.musicbrainz + t.lrclib + t.covers;
        this.emit('row', row);
        this.emit('totals', t);
    }

    async _run(job, todo) {
        if (job.type === 'compress') return this._compress(job, todo);
        if (job.type === 'embed') return this._embed(job, todo);
        const groups = [...groupByFolder(todo)];
        const worker = async () => {
            while (groups.length && !job.cancelled) {
                const [dir, files] = groups.shift();
                try {
                    if (job.type === 'lyrics') await this._lyricsOnly(job, dir, files);
                    else if (job.type === 'covers') await this._coversOnly(job, dir, files);
                    else await this._tag(job, dir, files);
                } catch (err) {
                    for (const f of files) this._row(job, f, {}, err.message.slice(0, 300));
                }
                this._active(job, dir, null);
            }
        };
        await Promise.all(Array.from({ length: FOLDERS_AT_ONCE }, worker));
    }

    // ── catalog entry, cover, lyrics ──

    async _tag(job, dir, files) {
        const force = !!JOBS[job.type].force;
        const got = await this.entries(dir, files, { force, job });
        if (!got) return;                                  // cancelled
        const { entry, cover } = got;
        this._active(job, dir, `lyrics for ${files.length} song(s)`);
        const lyrics = await this._lyrics(files, force);
        for (const r of lyrics.values()) if (r.source === 'api') job.totals.lrclib += 1;
        for (const f of files) {
            const e = entry.get(f);
            const l = lyrics.get(f);
            this.pipeline.set(f, 'matched', { source: e.source, mbid: e.mbid, error: e.error });
            this.pipeline.set(f, 'cover', cover);
            this._saveLyrics(f, l);
            this._row(job, f, { entry: e, cover, lyrics: l || null }, e.error);
        }
    }

    /**
     * The catalog entries and the cover of a folder's songs, album.json and the .nfo files written: { entry: path ->
     * { source, mbid, error, api }, cover }, or null when `job` was cancelled. Also the import queue's (import-queue.js).
     */
    async entries(dir, files, { force = false, job = null } = {}) {
        const sidecars = new Map();
        const matches = [];
        const entry = new Map();
        let k = 0;
        for (const f of files) {
            if (job && job.cancelled) return null;
            k += 1;
            let m = force ? null : this.metadata.linkedEntry(f, sidecars);
            if (!m && job) this._active(job, dir, `matching ${k} of ${files.length} (${path.basename(f)})`);
            let source = 'linked';
            let error = null;
            if (!m) {
                try {
                    m = await this.metadata.matchSingleTrack(f);
                    source = m.source === 'local_db' ? 'local' : m.source === 'musicbrainz_api' ? 'api' : 'none';
                    error = m.error || null;
                } catch (err) {
                    m = null;
                    error = err.message;
                }
            }
            // matchSingleTrack asks musicbrainz.org whenever the local copy has no match with a release
            const api = source === 'api' || (!error && source === 'none');
            if (m && m.metadata) {
                matches.push(m);
                entry.set(f, { source, mbid: m.metadata.recordingMbid || null, error: null, api });
            } else {
                entry.set(f, { source: 'api', mbid: null, error: error || NOT_FOUND, api: true });
            }
        }
        if (job) this._active(job, dir, 'cover art');
        const album = matches.length ? await this.metadata.writeAlbum(dir, matches) : { cover: null };
        if (album.cover && job) job.totals.covers += 1;
        return { entry, cover: await this._coverState(dir, files, album.cover) };
    }

    /**
     * The album folder's cover: a picture beside the songs (local), a song carrying one (embedded), or what the cover
     * fetch just did (`fetched`: gateway = vault-raggae's kept cover or its Cover Art Archive fetch, caa = the archive
     * asked directly). Not ok when there is none.
     */
    async _coverState(dir, files, fetched = null) {
        let names = [];
        try { names = fs.readdirSync(dir); } catch (_) { }
        if (fetched && fetched.ok) return { ok: true, source: fetched.source || 'gateway', error: null };
        if (names.some(n => FOLDER_PICTURE.test(n))) return { ok: true, source: 'local', error: null };
        if (this.covers) {
            for (const f of files) if (await this.covers.hasPicture(f)) return { ok: true, source: 'embedded', error: null };
        }
        return { ok: false, source: fetched ? fetched.source : null, error: (fetched && fetched.error) || 'no cover' };
    }

    async _coversOnly(job, dir, files) {
        let cover = await this._coverState(dir, files);
        if (!cover.ok) {
            const album = this._albumRelease(dir);
            if (album.release || album.group) {
                let got;
                this._active(job, dir, 'downloading the cover');
                try { got = await this.metadata.fetchCover(album.release, album.group, path.join(dir, 'cover.jpg')); } catch (err) { got = { success: false, error: err.message }; }
                job.totals.covers += 1;
                cover = got.success ? { ok: true, source: got.source || 'gateway', error: null }
                    : { ok: false, source: got.source || null, error: got.error || `no cover for this release (${got.status || 'none'})` };
            } else {
                cover = { ok: false, source: null, error: 'no release in album.json: tag the songs first' };
            }
        }
        for (const f of files) {
            this.pipeline.set(f, 'cover', cover);
            this._row(job, f, { cover }, cover.ok ? null : cover.error);
        }
    }

    _albumRelease(dir) {
        let data = null;
        try { data = JSON.parse(fs.readFileSync(path.join(dir, 'album.json'), 'utf8')); } catch (_) { return {}; }
        const mb = data.musicbrainz || {};
        const t = (data.tracks || []).find(x => x.releaseMbid) || {};
        return { release: mb.releaseMbid || t.releaseMbid || null, group: mb.releaseGroupMbid || t.releaseGroupMbid || null };
    }

    /**
     * vault-raggae's lyrics step for these songs (POST /v1/music/lyrics/check, 50 a call): path -> result. An
     * instrumental (phase 5) is not sent: a song already known to be one (`kept`), or one whose title, album or file
     * name says so (`title`); `force` asks again. vault-raggae's verdict comes back as `vocals`.
     */
    async _lyrics(files, force = false) {
        const out = new Map();
        const ask = [];
        for (const f of files) {
            const p = force ? {} : this.pipeline.get(f);
            if (!force && record.isInstrumental(p)) out.set(f, { status: 'instrumental', source: 'kept', error: null });
            else if (titleSaysInstrumental(path.basename(f, path.extname(f)), path.basename(path.dirname(f)))) {
                out.set(f, { status: 'instrumental', source: 'title', error: null, vocals: { verdict: 'instrumental', score: null, source: 'title' } });
            } else ask.push(f);
        }
        for (let i = 0; i < ask.length; i += 50) {
            const part = ask.slice(i, i + 50);
            try {
                const items = (await this._post('/v1/music/lyrics/check', { paths: part, force }, 10 * 60 * 1000)).items || [];
                for (const it of items) {
                    const v = it.vocals && it.vocals.verdict ? { verdict: it.vocals.verdict, score: it.vocals.score ?? null, source: it.vocals.source } : null;
                    // source "vocals": vault-raggae did not look it up, its vocals verdict says instrumental
                    const source = it.source === 'vocals' && v ? v.source : it.source;
                    out.set(it.path, { status: it.status, source, error: it.error || null, ...(v ? { vocals: v } : {}) });
                }
            } catch (err) {
                for (const f of part) out.set(f, { status: 'error', source: 'none', error: err.message.slice(0, 200) });
            }
        }
        return out;
    }

    /** The lyrics result into the sidecar, and the vocals verdict beside it; a song already known keeps its record. */
    _saveLyrics(f, l) {
        if (!l || l.status === 'unknown' || (l.source === 'kept' && l.status === 'instrumental')) return;
        const { vocals, ...lyrics } = l;
        if (vocals) this.pipeline.set(f, 'vocals', vocals);
        this.pipeline.set(f, 'lyrics', lyrics);
    }

    async _lyricsOnly(job, dir, files) {
        this._active(job, dir, `lyrics for ${files.length} song(s)`);
        const lyrics = await this._lyrics(files);
        for (const f of files) {
            const l = lyrics.get(f) || { status: 'error', source: 'none', error: 'no answer' };
            if (l.source === 'api') job.totals.lrclib += 1;
            this._saveLyrics(f, l);
            const error = l.status === 'error' ? l.error : l.status === 'unknown' ? 'not in the media index yet' : null;
            this._row(job, f, { lyrics: l }, error);
        }
    }

    // ── file processing ──

    async _compress(job, todo) {
        let changed = false;
        for (const f of todo) {
            if (job.cancelled) break;
            const r = await this.compression.compressFile(f);
            const file = r.output && r.action === 'compressed' ? r.output : f;
            const value = r.action === 'error'
                ? { action: 'error', error: r.reason }
                : { action: r.action, codec: r.action === 'compressed' ? 'aac' : null, kbps: r.action === 'compressed' ? 128 : null,
                    reason: r.reason, before: r.before || null, after: r.after || null, error: null };
            if (r.action === 'compressed') changed = true;
            this.pipeline.set(file, 'compressed', value);
            this._row(job, file, { compress: value }, r.action === 'error' ? r.reason : null);
        }
        if (changed && this.library.scanLibrary) await rescanOf(this.library);
    }

    /**
     * One request to vault-raggae's gateway. No answer (a dropped connection, a time-out) or a 5xx is not the songs'
     * fault: it is sent again after each of `retryMs`. The error thrown says so with `noAnswer`.
     */
    async _post(route, body, timeout) {
        for (let k = 0; ; k++) {
            let err;
            try {
                const r = await this.fetch(`${this.raggaeUrl}${route}`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', 'X-Raggae-Project': 'vault-music' },
                    body: JSON.stringify(body),
                    signal: AbortSignal.timeout(timeout),
                });
                if (r.ok) return await r.json();
                err = Object.assign(new Error(`${route}: HTTP ${r.status}`), { noAnswer: r.status >= 500 });
            } catch (e) {
                err = Object.assign(new Error(`${route}: ${e.message}`), { noAnswer: true });
            }
            if (!err.noAnswer || k >= this.retryMs.length) throw err;
            await new Promise(done => setTimeout(done, this.retryMs[k]));
        }
    }

    /** Has vault-raggae embed the songs it has no vector for (200 at most): the Set of those, posted just now. */
    async embedFiles(files) {
        const missing = new Set((await this._post('/v1/songs/embedded', { paths: files }, 60000)).missing || []);
        if (missing.size) await this._post('/v1/songs/ingest', { paths: [...missing] }, 30000);
        return missing;
    }

    /** Whether the gateway answers anything at all. */
    async _gatewayUp() {
        try { await this.fetch(`${this.raggaeUrl}/health`, { signal: AbortSignal.timeout(15000) }); return true; } catch (_) { return false; }
    }

    /**
     * 200 songs a request. A request that keeps failing is split in two, down to the song it fails for, which alone is
     * marked failed (one dropped connection used to mark all 200, Tue 22 Dec 2026). With the gateway gone the job stops
     * and the songs left are not touched: the next press takes them.
     */
    async _embed(job, todo) {
        const parts = [];
        for (let i = 0; i < todo.length; i += 200) parts.push(todo.slice(i, i + 200));
        while (parts.length && !job.cancelled) {
            const part = parts.shift();
            try {
                const missing = await this.embedFiles(part);
                for (const f of part) {
                    const value = { model: 'clamp3', queued: missing.has(f), error: null };
                    this.pipeline.set(f, 'embedded', value);
                    this._row(job, f, { embed: value });
                }
            } catch (err) {
                if (err.noAnswer && !(await this._gatewayUp())) {
                    const left = part.length + parts.reduce((n, p) => n + p.length, 0);
                    throw new Error(`vault-raggae does not answer: ${left} song(s) left for the next press`);
                }
                if (part.length > 1) {
                    const half = Math.ceil(part.length / 2);
                    parts.unshift(part.slice(0, half), part.slice(half));
                } else this._row(job, part[0], { embed: { error: err.message } }, err.message.slice(0, 200));
            }
        }
    }
}

module.exports = { CatalogJobs, needs, JOBS, LYRICS_RETRY_DAYS, FOLDERS_AT_ONCE };
