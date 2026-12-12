/**
 * What the Music Triage does with each finding when run with --apply (docs/PLAN-20261203-PIPELINE-TRIAGE.md;
 * operator, Sat 05 Dec 2026: recycle bin for orphans, torrents added by other means imported, covers embedded and
 * written beside the songs). The daily runnable stays a dry run until the operator says go.
 *
 * Request changes go through the server (POST /api/v1/requests/:id/triage), never by writing data/requests.json: the
 * server holds the store in memory and would overwrite the file.
 */

const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const config = require('../config');

/** Sends a file or folder to the Windows recycle bin (the path passed by environment, never through the command). */
function recycle(target) {
    const script = [
        'Add-Type -AssemblyName Microsoft.VisualBasic',
        '$p = $env:VM_RECYCLE_PATH',
        // one statement: `if` and its `elseif` cannot be split by `;`
        "if (Test-Path -LiteralPath $p -PathType Container) { [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($p, 'OnlyErrorDialogs', 'SendToRecycleBin') } "
            + "elseif (Test-Path -LiteralPath $p) { [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($p, 'OnlyErrorDialogs', 'SendToRecycleBin') }",
    ].join('; ');
    return new Promise((resolve, reject) => {
        execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script],
            { env: { ...process.env, VM_RECYCLE_PATH: target }, windowsHide: true, timeout: 10 * 60 * 1000 },
            (err, _out, stderr) => (err ? reject(new Error(String(stderr || err.message).trim().slice(0, 200))) : resolve()));
    });
}

class TriageActions {
    constructor({ qbit, covers = null, tagEditor = null, server = `http://127.0.0.1:${config.PORT}`, fetchImpl = globalThis.fetch, recycleImpl = recycle } = {}) {
        this.qbit = qbit;
        this.covers = covers;
        this.tagEditor = tagEditor;            // TagEditor: retitles YouTube downloads (Part 6)
        this.server = server.replace(/\/$/, '');
        this.fetch = fetchImpl;
        this.recycle = recycleImpl;
    }

    async _post(url, body, timeoutMs = 60000) {
        const r = await this.fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(timeoutMs),
        });
        const text = await r.text();
        if (!r.ok) throw new Error(`${url.replace(/^https?:\/\/[^/]+/, '')}: HTTP ${r.status} ${text.slice(0, 160)}`);
        try { return JSON.parse(text); } catch (_) { return text; }
    }

    _request(id, action, reason, hash = null) {
        return this._post(`${this.server}/api/v1/requests/${encodeURIComponent(id)}/triage`, { action, reason, hash });
    }

    /** Carries out one finding; returns a short description of what was done, or null when it has no action. */
    async apply(f) {
        switch (f.kind) {
            case 'unclaimed':
            case 'winner-not-imported':
            case 'hand-added': {
                const out = await this._post(`${this.server}/api/v1/downloads/finished`, { hash: f.hash }, 30 * 60 * 1000);
                if (out.skipped) return `finish hook skipped it: ${out.skipped}`;
                const i = out.imported || {};
                return `imported ${i.scanned || 0} file(s), ${i.errors || 0} error(s)`;
            }
            case 'lost-race':
                await this.qbit.remove([f.hash], { deleteFiles: true });
                return 'deleted with its files';
            case 'no-audio':
                if (!f.requestId) return null;                    // added by hand: reported only
                await this._request(f.requestId, 'reject', f.reason, f.hash);
                return 'deleted, release kept out, request searched again';
            case 'stalled-request':
                await this._request(f.requestId, 'fail', f.reason);
                return 'request failed';
            case 'winner-gone':
                await this._request(f.requestId, 'requeue', f.reason);
                return 'request queued again';
            case 'orphan':
            case 'orphan-parts':
                await this.recycle(f.path);
                return 'sent to the recycle bin';
            case 'empty-folder':
                fs.rmdirSync(f.path);
                return 'removed';
            case 'extras-not-embedded': {
                const out = await this._post(`${config.RAGGAE_URL}/v1/songs/ingest`, { extras: f.missing });
                return `posted again (${out.accepted || 0} accepted)`;
            }
            case 'cover-not-embedded':
            case 'cover-kept':
            case 'cover-file-missing': {
                if (!this.covers) return null;
                const res = await this.covers.apply(f);
                if (res.errors.length) throw new Error(`${res.done} done, ${res.errors.length} failed: ${res.errors[0]}`);
                return `${res.done} file(s) written`;
            }
            case 'tag-youtube-title':
                return this._retitle(f);
            default:
                return null;                                      // fresh, *-unknown, cover-miss, ...: reported only
        }
    }
}

/**
 * A YouTube download's own title (docs/PLAN-20261206-SONG-VERSIONS.md, step 5): written into the file's title tag
 * (stream copy, the file keeps its modification time) and its album.json entry. The file name stays as it is.
 */
TriageActions.prototype._retitle = async function _retitle(f) {
    if (!this.tagEditor || !f.title) return null;
    await this.tagEditor.write(f.path, { tags: { title: f.title } });
    const json = path.join(f.dir || path.dirname(f.path), 'album.json');
    try {
        const data = JSON.parse(fs.readFileSync(json, 'utf8'));
        const name = String(f.file || path.basename(f.path)).toLowerCase();
        const t = (data.tracks || []).find(x => String(x.file || '').toLowerCase() === name);
        if (t && t.title !== f.title) {
            t.title = f.title;
            fs.writeFileSync(json, JSON.stringify(data, null, 2));
            return `title "${f.title}" written (tag and album.json)`;
        }
    } catch (_) { /* no readable album.json: the tag is enough */ }
    return `title "${f.title}" written (tag)`;
};

module.exports = { TriageActions, recycle };
