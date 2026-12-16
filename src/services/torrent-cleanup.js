/**
 * "Clean up torrents" (docs/PLAN-20261205-CATALOG-MATCHING.md, phase 2): the Downloads tab's button. A dry run (the
 * default) lists what each part would do; nothing is deleted without being listed in the result.
 *
 *   1. Finished: every music torrent at 100 % (stoppedUP, stalledUP, ...) is imported first when it was not (the
 *      finish hook), then removed from qBittorrent **keeping its files**. One still seeding (uploading, stalledUP,
 *      queuedUP, forcedUP, checkingUP; operator, Wed 16 Dec 2026: "so i can keep seeding the torrents") is imported
 *      and left in qBittorrent until it is done seeding (stoppedUP / pausedUP at its share limits, or removed by
 *      qBittorrent itself, whose leftovers in .downloads part 4 deletes). A lost race (another release of the same
 *      request won) is removed with its files, as the triage does.
 *   2. .incomplete, by what its torrent is doing (Tue 08 Dec 2026: every claimed entry used to be "left", whatever
 *      the torrent's state):
 *        - a torrent downloading it (or stopped on purpose): left;
 *        - a finished torrent: left to part 1 (qBittorrent moves it out of .incomplete);
 *        - a stuck torrent: deleted with it by part 3 (listed and left when part 3 is not ticked).
 *      An entry no torrent claims and untouched for STALLED_MS (nothing will ever finish it):
 *        - its audio files all read (ffprobe: a duration): imported (FinishService.importLoose), then deleted;
 *        - already imported (the finish hook's outcomes), partial (a file that does not read), only covers or
 *          orphaned sidecars: deleted.
 *      One touched within STALLED_MS is left (a torrent may be about to claim it).
 *   3. Stuck: a music torrent under 100 % with no activity for STALLED_MS (metaDL counts), or still under 100 %
 *      UNFINISHED_MS after it was added, is removed with its partial files. Its request is searched again without
 *      that release (`reject`: kept out of the next search); after MAX_STUCK_RETRIES the request is failed instead of
 *      looping. A request whose other release is downloading normally is left to it. A torrent no request owns (added
 *      by hand) is listed, not removed.
 *   4. Folders (operator, Tue 15 Dec 2026: "cleanup the folders twice a day, just before the builds"; the "Download
 *      Folders Clean-up" runnable at 05:30 and 17:30 runs every part):
 *        - .downloads: an entry no torrent claims, untouched for STALLED_MS, as .incomplete above (a finished torrent
 *          removed with its files kept leaves them here: imported, they are deleted);
 *        - .staging: a folder untouched for STALLED_MS while no import runs is a crash mid-publish: its processed
 *          songs are published into the library (publishStaged: a song the library has is never overwritten), then
 *          the library is rescanned; an empty one is removed;
 *        - .torrents / .finished (qBittorrent's copies of the .torrent files): a copy whose torrent qBittorrent no
 *          longer holds (any category) and untouched for STALLED_MS is deleted; one that does not parse is left.
 *
 * qBittorrent's instance is shared with vault-streaming: only category `music` is touched. A torrent with no category
 * whose files go to the music folder was added by hand: it is given category `music` first (adoptHandAdded), then
 * cleaned up like the others. qBittorrent's "torrent added" hook (service/on-torrent-added.ps1) does it at once.
 *
 * Progress: every step is a line in `progress.lines` as it happens (GET /api/v1/downloads/cleanup/progress), so a
 * long run (imports compress whole albums) is not silent until it ends.
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const config = require('../config');
const { isComplete } = require('./qbit-client');
const { requestOf, ownedPaths, isOwned, AUDIO, IMPORTED_TAG } = require('./triage-service');
const { publishStaged } = require('./finish-service');
const { rescanOf } = require('./library-service');

const STALLED_MS = 60 * 60 * 1000;            // no activity for 1 h
/** qBittorrent states of a complete torrent that is still seeding: the clean-up imports it and leaves it there. */
const SEEDING_STATES = new Set(['uploading', 'stalledUP', 'queuedUP', 'forcedUP', 'checkingUP']);
const UNFINISHED_MS = 2 * 60 * 60 * 1000;     // under 100 % 2 h after it was added
const MAX_STUCK_RETRIES = 2;
const PARTS = ['finished', 'incomplete', 'stuck', 'folders'];

/**
 * The info hashes of a .torrent file: { v1 (SHA-1 of the bencoded info dict), v2 (SHA-256) }, or null when it does
 * not parse. Only the top-level dict is walked; the info value is hashed as its raw bytes.
 */
function torrentHashes(buf) {
    const num = (from, to) => {
        const s = buf.toString('ascii', from, to);
        if (!/^-?\d+$/.test(s)) throw new Error('bad bencode');
        return parseInt(s, 10);
    };
    const skip = (j) => {
        const c = buf[j];
        if (c === 0x69) { const e = buf.indexOf(0x65, j); if (e < 0) throw new Error('bad bencode'); num(j + 1, e); return e + 1; }
        if (c === 0x6c || c === 0x64) {
            j++;
            while (buf[j] !== 0x65) { if (j >= buf.length) throw new Error('bad bencode'); j = skip(j); }
            return j + 1;
        }
        const colon = buf.indexOf(0x3a, j);
        if (colon < 0) throw new Error('bad bencode');
        const end = colon + 1 + num(j, colon);
        if (end > buf.length) throw new Error('bad bencode');
        return end;
    };
    try {
        if (buf[0] !== 0x64) return null;
        let i = 1;
        while (i < buf.length && buf[i] !== 0x65) {
            const colon = buf.indexOf(0x3a, i);
            if (colon < 0) return null;
            const kEnd = colon + 1 + num(i, colon);
            const key = buf.toString('latin1', colon + 1, kEnd);
            const vEnd = skip(kEnd);
            if (key === 'info') {
                const info = buf.subarray(kEnd, vEnd);
                return { v1: crypto.createHash('sha1').update(info).digest('hex'), v2: crypto.createHash('sha256').update(info).digest('hex') };
            }
            i = vEnd;
        }
    } catch (_) { /* not bencode */ }
    return null;
}
const ACTIVE = new Set(['queued', 'searching', 'downloading', 'waiting']);

// the form isOwned compares (triage-service: normalized, no trailing separator, lower case)
const normPath = (p) => path.normalize(String(p || '')).replace(/[\\/]+$/, '').toLowerCase();

/**
 * Torrents added by hand in qBittorrent's window (no category) whose files go to the music folder: they are the
 * operator's music, so they get category `music` (and tag `vm-manual`) and are finished and cleaned up like the others.
 * vault-streaming's torrents (the same qBittorrent) always carry their own category and go elsewhere: never touched.
 */
const MANUAL_TAG = 'vm-manual';
function isHandAdded(t, musicDir) {
    if (!t || t.category) return false;
    const root = normPath(musicDir);
    return [t.save_path, t.content_path, t.download_path].some((p) => {
        const n = p ? normPath(p) : '';
        return Boolean(n) && (n === root || n.startsWith(root + path.sep));
    });
}
async function adoptHandAdded(qbit, torrents, musicDir, { dryRun = false } = {}) {
    const mine = torrents.filter(t => isHandAdded(t, musicDir));
    if (!mine.length || dryRun) return mine;
    const hashes = mine.map(t => t.hash);
    await qbit.setCategory(hashes, 'music');
    await qbit.addTags(hashes, [MANUAL_TAG]);
    return mine;
}
const PROBE_MS = 20000;
const PROBES_AT_ONCE = 4;
const BLANK_HEAD = 64 * 1024;

/** True when the file's first 64 KB (or all of it) are zeros: room qBittorrent set aside and never wrote. */
async function startsBlank(file) {
    const fh = await fs.promises.open(file, 'r');
    try {
        const buf = Buffer.alloc(BLANK_HEAD);
        const { bytesRead } = await fh.read(buf, 0, BLANK_HEAD, 0);
        for (let i = 0; i < bytesRead; i++) if (buf[i] !== 0) return false;
        return true;
    } finally {
        await fh.close();
    }
}

const MAX_LINES = 2000;
const tagsOf = (t) => String(t.tags || '').split(',').map(s => s.trim()).filter(Boolean);

function audioUnder(p) {
    let st;
    try { st = fs.statSync(p); } catch (_) { return []; }
    if (!st.isDirectory()) return AUDIO.test(p) ? [p] : [];
    const out = [];
    const stack = [p];
    while (stack.length) {
        const dir = stack.pop();
        let entries = [];
        try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { continue; }
        for (const e of entries) {
            const f = path.join(dir, e.name);
            if (e.isDirectory()) stack.push(f);
            else if (AUDIO.test(e.name)) out.push(f);
        }
    }
    return out;
}

/**
 * An entry whose only files are song sidecars (`<song>.<ext>.json`) whose song is gone: orphans, deleted by Apply
 * (the hourly library scan writes a new sidecar for a song that has none). Anything else inside keeps the entry.
 */
function orphanSidecars(p) {
    try {
        const st = fs.statSync(p);
        const files = st.isDirectory() ? fs.readdirSync(p, { withFileTypes: true }) : null;
        if (files && files.some(e => e.isDirectory())) return false;
        const names = files ? files.map(e => e.name) : [path.basename(p)];
        const dir = files ? p : path.dirname(p);
        return names.length > 0 && names.every(n => {
            const song = n.replace(/\.json$/i, '');
            return song !== n && AUDIO.test(song) && !fs.existsSync(path.join(dir, song));
        });
    } catch (_) { return false; }
}

/** The newest modification time under `p` (the entry itself when it is a file), in ms; 0 when it cannot be read. */
function newestMtime(p) {
    let newest = 0;
    const stack = [p];
    while (stack.length) {
        const cur = stack.pop();
        let st;
        try { st = fs.statSync(cur); } catch (_) { continue; }
        newest = Math.max(newest, st.mtimeMs);
        if (!st.isDirectory()) continue;
        let entries = [];
        try { entries = fs.readdirSync(cur); } catch (_) { continue; }
        for (const e of entries) stack.push(path.join(cur, e));
    }
    return newest;
}

/** Why a torrent is stuck, or null. */
function stuckReason(t, now = Date.now()) {
    if (t.category !== 'music' || isComplete(t) || (t.progress || 0) >= 1) return null;
    if (/^(stopped|paused)DL$/.test(t.state || '') && t.total_size) return null;     // stopped on purpose
    const added = (t.added_on || 0) * 1000;
    const active = Math.max((t.last_activity || 0) * 1000, added);
    if (/metaDL|stalledDL/i.test(t.state || '') && now - active >= STALLED_MS) {
        return `${/metaDL/i.test(t.state) ? 'no metadata' : 'stalled'} for ${Math.floor((now - active) / 3600e3)} h`;
    }
    if (added && now - added >= UNFINISHED_MS) {
        return `${Math.round((t.progress || 0) * 100)} % after ${Math.floor((now - added) / 3600e3)} h`;
    }
    return null;
}

class TorrentCleanup {
    constructor({ qbit, finishService, requestService, compression, incompleteDir = path.join(config.MUSIC_DIR, '.incomplete'), outcomesPath, downloadsDir, stagingDir, exportDirs } = {}) {
        this.outcomesPath = outcomesPath !== undefined ? outcomesPath : (finishService && finishService.outcomesPath) || null;
        this.qbit = qbit;
        this.finish = finishService;
        this.requests = requestService;
        this.compression = compression;
        this.incompleteDir = incompleteDir;
        // the other download folders sit beside .incomplete unless given (the tests' own folder never reaches G:)
        const root = path.dirname(incompleteDir);
        this.downloadsDir = downloadsDir || path.join(root, '.downloads');
        this.stagingDir = stagingDir || path.join(root, '.staging');
        this.exportDirs = exportDirs || [path.join(root, '.torrents'), path.join(root, '.finished')];
        this.running = false;
        this.progress = { running: false, startedAt: null, dryRun: true, lines: [], done: null };
    }

    /** One line of progress (the Downloads tab shows them as they come), also in the server's log when applying. */
    _log(text) {
        const p = this.progress;
        p.lines.push({ at: new Date().toISOString(), text });
        if (p.lines.length > MAX_LINES) p.lines.splice(0, p.lines.length - MAX_LINES);
        p.total = (p.total || 0) + 1;
        if (!p.dryRun) console.log(`[cleanup] ${text}`);
    }

    _item(item) {
        const what = item.error ? `ERROR ${item.error}` : item.result || item.action;
        this._log(`${item.part}: ${item.name} — ${what}`);
        return item;
    }

    /** Lines after the first `since` ever written (a client keeps `next` and asks again). */
    progressSince(since = 0) {
        const p = this.progress;
        const total = p.total || 0;
        const first = total - p.lines.length;
        const from = Math.max(0, Number(since) - first);
        return { running: p.running, dryRun: p.dryRun, startedAt: p.startedAt, lines: p.lines.slice(from), next: total, done: p.done };
    }

    /**
     * `parts`: which of finished / incomplete / stuck to look at (all when left out); the others come back empty. A
     * list given is taken as it is: an empty one (or one naming no part) does nothing, never every part.
     */
    async run({ dryRun = true, now = Date.now(), parts = PARTS } = {}) {
        const want = new Set((parts == null ? PARTS : parts).filter(p => PARTS.includes(p)));
        if (this.running) throw Object.assign(new Error('a clean-up is running'), { status: 409 });
        this.running = true;
        this.progress = { running: true, startedAt: new Date().toISOString(), dryRun, lines: [], total: (this.progress && this.progress.total) || 0, done: null };
        try {
            this._log(`${dryRun ? 'Dry run' : 'Clean-up'}: ${[...want].join(', ') || 'nothing ticked'}; asking qBittorrent for its torrents`);
            const listed = (await this.qbit.torrents()) || [];
            // added by hand (no category, files in the music folder): adopted, then cleaned up like the others
            const adopted = new Set(await adoptHandAdded(this.qbit, listed, path.dirname(this.incompleteDir), { dryRun }));
            for (const t of adopted) this._log(`added by hand: ${t.name} — ${dryRun ? 'would be given' : 'given'} category music`);
            const torrents = listed.map(t => (adopted.has(t) ? { ...t, category: 'music', tags: [t.tags, MANUAL_TAG].filter(Boolean).join(', ') } : t));
            const music = torrents.filter(t => t.category === 'music');
            const requests = (this.requests && this.requests.requests) || [];
            const out = { dryRun, parts: [...want], finished: [], incomplete: [], stuck: [], folders: [] };
            this._log(`${torrents.length} torrent(s), ${music.length} in category music`);
            if (want.has('finished')) {
                const done = music.filter(x => isComplete(x) || (x.progress || 0) >= 1);
                this._log(`Finished: ${done.length} complete music torrent(s)`);
                for (const [i, t] of done.entries()) out.finished.push(this._item(await this._finished(t, dryRun, `${i + 1}/${done.length}`)));
            }
            if (want.has('incomplete')) out.incomplete = await this._incomplete(torrents, dryRun, now, want.has('stuck'));
            if (want.has('stuck')) out.stuck = await this._stuck(music, requests, dryRun, now);
            if (want.has('folders')) {
                out.folders = [
                    ...await this._loose(this.downloadsDir, 'folders', torrents, dryRun, now, want.has('stuck')),
                    ...await this._staging(dryRun, now),
                    ...this._exports(torrents, dryRun, now),
                ];
            }
            out.counts = Object.fromEntries(PARTS.map(k => [k, out[k].length]));
            const errors = PARTS.reduce((n, k) => n + out[k].filter(i => i.error).length, 0);
            this._log(`${dryRun ? 'Dry run done' : 'Done'}: ${PARTS.map(k => `${out.counts[k]} ${k}`).join(', ')}${errors ? `, ${errors} error(s)` : ''}`);
            this.progress.done = { counts: out.counts, errors };
            return out;
        } catch (err) {
            this._log(`Stopped: ${err.message}`);
            throw err;
        } finally {
            this.running = false;
            this.progress.running = false;
        }
    }

    async _finished(t, dryRun, nth = '') {
        const item = { part: 'finished', hash: t.hash, name: t.name, state: t.state };
        const imported = tagsOf(t).includes(IMPORTED_TAG);
        const seeding = SEEDING_STATES.has(t.state);
        if (seeding && imported) { item.action = 'leave: still seeding'; return item; }
        item.action = seeding ? 'import, then leave it seeding'
            : imported ? 'remove from qBittorrent, keep the files' : 'import, then remove from qBittorrent (files kept)';
        if (dryRun) return item;
        try {
            if (!imported) {
                this._log(`finished ${nth}: importing ${t.name}…`);
                const r = await this.finish.finish(t.hash);
                if (r.skipped && /another release/.test(r.skipped)) {
                    // claimFinished (request-service) asked qBittorrent to remove it with its files (a refusal is not reported)
                    item.result = 'lost its race to another release: removal with its files asked of qBittorrent (claimFinished)';
                    return item;
                }
                if (r.skipped) { item.error = `not imported: ${r.skipped}`; return item; }
                const i = r.imported || {};
                if (i.errors) { item.error = `imported with ${i.errors} error(s): kept in qBittorrent`; return item; }
                item.imported = i.scanned || 0;
            }
            if (seeding) { item.result = `imported ${item.imported} file(s), left seeding`; return item; }
            await this.qbit.remove([t.hash], { deleteFiles: false });
            item.result = imported ? 'removed, files kept' : `imported ${item.imported} file(s), removed, files kept`;
        } catch (err) {
            item.error = err.message.slice(0, 300);
        }
        return item;
    }

    async _incomplete(torrents, dryRun, now = Date.now(), stuckToo = false) {
        return this._loose(this.incompleteDir, 'incomplete', torrents, dryRun, now, stuckToo);
    }

    /** Entries of a download folder (.incomplete, .downloads) by their torrent's state; unclaimed ones see the header. */
    async _loose(dir, part, torrents, dryRun, now = Date.now(), stuckToo = false) {
        let names = [];
        try { names = fs.readdirSync(dir); } catch (_) { return []; }
        names = names.filter(n => !/^\.([a-f0-9]{40}|[a-f0-9]{64})\.parts$/i.test(n));     // qBittorrent's own piece files
        const label = path.basename(dir);
        this._log(`${label}: ${names.length} entr${names.length === 1 ? 'y' : 'ies'}`);
        const imported = this._importedPaths();
        const out = [];
        const remove = (item, why) => {
            item.action = `delete: ${why}`;
            if (!dryRun) {
                try { fs.rmSync(item.path, { recursive: true, force: true }); item.result = `deleted (${why})`; } catch (err) { item.error = err.message.slice(0, 300); }
            }
        };
        for (const name of names) {
            const p = path.join(dir, name);
            const item = { part, path: p, name: part === 'incomplete' ? name : `${label}\\${name}` };
            out.push(item);
            const owner = torrents.find(t => isOwned(p, ownedPaths([t])));
            if (owner) {
                const pct = Math.round((owner.progress || 0) * 100);
                item.torrent = `${owner.name} (${pct} %, ${owner.state})`;
                if (isComplete(owner) || pct >= 100) item.action = 'leave: its torrent is finished (Finished takes it out of qBittorrent)';
                else if (owner.category === 'music' && stuckReason(owner, now)) {
                    item.action = stuckToo ? `leave: its torrent is stuck (${stuckReason(owner, now)}); Stuck deletes both`
                        : `leave: its torrent is stuck (${stuckReason(owner, now)}); tick Stuck to delete both`;
                } else if (/^(stopped|paused)DL$/.test(owner.state || '')) item.action = `leave: its torrent is stopped at ${pct} %`;
                else item.action = `leave: still downloading (${pct} %, ${owner.state})`;
                this._item(item);
                continue;
            }
            const idle = now - newestMtime(p);
            if (idle < STALLED_MS) {
                item.action = `leave: no torrent, but written ${Math.max(0, Math.round(idle / 60000))} min ago`;
                this._item(item);
                continue;
            }
            const done = imported.find(o => isOwned(p, [o.path]));
            if (done) {
                remove(item, `no torrent, already imported (${done.at || 'earlier'})`);
                this._item(item);
                continue;
            }
            const songs = audioUnder(p);
            if (!songs.length) {
                remove(item, orphanSidecars(p) ? 'no torrent, only orphaned sidecars (.json) left, the song is gone' : 'no torrent, no audio file');
                this._item(item);
                continue;
            }
            this._log(`${label}: ${name} — reading ${songs.length} file(s)…`);
            // Tue 08 Dec 2026: 12 never-written FLACs (zeros where qBittorrent set the room aside) each held ffprobe
            // until its 60 s timeout, one after the other. A file that starts with zeros is partial without asking
            // ffprobe; the others are read 4 at a time, 20 s at most each.
            // A probe cut at PROBE_MS says nothing about the file (a busy disk is slow too): the entry is left for a
            // later run, never deleted on a timeout (review, PR #67).
            const unread = [];
            const slow = [];
            const queue = songs.slice();
            const worker = async () => {
                for (let f = queue.shift(); f; f = queue.shift()) {
                    try {
                        if (await startsBlank(f)) { unread.push(path.basename(f)); continue; }
                        const info = await this.compression.probe(f, { timeout: PROBE_MS });
                        if (!(info.duration > 0)) unread.push(path.basename(f));
                    } catch (err) {
                        if (err && (err.killed || err.code === 'ETIMEDOUT')) slow.push(path.basename(f));
                        else unread.push(path.basename(f));
                    }
                }
            };
            await Promise.all(Array.from({ length: Math.min(PROBES_AT_ONCE, songs.length) }, worker));
            item.songs = songs.length;
            if (slow.length) {
                item.slow = slow.slice(0, 10);
                item.action = `leave: ${slow.length} of ${songs.length} file(s) took over ${PROBE_MS / 1000} s to read; the next run tries again`;
                this._item(item);
                continue;
            }
            if (unread.length) {
                item.unread = unread.slice(0, 10);
                remove(item, `no torrent will finish it: ${unread.length} of ${songs.length} file(s) do not read (partial)`);
                this._item(item);
                continue;
            }
            item.action = `import ${songs.length} song(s), then delete`;
            if (!dryRun) {
                try {
                    this._log(`${label}: ${name} — importing ${songs.length} song(s)…`);
                    const r = await this.finish.importLoose([p], { name });
                    const i = r.imported || {};
                    item.result = `imported ${i.scanned || 0} file(s), ${i.errors || 0} error(s)`;
                    if (i.errors) item.error = `${item.result}: kept`;
                    else {
                        fs.rmSync(p, { recursive: true, force: true });
                        item.result += ', deleted';
                    }
                } catch (err) {
                    item.error = err.message.slice(0, 300);
                }
            }
            this._item(item);
        }
        return out;
    }

    /** .staging leftovers (a crash mid-publish): published into the library once untouched and no import runs. */
    async _staging(dryRun, now = Date.now()) {
        let names = [];
        try { names = fs.readdirSync(this.stagingDir); } catch (_) { return []; }
        this._log(`.staging: ${names.length} entr${names.length === 1 ? 'y' : 'ies'}`);
        const out = [];
        const importing = Boolean(this.finish && this.finish.inFlight && this.finish.inFlight.size);
        const libraryRoot = (this.finish && this.finish.libraryRoot) || path.dirname(this.stagingDir);
        let published = 0;
        for (const name of names) {
            const p = path.join(this.stagingDir, name);
            const item = { part: 'folders', path: p, name: `.staging\\${name}` };
            out.push(item);
            const idle = now - newestMtime(p);
            if (idle < STALLED_MS) item.action = `leave: written ${Math.max(0, Math.round(idle / 60000))} min ago`;
            else if (importing) item.action = 'leave: an import is running (it may own this folder)';
            else {
                const songs = audioUnder(p).length;
                item.action = songs ? `publish ${songs} song(s) into the library (a song already there is kept)` : 'delete: nothing left to publish';
                if (!dryRun) {
                    try {
                        if (songs) { publishStaged(p, libraryRoot); published += songs; item.result = `published ${songs} song(s)`; }
                        else { fs.rmSync(p, { recursive: true, force: true }); item.result = 'deleted'; }
                    } catch (err) { item.error = err.message.slice(0, 300); }
                }
            }
            this._item(item);
        }
        if (published && this.finish && this.finish.libraryService) {
            try { await rescanOf(this.finish.libraryService); } catch (err) { this._log(`.staging: rescan failed: ${err.message}`); }
        }
        return out;
    }

    /** qBittorrent's .torrent copies whose torrent it no longer holds (any category), untouched for STALLED_MS. */
    _exports(torrents, dryRun, now = Date.now()) {
        const held = new Set();
        for (const t of torrents) for (const h of [t.hash, t.infohash_v1, t.infohash_v2]) if (h) held.add(String(h).toLowerCase());
        const out = [];
        for (const dir of this.exportDirs) {
            let names = [];
            try { names = fs.readdirSync(dir).filter(n => /\.torrent$/i.test(n)); } catch (_) { continue; }
            const label = path.basename(dir);
            let kept = 0;
            let gone = 0;
            for (const name of names) {
                const p = path.join(dir, name);
                let st;
                try { st = fs.statSync(p); } catch (_) { continue; }
                if (now - st.mtimeMs < STALLED_MS) { kept++; continue; }
                let hashes = null;
                try { hashes = torrentHashes(fs.readFileSync(p)); } catch (_) { /* unreadable */ }
                if (!hashes) { out.push(this._item({ part: 'folders', path: p, name: `${label}\\${name}`, action: 'leave: not a .torrent file that parses' })); continue; }
                if (held.has(hashes.v1) || held.has(hashes.v2) || held.has(hashes.v2.slice(0, 40))) { kept++; continue; }
                gone++;
                const item = { part: 'folders', path: p, name: `${label}\\${name}`, action: 'delete: qBittorrent no longer holds this torrent' };
                if (!dryRun) {
                    try { fs.rmSync(p, { force: true }); item.result = 'deleted'; } catch (err) { item.error = err.message.slice(0, 300); }
                }
                out.push(item);
            }
            this._log(`${label}: ${names.length} .torrent file(s), ${gone} for torrents gone, ${kept} kept`);
        }
        return out;
    }

    /** Paths the finish hook imported without errors (its outcomes log), so an entry is never imported twice. */
    _importedPaths() {
        let text = '';
        try { text = fs.readFileSync(this.outcomesPath, 'utf8'); } catch (_) { return []; }
        const out = [];
        for (const line of text.split(/\r?\n/)) {
            if (!line.trim()) continue;
            try {
                const o = JSON.parse(line);
                if (o.contentPath && o.imported && o.imported.scanned > 0 && !o.imported.errors) out.push({ path: normPath(o.contentPath), at: o.finishedAt });
            } catch (_) { /* a broken line is skipped */ }
        }
        return out;
    }

    async _stuck(music, requests, dryRun, now) {
        const out = [];
        const stuck = music.filter(t => stuckReason(t, now));
        this._log(`Stuck: ${stuck.length} music torrent(s) stuck`);
        for (const t of music) {
            const why = stuckReason(t, now);
            if (!why) continue;
            const r = requestOf(t, requests);
            const item = { part: 'stuck', hash: t.hash, name: t.name, state: t.state, reason: why, request: r ? r.id : null };
            if (!r) {
                item.action = 'leave: added by hand (no request)';
                out.push(this._item(item));
                continue;
            }
            if (!ACTIVE.has(r.status)) {
                // a leftover of a request that is already done or failed: nothing to search again
                item.action = `remove with its partial files (its request is ${r.status})`;
                if (!dryRun) {
                    try { await this.qbit.remove([t.hash], { deleteFiles: true }); item.result = 'done'; } catch (err) { item.error = err.message.slice(0, 300); }
                }
                out.push(this._item(item));
                continue;
            }
            const siblings = music.filter(x => x.hash !== t.hash && requestOf(x, requests) === r && !stuckReason(x, now));
            const retries = r.stuckRetries || 0;
            if (siblings.length) item.action = 'remove with its partial files; the other release of the request goes on';
            else if (retries >= MAX_STUCK_RETRIES) item.action = `remove with its partial files; fail the request (stuck ${retries + 1} times)`;
            else item.action = 'remove with its partial files; search the request again without this release';
            if (!dryRun) {
                try {
                    if (siblings.length) {
                        await this.qbit.remove([t.hash], { deleteFiles: true });
                    } else if (retries >= MAX_STUCK_RETRIES) {
                        await this.qbit.remove([t.hash], { deleteFiles: true });
                        await this.requests.triage(r.id, { action: 'fail', reason: `stuck ${retries + 1} times (${why})` });
                    } else {
                        r.stuckRetries = retries + 1;
                        await this.requests.triage(r.id, { action: 'reject', reason: `stuck: ${why}`, hash: t.hash });
                    }
                    item.result = 'done';
                } catch (err) {
                    item.error = err.message.slice(0, 300);
                }
            }
            out.push(this._item(item));
        }
        return out;
    }
}

module.exports = { TorrentCleanup, torrentHashes, startsBlank, isHandAdded, adoptHandAdded, MANUAL_TAG, stuckReason, PARTS, STALLED_MS, UNFINISHED_MS, MAX_STUCK_RETRIES };
