/**
 * "Clean up torrents" (docs/PLAN-20261205-CATALOG-MATCHING.md, phase 2): the Downloads tab's button. A dry run (the
 * default) lists what each part would do; nothing is deleted without being listed in the result.
 *
 *   1. Finished: every music torrent at 100 % (stoppedUP, stalledUP, ...) is imported first when it was not (the
 *      finish hook), then removed from qBittorrent **keeping its files**. A lost race (another release of the same
 *      request won) is removed with its files, as the triage does.
 *   2. .incomplete: an entry no torrent claims whose audio files all read (ffprobe: a duration) goes through the import
 *      pipeline (FinishService.importLoose); an entry a torrent still downloads, or with a file that does not read,
 *      is listed and left.
 *   3. Stuck: a music torrent under 100 % with no activity for STALLED_MS (metaDL counts), or still under 100 %
 *      UNFINISHED_MS after it was added, is removed with its partial files. Its request is searched again without
 *      that release (`reject`: kept out of the next search); after MAX_STUCK_RETRIES the request is failed instead of
 *      looping. A request whose other release is downloading normally is left to it. A torrent no request owns (added
 *      by hand) is listed, not removed.
 *
 * qBittorrent's instance is shared with vault-streaming: only category `music` is touched.
 */

const fs = require('fs');
const path = require('path');
const config = require('../config');
const { isComplete } = require('./qbit-client');
const { requestOf, ownedPaths, isOwned, AUDIO, IMPORTED_TAG } = require('./triage-service');

const STALLED_MS = 60 * 60 * 1000;            // no activity for 1 h
const UNFINISHED_MS = 2 * 60 * 60 * 1000;     // under 100 % 2 h after it was added
const MAX_STUCK_RETRIES = 2;
const PARTS = ['finished', 'incomplete', 'stuck'];
const ACTIVE = new Set(['queued', 'searching', 'downloading', 'waiting']);

// the form isOwned compares (triage-service: normalized, no trailing separator, lower case)
const normPath = (p) => path.normalize(String(p || '')).replace(/[\\/]+$/, '').toLowerCase();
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
    constructor({ qbit, finishService, requestService, compression, incompleteDir = path.join(config.MUSIC_DIR, '.incomplete'), outcomesPath } = {}) {
        this.outcomesPath = outcomesPath !== undefined ? outcomesPath : (finishService && finishService.outcomesPath) || null;
        this.qbit = qbit;
        this.finish = finishService;
        this.requests = requestService;
        this.compression = compression;
        this.incompleteDir = incompleteDir;
        this.running = false;
    }

    /**
     * `parts`: which of finished / incomplete / stuck to look at (all when left out); the others come back empty. A
     * list given is taken as it is: an empty one (or one naming no part) does nothing, never every part.
     */
    async run({ dryRun = true, now = Date.now(), parts = PARTS } = {}) {
        const want = new Set((parts == null ? PARTS : parts).filter(p => PARTS.includes(p)));
        if (this.running) throw Object.assign(new Error('a clean-up is running'), { status: 409 });
        this.running = true;
        try {
            const torrents = (await this.qbit.torrents()) || [];
            const music = torrents.filter(t => t.category === 'music');
            const requests = (this.requests && this.requests.requests) || [];
            const out = { dryRun, parts: [...want], finished: [], incomplete: [], stuck: [] };
            if (want.has('finished')) {
                for (const t of music.filter(x => isComplete(x) || (x.progress || 0) >= 1)) out.finished.push(await this._finished(t, dryRun));
            }
            if (want.has('incomplete')) out.incomplete = await this._incomplete(torrents, dryRun);
            if (want.has('stuck')) out.stuck = await this._stuck(music, requests, dryRun, now);
            out.counts = Object.fromEntries(PARTS.map(k => [k, out[k].length]));
            return out;
        } finally {
            this.running = false;
        }
    }

    async _finished(t, dryRun) {
        const item = { part: 'finished', hash: t.hash, name: t.name, state: t.state };
        const imported = tagsOf(t).includes(IMPORTED_TAG);
        item.action = imported ? 'remove from qBittorrent, keep the files' : 'import, then remove from qBittorrent (files kept)';
        if (dryRun) return item;
        try {
            if (!imported) {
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
            await this.qbit.remove([t.hash], { deleteFiles: false });
            item.result = imported ? 'removed, files kept' : `imported ${item.imported} file(s), removed, files kept`;
        } catch (err) {
            item.error = err.message.slice(0, 300);
        }
        return item;
    }

    async _incomplete(torrents, dryRun) {
        let names = [];
        try { names = fs.readdirSync(this.incompleteDir); } catch (_) { return []; }
        const owned = ownedPaths(torrents);
        const imported = this._importedPaths();
        const out = [];
        for (const name of names) {
            const p = path.join(this.incompleteDir, name);
            if (/^\.([a-f0-9]{40}|[a-f0-9]{64})\.parts$/i.test(name)) continue;    // qBittorrent's own piece files
            const item = { part: 'incomplete', path: p, name };
            const owner = torrents.find(t => isOwned(p, ownedPaths([t])));
            if (owner || isOwned(p, owned)) {
                item.action = 'leave: a torrent still has it';
                item.torrent = owner ? `${owner.name} (${Math.round((owner.progress || 0) * 100)} %, ${owner.state})` : null;
                out.push(item);
                continue;
            }
            const done = imported.find(o => isOwned(p, [o.path]));
            if (done) {
                item.action = `leave: already imported (${done.at || 'earlier'})`;
                out.push(item);
                continue;
            }
            const songs = audioUnder(p);
            if (!songs.length) {
                if (!orphanSidecars(p)) { item.action = 'leave: no audio file'; out.push(item); continue; }
                item.action = 'delete: only orphaned sidecars (.json) left, the song is gone';
                if (!dryRun) {
                    try { fs.rmSync(p, { recursive: true, force: true }); item.result = 'deleted'; } catch (err) { item.error = err.message.slice(0, 300); }
                }
                out.push(item);
                continue;
            }
            const unread = [];
            for (const f of songs) {
                try {
                    const info = await this.compression.probe(f);
                    if (!(info.duration > 0)) unread.push(path.basename(f));
                } catch (_) { unread.push(path.basename(f)); }
            }
            item.songs = songs.length;
            if (unread.length) {
                item.action = `leave: ${unread.length} of ${songs.length} file(s) do not read (partial)`;
                item.unread = unread.slice(0, 10);
                out.push(item);
                continue;
            }
            item.action = `import ${songs.length} song(s)`;
            if (!dryRun) {
                try {
                    const r = await this.finish.importLoose([p], { name });
                    const i = r.imported || {};
                    item.result = `imported ${i.scanned || 0} file(s), ${i.errors || 0} error(s)`;
                    if (i.errors) item.error = item.result;
                } catch (err) {
                    item.error = err.message.slice(0, 300);
                }
            }
            out.push(item);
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
        for (const t of music) {
            const why = stuckReason(t, now);
            if (!why) continue;
            const r = requestOf(t, requests);
            const item = { part: 'stuck', hash: t.hash, name: t.name, state: t.state, reason: why, request: r ? r.id : null };
            if (!r) {
                item.action = 'leave: added by hand (no request)';
                out.push(item);
                continue;
            }
            if (!ACTIVE.has(r.status)) {
                // a leftover of a request that is already done or failed: nothing to search again
                item.action = `remove with its partial files (its request is ${r.status})`;
                if (!dryRun) {
                    try { await this.qbit.remove([t.hash], { deleteFiles: true }); item.result = 'done'; } catch (err) { item.error = err.message.slice(0, 300); }
                }
                out.push(item);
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
            out.push(item);
        }
        return out;
    }
}

module.exports = { TorrentCleanup, stuckReason, PARTS, STALLED_MS, UNFINISHED_MS, MAX_STUCK_RETRIES };
