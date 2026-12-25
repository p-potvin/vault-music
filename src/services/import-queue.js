/**
 * What an imported song still needs, done by itself (michael, Thu 24 Dec 2026: songs fetched for the taste pages were
 * matched only when someone pressed Tag New Songs, two days later for one album): the catalog entry and the cover, the
 * lyrics, the CLaMP 3 vector. finish-service hands every import's songs here instead of matching them itself, so an
 * import no longer waits for musicbrainz.org.
 *
 * Only the songs of finished imports, never the rest of the library: that stays the Catalog Matching buttons'. One
 * album folder, one song at a time; waits while one of those buttons' jobs runs. musicbrainz.org is asked through the
 * same client as those jobs (one request a second in all), LRCLIB through vault-raggae, which keeps its own rate.
 *
 *   match   catalog entry and cover (album.json, .nfo, cover.jpg), as Tag New Songs
 *   lyrics  vault-raggae's lyrics step; `unknown` = its media index has not seen the file yet: asked again later
 *   embed   /v1/songs/ingest (a file the index has not seen is ignored there, so this comes after the lyrics)
 *   check   embedded? recorded in the sidecar when it is; posted again when not
 *
 * The queue is a file (data/import-queue.json), so a restart loses nothing.
 */

const fs = require('fs');
const path = require('path');
const record = require('./pipeline-record');
const { rescanOf } = require('./library-service');

const MIN = 60 * 1000;
const WAITS = [5 * MIN, 15 * MIN, 60 * MIN, 4 * 60 * MIN, 12 * 60 * MIN, 24 * 60 * MIN];    // before each new try
const BUSY_MS = 30 * 1000;                 // a Catalog Matching job runs: looked at again after this
const RESCAN_MS = 10 * MIN;                // at most this often while the queue is long, and once when it is empty
const STEPS = ['match', 'lyrics', 'embed', 'check'];
const AT_ONCE = { lyrics: 20, embed: 50, check: 200 };

class ImportQueue {
    /** `worker`: a CatalogJobs of its own (its steps are used, never its jobs); `busy()`: a job of the tab runs. */
    constructor({ worker, busy = () => false, libraryService = null, file = null, gpuBusy = () => false, waits = WAITS, pipeline = record, now = Date.now } = {}) {
        this.worker = worker;
        this.busy = busy;
        this.library = libraryService;
        this.file = file;
        this.gpuBusy = gpuBusy;            // a batch job has the GPU: vectors wait, without counting as a try
        this.waits = waits;
        this.pipeline = pipeline;
        this.now = now;
        this.songs = new Map();            // path -> { path, step, tries, after }
        this.running = null;
        this.timer = null;
        this.changed = false;              // something was matched since the last rescan
        this.lastRescan = 0;
        this._load();
    }

    _load() {
        if (!this.file) return;
        try {
            for (const s of JSON.parse(fs.readFileSync(this.file, 'utf8')).songs || []) {
                if (s && typeof s.path === 'string' && STEPS.includes(s.step)) this.songs.set(s.path, s);
            }
        } catch (_) { /* none yet */ }
    }
    _save() {
        if (!this.file) return;
        try {
            fs.mkdirSync(path.dirname(this.file), { recursive: true });
            fs.writeFileSync(`${this.file}.tmp`, JSON.stringify({ songs: [...this.songs.values()] }));
            fs.renameSync(`${this.file}.tmp`, this.file);
        } catch (err) { console.warn(`[import-queue] not saved: ${err.message}`); }
    }

    /** The songs an import just brought in; returns how many. Never throws, never waits. `again`: a replaced file, whose
     *  earlier match, lyrics and vector were the damaged one's. */
    add(files, { again = false } = {}) {
        const list = [...new Set((files || []).filter(Boolean))];
        for (const f of list) this.songs.set(f, { path: f, step: 'match', tries: 0, after: 0, ...(again ? { again: true } : {}) });
        if (list.length) { this._save(); this.kick(); }
        return list.length;
    }

    status() {
        const steps = Object.fromEntries(STEPS.map(s => [s, 0]));
        for (const s of this.songs.values()) steps[s.step] += 1;
        return { waiting: this.songs.size, steps };
    }

    kick() {
        if (this.running) return this.running;
        clearTimeout(this.timer);
        this.running = this._run().catch(err => console.warn(`[import-queue] ${err.message}`)).finally(() => {
            this.running = null;
            if (!this.songs.size) return;
            const next = this.busy() ? BUSY_MS : Math.max(1000, Math.min(...[...this.songs.values()].map(s => s.after)) - this.now());
            this.timer = setTimeout(() => this.kick(), Math.min(next, 24 * 60 * MIN));
            if (this.timer.unref) this.timer.unref();
        });
        return this.running;
    }

    async _run() {
        for (;;) {
            if (this.busy()) return;
            const due = [...this.songs.values()].filter(s => s.after <= this.now());
            if (!due.length) break;
            const step = STEPS.find(k => due.some(s => s.step === k));
            let part = due.filter(s => s.step === step);
            if (step === 'match') part = part.filter(s => path.dirname(s.path) === path.dirname(part[0].path) && !s.again === !part[0].again);
            else part = part.filter(s => !s.again === !part[0].again).slice(0, AT_ONCE[step]);
            const here = part.filter(s => fs.existsSync(s.path));
            for (const s of part) if (!here.includes(s)) this.songs.delete(s.path);        // moved or deleted meanwhile
            if (here.length) {
                try {
                    await this[`_${step}`](here);
                } catch (err) {
                    console.warn(`[import-queue] ${step}: ${err.message}`);
                    for (const s of here) this._later(s);
                }
            }
            this._save();
            if (this.changed && this.now() - this.lastRescan > RESCAN_MS) await this._rescan();
        }
        if (this.changed) await this._rescan();
    }

    async _rescan() {
        this.changed = false;
        this.lastRescan = this.now();
        await rescanOf(this.library);              // covers and album.json show without a restart
    }

    _to(s, step) { Object.assign(s, { step, tries: 0, after: 0 }); }
    /** Tried again after a longer and longer wait; after the last one the song leaves (the buttons still take it). */
    _later(s, next = null) {
        if (s.tries >= this.waits.length) { if (next) this._to(s, next); else this.songs.delete(s.path); return; }
        s.after = this.now() + this.waits[s.tries];
        s.tries += 1;
    }

    async _match(list) {
        const podcast = this.worker._podcastCheck('tag-new');
        const todo = [];
        for (const s of list) {
            const done = this.pipeline.get(s.path).matched;
            if (podcast(s.path)) this._to(s, 'embed');                   // never matched, no lyrics
            else if (done && !done.error && !s.again) this._to(s, 'lyrics');         // Tag New Songs was faster
            else todo.push(s);
        }
        if (!todo.length) return;
        const { entry, cover } = await this.worker.entries(path.dirname(todo[0].path), todo.map(s => s.path), { force: Boolean(todo[0].again) });
        this.changed = true;
        for (const s of todo) {
            const e = entry.get(s.path);
            this.pipeline.set(s.path, 'matched', { source: e.source, mbid: e.mbid, error: e.error });
            this.pipeline.set(s.path, 'cover', cover);
            if (e.error && e.error !== 'not found') this._later(s, 'lyrics');       // no answer: not the song's fault
            else this._to(s, 'lyrics');
        }
    }

    async _lyrics(list) {
        const got = await this.worker._lyrics(list.map(s => s.path), Boolean(list[0].again));
        for (const s of list) {
            const l = got.get(s.path) || { status: 'unknown' };
            if (l.status === 'unknown' || l.status === 'error') { this._later(s, 'embed'); continue; }
            this.worker._saveLyrics(s.path, l);
            this._to(s, 'embed');
        }
    }

    async _embed(list) {
        if (this.gpuBusy()) { for (const s of list) s.after = this.now() + 30 * MIN; return; }
        const paths = list.map(s => s.path);
        // a replaced song has the damaged file's vector: made again whatever vault-raggae holds
        const missing = list[0].again ? new Set(paths) : await this.worker.embedFiles(paths);
        if (list[0].again) await this.worker._post('/v1/songs/ingest', { paths }, 30000);
        for (const s of list) {
            const wait = missing.has(s.path);
            this.pipeline.set(s.path, 'embedded', { model: 'clamp3', queued: wait, error: null });
            if (!wait) { this.songs.delete(s.path); continue; }
            this._to(s, 'check');
            this._later(s);
        }
    }
    _check(list) { return this._checkOrPost(list); }
    async _checkOrPost(list) {
        const missing = await this.worker.embedFiles(list.map(s => s.path));       // the missing ones are posted again
        for (const s of list) {
            if (missing.has(s.path)) { this._later(s); continue; }
            this.pipeline.set(s.path, 'embedded', { model: 'clamp3', queued: false, error: null });
            this.songs.delete(s.path);
        }
    }
}

module.exports = { ImportQueue, WAITS };
