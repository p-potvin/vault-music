/**
 * Manual Reviews (docs/PLAN-20261206-SONG-VERSIONS.md, to-do 8): the findings the triage and the version fixes leave to
 * a person, from their last reports (data/triage/<day>.json and versions.json), with what was said of each one kept in
 * data/reviews.json. Nothing here touches a song: fixes are made in Song Info, Catalog Matching or the scripts.
 *
 * A finding is known by its kind, path and reason: once reviewed it stays out of the list until something about it
 * changes.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const KINDS = {
    'manual-answer': 'Your answers, to be applied',
    'tag-mismatch': 'Tags differ from the match',
    'tag-recording-unknown': 'Match no longer on MusicBrainz',
    'live-own': 'Live versions of your songs',
    'live-version': 'Live, matched to a studio recording',
    clip: 'Clips and previews',
    'whole-album-file': 'Whole albums or mixes in one file',
    'other-version': 'Another version than the match',
    'single-recording': 'Another recording fits better',
    'folder-release': 'Another edition fits the folder',
    'folder-no-release': 'No edition fits the folder',
    duplicate: 'Second copies',
    'shared-recording': 'Two songs on one match',
};
const STATES = new Set(['done', 'wrong', 'open']);
const readJson = (p) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (_) { return null; } };
const idOf = (f) => crypto.createHash('sha1').update(`${f.kind}|${String(f.path).toLowerCase()}|${f.reason}`).digest('hex').slice(0, 16);

class Reviews {
    constructor({ reportDir, marksPath }) {
        this.reportDir = reportDir;
        this.marksPath = marksPath;
        this.cached = null;
    }

    _reports() {
        let days = [];
        try { days = fs.readdirSync(this.reportDir).filter(n => /^\d{4}-\d\d-\d\d\.json$/.test(n)).sort(); } catch (_) { /* no triage here */ }
        return [days.length && path.join(this.reportDir, days[days.length - 1]), path.join(this.reportDir, 'versions.json')].filter(p => p && fs.existsSync(p));
    }

    /** Every finding for a person, once; the reports (~1 MB) are read again only when they change. */
    findings() {
        const files = this._reports();
        const key = files.map(f => `${f}:${fs.statSync(f).mtimeMs}`).join('|');
        if (this.cached && this.cached.key === key) return this.cached.list;
        const all = files.flatMap(f => ((readJson(f) || {}).findings || [])).filter(f => KINDS[f.kind] && f.path && !f.result);
        // the version fixes say more about a wrong length than the triage's "duration differs"
        const covered = new Set();
        for (const f of all) {
            if (!f.kind.startsWith('tag-')) covered.add(String(f.path).toLowerCase());
            for (const t of (f.kind === 'folder-release' && f.tracks) || []) covered.add(path.join(f.dir, t.file).toLowerCase());
        }
        const list = all.filter(f => !(f.kind === 'tag-mismatch' && /^duration [^;]*$/.test(f.reason) && covered.has(String(f.path).toLowerCase())))
            .map(f => ({ id: idOf(f), kind: f.kind, path: f.path, reason: f.reason, recordingMbid: f.recordingMbid || null,
                ...(f.keep ? { keep: f.keep } : {}), ...(f.tracks ? { suggested: f.tracks.slice(0, 40).map(t => ({ file: t.file, title: t.title, recordingMbid: t.to })) } : {}) }));
        this.cached = { key, list };
        return list;
    }

    marks() { return readJson(this.marksPath) || {}; }

    list({ kind = null, state = 'open', limit = 50, offset = 0 } = {}) {
        const marks = this.marks();
        const stateOf = (f) => (marks[f.id] ? marks[f.id].state : 'open');
        const inState = this.findings().filter(f => stateOf(f) === state);
        const kinds = Object.keys(KINDS).map(k => ({ kind: k, label: KINDS[k], count: inState.filter(f => f.kind === k).length })).filter(k => k.count);
        const items = kind ? inState.filter(f => f.kind === kind) : inState;
        return { kinds, total: items.length, items: items.slice(offset, offset + limit).map(f => ({ ...f, state })) };
    }

    /** What the person said of these findings; `open` takes it back. */
    mark(ids, state) {
        if (!STATES.has(state)) throw new Error('state: done, wrong or open');
        const known = new Map(this.findings().map(f => [f.id, f]));
        const marks = this.marks();
        let n = 0;
        for (const id of ids) {
            const f = known.get(id);
            if (!f) continue;
            if (state === 'open') delete marks[id];
            else marks[id] = { state, at: new Date().toISOString(), kind: f.kind, path: f.path };
            n += 1;
        }
        fs.mkdirSync(path.dirname(this.marksPath), { recursive: true });
        const tmp = `${this.marksPath}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify(marks, null, 1));
        fs.renameSync(tmp, this.marksPath);
        return n;
    }
}

module.exports = { Reviews, KINDS };
