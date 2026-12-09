/**
 * Music Triage (docs/PLAN-20261203-PIPELINE-TRIAGE.md, Parts 1, 2 and 5): what the event-driven path missed.
 *
 *   Part 1: qBittorrent and the request store agree (finished torrents nothing imported, races nobody cleaned up,
 *           torrents with no audio in them, requests stuck downloading, completed requests whose winner vanished);
 *   Part 2: files in .incomplete / .downloads that no torrent owns.
 *
 * Pure functions: they read what the caller collected (qBittorrent's torrents, data/requests.json, the finish hook's
 * log, folder listings) and return findings, each with the action the job would take. Nothing here touches qBittorrent
 * or the disk; scripts/triage.js collects the inputs and writes the report. Actions stay off until the operator has
 * read the dry runs (plan, "Order of work" step 5).
 */

const path = require('path');
const { isComplete } = require('./qbit-client');

const HOUR = 60 * 60 * 1000;
const STALLED_REQUEST_MS = 48 * HOUR;     // a request downloading this long with every release stalled is failed
const ORPHAN_AGE_MS = 24 * HOUR;          // a file nobody owns is recycled once untouched this long
const FRESH_MS = 1 * HOUR;                // a torrent finished this recently is left to the finish hook
const IMPORTED_TAG = 'vm-imported';
const AUDIO = /\.(mp3|flac|m4a|aac|ogg|opus|wav|wma|aiff?|ape|wv|alac)$/i;
// a release that is not moving: no metadata, stalled, stopped before the end, or broken
const NOT_MOVING = /^(metaDL|stalledDL|stoppedDL|pausedDL|missingFiles|error|forcedMetaDL)$/;

const tagsOf = (t) => String((t && t.tags) || '').split(',').map(s => s.trim()).filter(Boolean);

/**
 * What is known of each hash's imports. `logText`: the finish hook's log (service/on-torrent-finished.ps1), one line
 * per call, "<date> <hash> <json | ERROR ...>"; it misses the imports the request poll ran (the hook's own call then
 * logs "already being handled"). `outcomesText`: data/finish-outcomes.jsonl (finish-service.js), every import whoever
 * called; `recordedSince` is when it starts, so a winner finished after that and absent
 * from it was most likely never imported (best-effort: a failed append is dropped, so the library is checked first).
 */
function parseFinishLog(logText, outcomesText = '') {
    const byHash = new Map();
    const seen = (hash) => {
        if (!byHash.has(hash)) byHash.set(hash, { calls: 0, imported: false, errors: 0, last: null });
        return byHash.get(hash);
    };
    const describe = (out) => {
        if (out.skipped) return `skipped: ${out.skipped}`;
        if (out.imported) return `imported ${out.imported.scanned} file(s), ${out.imported.errors} error(s)`;
        return 'no outcome';
    };
    let first = null;
    for (const line of String(logText || '').split(/\r?\n/)) {
        const m = /^(\w{3}, \d{2} \w{3} \d{4} \d{2}:\d{2}) ([a-f0-9]{40}|[a-f0-9]{64}) (.*)$/i.exec(line.trim());
        if (!m) continue;
        if (!first) first = m[1];
        const s = seen(m[2].toLowerCase());
        s.calls += 1;
        if (/^ERROR\b/.test(m[3])) {
            s.errors += 1;
            s.last = m[3].slice(0, 160);
            continue;
        }
        try {
            const out = JSON.parse(m[3]);
            if (out.imported && out.imported.scanned > 0 && !out.imported.errors) s.imported = true;
            s.last = describe(out);
        } catch (_) { s.last = 'line cut short'; }
    }
    let recordedSince = null;
    for (const line of String(outcomesText || '').split(/\r?\n/)) {
        let out;
        try { out = JSON.parse(line); } catch (_) { continue; }
        if (!out || !out.hash) continue;
        const at = Date.parse(out.finishedAt);
        if (Number.isFinite(at) && (recordedSince === null || at < recordedSince)) recordedSince = at;
        const s = seen(String(out.hash).toLowerCase());
        s.calls += 1;
        if (out.imported && out.imported.scanned > 0 && !out.imported.errors) s.imported = true;
        s.last = describe(out);
    }
    return { byHash, firstLine: first, recordedSince };
}

/** The request a torrent was added for: its `vmreq-<id>` tag, else a release or winner with its hash. */
function requestOf(torrent, requests) {
    const ids = tagsOf(torrent).map(t => /^vmreq-([0-9a-f]{8})$/i.exec(t)).filter(Boolean).map(m => m[1]);
    return requests.find(r => ids.includes(r.id))
        || requests.find(r => (r.torrents || []).some(e => e.hash === torrent.hash))
        || requests.find(r => r.winner === torrent.hash)
        || null;
}

const finding = (part, kind, fields) => ({ part, kind, ...fields });

/**
 * Part 1, torrent side: complete music torrents without the `vm-imported` tag.
 * `audio`: hash -> number of complete, wanted audio files (undefined: not checked).
 */
function classifyTorrents({ torrents = [], requests = [], audio = new Map(), finishLog = null, now = Date.now() } = {}) {
    const out = [];
    for (const t of torrents) {
        if (t.category !== 'music' || !isComplete(t) || tagsOf(t).includes(IMPORTED_TAG)) continue;
        const base = { hash: t.hash, name: t.name };
        const doneAt = (t.completion_on || 0) * 1000;
        if (doneAt > 0 && now - doneAt < FRESH_MS) {
            out.push(finding(1, 'fresh', { ...base, action: 'none', reason: 'finished less than an hour ago: left to the finish hook' }));
            continue;
        }
        const r = requestOf(t, requests);
        const audioFiles = audio.get(t.hash);
        const logged = finishLog && finishLog.byHash.get(String(t.hash).toLowerCase());
        if (logged) base.lastFinish = logged.last;
        if (r) base.requestId = r.id;
        if (r && r.winner && r.winner !== t.hash) {
            out.push(finding(1, 'lost-race', { ...base, action: 'delete torrent with files',
                reason: `request ${r.id} already won with ${r.winner.slice(0, 8)}: this deletion failed` }));
        } else if (audioFiles === 0) {
            out.push(finding(1, 'no-audio', { ...base, action: r ? 'fail request, delete torrent, search the next release' : 'report (no request)',
                reason: 'no audio file in it (a video, a booklet)' }));
        } else if (r && !r.winner) {
            out.push(finding(1, 'unclaimed', { ...base, action: 'hand to the finish hook',
                reason: `request ${r.id} (${r.status}) has no winner yet` }));
        } else if (r) {
            out.push(finding(1, 'winner-not-imported', { ...base, action: 'hand to the finish hook',
                reason: `won request ${r.id} but was never tagged ${IMPORTED_TAG}` }));
        } else {
            out.push(finding(1, 'hand-added', { ...base, action: 'import once through the finish hook (operator question 2)',
                reason: 'added outside a request, never imported' }));
        }
    }
    return out;
}

/** Part 1, request side: requests stuck downloading, completed requests whose winner is gone and was never imported. */
function classifyRequests({ requests = [], torrents = [], finishLog = { byHash: new Map(), firstLine: null, recordedSince: null }, now = Date.now() } = {}) {
    const out = [];
    const byHash = new Map(torrents.map(t => [t.hash, t]));
    for (const r of requests) {
        const base = { requestId: r.id, name: [r.artist, r.album || r.title].filter(Boolean).join(' - ') };
        if (r.status === 'downloading') {
            const mine = torrents.filter(t => tagsOf(t).includes(`vmreq-${r.id}`) || t.hash === r.hash);
            if (mine.some(isComplete)) continue;       // the poll settles it
            const started = Math.min(...[r.createdAt, ...(r.torrents || []).map(e => e.addedAt)]
                .map(d => Date.parse(d)).filter(Number.isFinite));
            if (!(now - started > STALLED_REQUEST_MS)) continue;
            const moving = mine.filter(t => !NOT_MOVING.test(t.state || '') || (t.dlspeed || 0) > 0);
            if (moving.length) continue;
            const states = mine.map(t => t.state).join(', ') || 'no torrent in qBittorrent';
            out.push(finding(1, 'stalled-request', { ...base, action: 'fail request',
                reason: `downloading for ${Math.round((now - started) / HOUR)} h, every release stalled (${states})` }));
        } else if (r.status === 'completed') {
            const winner = r.winner || r.hash;
            if (!winner || byHash.has(winner)) continue;
            const logged = finishLog.byHash.get(winner);
            if (logged && logged.imported) continue;
            const finishedAt = Date.parse(r.updatedAt);
            const recorded = finishLog.recordedSince !== null && finishedAt > finishLog.recordedSince;
            const evidence = logged ? `the finish hook's last word: ${logged.last}` : 'no line in the finish hook\'s log';
            if (recorded) {
                out.push(finding(1, 'winner-gone', { ...base, hash: winner, action: 'reopen request (queued)',
                    reason: `winner gone from qBittorrent, no import recorded (${evidence}); check the library before reopening` }));
            } else {
                // before finish-outcomes.jsonl, the request poll's imports left no trace: maybe imported, maybe not
                out.push(finding(1, 'winner-gone-unknown', { ...base, hash: winner, action: 'report',
                    reason: `winner gone from qBittorrent; import not recorded (${evidence}), check the library` }));
            }
        }
    }
    return out;
}

const norm = (p) => path.normalize(String(p || '')).replace(/[\\/]+$/, '').toLowerCase();

/** Every path a torrent (any category: the instance is shared) can own, in its save and its temp folder. */
function ownedPaths(torrents) {
    const owned = new Set();
    for (const t of torrents) {
        if (t.content_path) owned.add(norm(t.content_path));
        for (const dir of [t.save_path, t.download_path]) if (dir && t.name) owned.add(norm(path.join(dir, t.name)));
    }
    return [...owned];
}

function isOwned(entryPath, owned) {
    const e = norm(entryPath);
    return owned.some(p => p === e || p.startsWith(`${e}${path.sep}`) || e.startsWith(`${p}${path.sep}`));
}

/**
 * Part 2: entries of .incomplete / .downloads that no torrent owns.
 * `entries`: [{ path, name, isDir, newestMs, bytes, empty }] (newestMs: the newest file inside, or the entry's own time).
 */
function classifyFiles({ entries = [], torrents = [], now = Date.now() } = {}) {
    const out = [];
    const owned = ownedPaths(torrents);
    const hashes = new Set(torrents.map(t => String(t.hash).toLowerCase()));
    for (const e of entries) {
        const base = { path: e.path, bytes: e.bytes || 0 };
        const parts = /^\.([a-f0-9]{40}|[a-f0-9]{64})\.parts$/i.exec(e.name);
        if (parts) {
            if (!hashes.has(parts[1].toLowerCase())) out.push(finding(2, 'orphan-parts', { ...base, action: 'recycle', reason: `.parts of a torrent no longer in qBittorrent (${parts[1].slice(0, 8)})` }));
            continue;
        }
        if (isOwned(e.path, owned)) continue;
        if (e.isDir && e.empty) {
            out.push(finding(2, 'empty-folder', { ...base, action: 'remove', reason: 'empty folder, no torrent' }));
            continue;
        }
        const age = now - (e.newestMs || 0);
        if (age >= ORPHAN_AGE_MS) {
            out.push(finding(2, 'orphan', { ...base, action: 'recycle', reason: `no torrent owns it; untouched for ${Math.floor(age / HOUR)} h` }));
        } else {
            out.push(finding(2, 'orphan-too-new', { ...base, action: 'none', reason: `no torrent owns it, but touched ${Math.floor(age / HOUR)} h ago` }));
        }
    }
    return out;
}

/**
 * Part 2, the staging folder (G:\Music\.staging, operator Wed 09 Dec 2026): a torrent's songs are processed there and
 * moved into the library together, so an entry left an hour after it was last touched was never published (a crash or
 * a restart mid-import). Its songs are done, so it is reported, never recycled; an empty one is removed.
 * `entries` as in classifyFiles (one per staging folder, named after its torrent's hash, loose-* or extras-*).
 */
function classifyStaging({ entries = [], torrents = [], now = Date.now() } = {}) {
    const out = [];
    const hashes = new Set(torrents.map(t => String(t.hash).toLowerCase()));
    for (const e of entries) {
        const base = { path: e.path, bytes: e.bytes || 0 };
        if (e.isDir && e.empty) { out.push(finding(2, 'empty-folder', { ...base, action: 'remove', reason: 'empty staging folder' })); continue; }
        const age = now - (e.newestMs || 0);
        if (age < FRESH_MS) continue;                                   // still being processed
        const live = hashes.has(String(e.name).toLowerCase());
        out.push(finding(2, 'staging-leftover', { ...base, action: 'report',
            reason: `processed songs never moved into the library${live ? ' (its torrent is still in qBittorrent)' : ''}; untouched for ${Math.floor(age / HOUR)} h` }));
    }
    return out;
}

/**
 * Part 3: imported torrents whose extras are not in vault-raggae's song store yet (`items`: [{ torrent, missing }],
 * `missing` null when the gateway could not tell), and the files vault-raggae could not embed (GET /v1/songs/failures).
 */
function extrasFindings(items = []) {
    const out = [];
    for (const { torrent, missing } of items) {
        const base = { hash: torrent.hash, name: torrent.name };
        if (missing === null) out.push(finding(3, 'extras-unknown', { ...base, action: 'none', reason: 'vault-raggae could not say which extras are embedded' }));
        else if (missing.length) out.push(finding(3, 'extras-not-embedded', { ...base, missing, action: `post ${missing.length} extra(s) to /v1/songs/ingest again`, reason: `${missing.length} extra(s) not embedded; cleanup keeps the torrent meanwhile` }));
    }
    return out;
}

function failureFindings(rows = []) {
    return rows.map(r => finding(3, 'ingest-failure', { path: r.path, action: 'report', reason: `${r.kind} song not embedded (${r.at}): ${String(r.error || '').slice(0, 160)}` }));
}

/**
 * Counts per kind, and the kinds whose count grew two days in a row (`history`: earlier counts, oldest first).
 * `extra`: counts that are not findings (vault-raggae's backlog: songs not embedded, lyrics never looked up).
 */
function summarize(findings, history = [], extra = {}) {
    const counts = { ...extra };
    for (const f of findings) counts[f.kind] = (counts[f.kind] || 0) + 1;
    const growing = [];
    const [d2, d1] = history.slice(-2);
    if (d2 && d1) {
        for (const [kind, n] of Object.entries(counts)) {
            if ((d1[kind] || 0) > (d2[kind] || 0) && n > (d1[kind] || 0)) growing.push(kind);
        }
    }
    return { counts, growing };
}

module.exports = {
    parseFinishLog, requestOf, classifyTorrents, classifyRequests, classifyFiles, classifyStaging, extrasFindings, failureFindings, summarize,
    ownedPaths, isOwned,
    AUDIO, IMPORTED_TAG, STALLED_REQUEST_MS, ORPHAN_AGE_MS, FRESH_MS,
};
