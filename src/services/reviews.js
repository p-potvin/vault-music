/**
 * Manual Reviews (docs/PLAN-20261206-SONG-VERSIONS.md, to-do 8): the findings the triage and the version fixes leave to
 * a person, from their last reports (data/triage/<day>.json and versions.json), with what was answered kept in
 * data/reviews.json. Nothing here touches a song, and nothing reads the answers yet (michael, Sun 27 Dec 2026: a trial of
 * the review system first).
 *
 * A finding is known by its kind, path and reason: once answered it stays out of the list until something about it
 * changes. Each kind has its own answers (KINDS): "Right" and "Wrong" meant other things from one kind to the next.
 *
 * Beside the reports: songs that are in one album twice today (app-library.js `twice`), so that what an album page leaves
 * out can be reviewed at once, whatever the day of the last report.
 *
 * What is asked: the user's own songs only (app-library.js: songs fetched for the Taste pages are not), files that are
 * still there, and one question a song about its match (`onceEach`).
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { norm } = require('../../desktop/src/library');

const FIX = (says) => ({ key: 'fix', label: 'Fix', says });
const KEEP = (says) => ({ key: 'keep', label: 'Keep', says });
const REPLACE = (says) => ({ key: 'replace', label: 'Replace', says });
/**
 * label, about (what is shown), answers. `on: 'path' | 'keep'`: the button stands beside that file (the one the finding
 * is about, or the other one). Every answer but `keep` changes something, once answers are acted on.
 */
const KINDS = {
    'manual-answer': { label: 'Your answers, to be applied', about: 'Songs you named yourself on 6 December, with the entry found for them.',
        answers: [FIX('link the song to the suggested entry'), KEEP('leave the match as it is')] },
    'live-own': { label: 'Live versions of your songs', about: 'Live versions among your own songs, where you may want the studio version.',
        answers: [REPLACE('get the studio version instead'), KEEP('you want this live version')] },
    'live-version': { label: 'Live, matched to a studio recording', about: 'The song is live and says so, but its MusicBrainz entry is another recording, usually the studio one.',
        answers: [FIX('find the entry of the live recording'), KEEP('leave the match as it is')] },
    clip: { label: 'Clips and previews', about: 'The file is much shorter than the song it is matched to.',
        answers: [REPLACE('get the whole song'), KEEP('it really is that short')] },
    'whole-album-file': { label: 'Whole albums or mixes in one file', about: 'The file is much longer than the song it is matched to.',
        answers: [REPLACE('get the song by itself'), KEEP('the file is fine')] },
    duplicate: { label: 'Second copies', about: 'Two files of what looks like the same song. Listen to both: the second starts where the first one is.',
        answers: [{ key: 'remove-keep', on: 'path', label: 'Keep this one', says: 'the other one goes' }, { key: 'remove-path', on: 'path', label: 'Remove', says: 'this one goes' },
            { key: 'remove-path', on: 'keep', label: 'Keep this one', says: 'the other one goes' }, { key: 'remove-keep', on: 'keep', label: 'Remove', says: 'this one goes' },
            { key: 'keep', label: 'Keep both', says: 'they are not the same, or you want both' }] },
    'shared-recording': { label: 'Two songs on one match', about: 'Two different files are matched to one MusicBrainz entry, so one is matched wrong, or they are two copies. Listen to both.',
        answers: [{ key: 'fix-path', on: 'path', label: 'Fix this one', says: 'it is another song than the entry' }, { key: 'remove-path', on: 'path', label: 'Remove', says: 'it is a second copy, this one goes' },
            { key: 'fix-keep', on: 'keep', label: 'Fix this one', says: 'it is another song than the entry' }, { key: 'remove-keep', on: 'keep', label: 'Remove', says: 'it is a second copy, this one goes' },
            { key: 'fix-both', label: 'Fix both', says: 'neither is the entry\'s song' }, { key: 'keep', label: 'Keep both', says: 'leave both as they are' }] },
    'folder-release': { label: 'Another edition fits the folder', about: 'The songs of this folder fit another album entry better than the one it is matched to.',
        answers: [FIX('use the suggested album'), KEEP('leave the album as it is')] },
    'folder-no-release': { label: 'No edition fits the folder', about: 'The songs of this folder do not fit the album it is matched to, and no better one was found.',
        answers: [FIX('the album is wrong: look for the right one'), KEEP('leave the album as it is')] },
    'single-recording': { label: 'Another recording fits better', about: 'The file has another length than its match, and the same artist has an entry of that title and length.',
        answers: [FIX('use the suggested entry'), KEEP('leave the match as it is')] },
    'other-version': { label: 'Another version than the match', about: 'The file has another length than its match, and no better entry was found.',
        answers: [FIX('look for the version this file is'), KEEP('leave the match as it is')] },
    'tag-mismatch': { label: 'Tags differ from the match', about: 'The tags are the title and artist written inside the file. They do not say the same as its MusicBrainz entry.',
        answers: [FIX('it is another song: look for the right entry'), KEEP('it is the same song, written differently')] },
    'tag-recording-unknown': { label: 'Match no longer on MusicBrainz', about: 'The entry this song was matched to does not exist any more.',
        answers: [FIX('look for the right entry'), KEEP('leave it as it is')] },
};
const STATES = ['open', 'change', 'keep'];
const answersOf = (kind) => new Set(KINDS[kind].answers.map(a => a.key));
/**
 * What the first marks (24 to 27 Dec 2026: `done` for Right, `wrong` for Wrong) say in the new words, where that is clear.
 * The others are asked again with the old mark beside them (`was`).
 */
function fromMark(f, state) {
    if (f.kind === 'clip') return state === 'done' ? 'keep' : 'replace';
    if (f.kind === 'folder-release' || f.kind === 'manual-answer') return state === 'done' ? 'fix' : 'keep';
    // "its studio version is wanted": Right
    if (f.kind === 'live-own' && state === 'done' && /is wanted$/.test(f.reason)) return 'replace';
    return null;
}

const readJson = (p) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (_) { return null; } };
const idOf = (f) => crypto.createHash('sha1').update(`${f.kind}|${String(f.path).toLowerCase()}|${f.reason}`).digest('hex').slice(0, 16);

// kinds that ask whether a song's match is right, the one that says most first
const ABOUT_MATCH = ['manual-answer', 'live-own', 'live-version', 'clip', 'whole-album-file', 'single-recording', 'shared-recording', 'other-version', 'tag-recording-unknown', 'tag-mismatch'];
// asked of the folder when the whole folder is off: its songs are listed there
const WITH_FOLDER = new Set(['live-version', 'shared-recording', 'single-recording', 'other-version', 'tag-mismatch']);
// about two files, or whether the file itself is the one wanted: asked beside another kind
const BESIDE = new Set(['shared-recording', 'live-own']);

/** One question a song about its match: a folder that is off speaks for its songs, else the kind that says most. */
function onceEach(list) {
    const folders = new Set(list.filter(f => f.kind.startsWith('folder-')).map(f => norm(f.path)));
    const best = new Map();
    for (const f of list) {
        const rank = ABOUT_MATCH.indexOf(f.kind);
        if (rank < 0 || (WITH_FOLDER.has(f.kind) && folders.has(norm(path.win32.dirname(f.path))))) continue;
        const k = norm(f.path);
        if (!best.has(k) || rank < best.get(k)) best.set(k, rank);
    }
    return list.filter((f) => {
        const rank = ABOUT_MATCH.indexOf(f.kind);
        if (rank < 0) return true;
        if (WITH_FOLDER.has(f.kind) && folders.has(norm(path.win32.dirname(f.path)))) return false;
        if (best.get(norm(f.path)) === rank) return true;
        return BESIDE.has(f.kind);
    });
}

class Reviews {
    /** `details` (review-details.js): what a page of findings is shown with; without it the findings are bare. */
    constructor({ reportDir, marksPath, details = null }) {
        Object.assign(this, { reportDir, marksPath, details });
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
        const list = files.flatMap(f => ((readJson(f) || {}).findings || [])).filter(f => KINDS[f.kind] && f.path && !f.result).map(f => ({ ...f, id: idOf(f) }));
        this.cached = { key, list };
        return list;
    }

    /** The copies in the library now that no report asks about. */
    _now(library) {
        const pair = (a, b) => [norm(a), norm(b)].sort().join('|');
        const asked = new Set(this.findings().filter(f => f.kind === 'duplicate' && f.keep).map(f => pair(f.path, f.keep)));
        return (library.twice || []).flatMap(([keep, ...rest]) => rest.filter(t => !asked.has(pair(t.filePath, keep.filePath)))
            .map(t => ({ kind: 'duplicate', path: t.filePath, keep: keep.filePath, reason: 'a second copy in the same album', recordingMbid: t.recordingMbid || null })))
            .map(f => ({ ...f, id: idOf(f) }));
    }

    /** What was said of two copies: "path|keep" -> the answer. */
    pairs() {
        const out = new Map();
        for (const m of Object.values(this.marks())) if (m.kind === 'duplicate' && m.keep && m.answer) out.set(`${norm(m.path)}|${norm(m.keep)}`, m.answer);
        return out;
    }

    marks() { return readJson(this.marksPath) || {}; }

    /** { answer, was }: what was said of a finding, and the first mark when it could not be carried over. */
    _said(f, marks) {
        const m = marks[f.id];
        if (!m) return { answer: null, was: null };
        const was = m.state === 'done' ? 'Right' : m.state === 'wrong' ? 'Wrong' : null;
        if ('answer' in m) return { answer: answersOf(f.kind).has(m.answer) ? m.answer : null, was };
        const answer = was ? fromMark(f, m.state) : null;
        return { answer, was: answer ? null : was };
    }

    /**
     * What is asked of this user. `library` (app-library.js `forReviews`): { byPath, byDir, mine }; without it, everything
     * in the reports. `left`: the findings left out because their songs are not the user's.
     */
    asked(library = null) {
        if (!library) return { list: onceEach(this.findings()), left: 0 };
        const left = [];
        const list = [...this.findings(), ...this._now(library)].filter((f) => {
            const at = library.byPath.get(norm(f.path));
            const other = f.keep && library.byPath.get(norm(f.keep));
            const songs = f.kind.startsWith('folder-') ? library.byDir.get(norm(f.path)) || [] : f.keep ? (at && other ? [at, other] : []) : at ? [at] : [];
            if (!songs.length) return false;                        // gone or moved since the report
            if (songs.some(t => library.mine.has(t.id))) return true;
            left.push(f);
            return false;
        });
        return { list: onceEach(list), left: onceEach(left).length };
    }

    /** `songs`: only the findings about these songs (ids). */
    async list({ kind = null, state = 'open', limit = 50, offset = 0, songs = null } = {}, library = null) {
        const marks = this.marks();
        const { list, left } = this.asked(library);
        const about = (p) => { const t = p && library.byPath.get(norm(p)); return Boolean(t && songs.has(t.id)); };
        const all = (songs && library ? list.filter(f => about(f.path) || about(f.keep)) : list).map(f => ({ f, ...this._said(f, marks) }));
        const stateOf = (x) => (!x.answer ? 'open' : x.answer === 'keep' ? 'keep' : 'change');
        const inState = all.filter(x => stateOf(x) === state);
        const count = (k, l) => l.filter(x => x.f.kind === k).length;
        const kinds = Object.keys(KINDS).map(k => ({ kind: k, ...KINDS[k], count: count(k, inState) })).filter(k => k.count);
        const items = kind ? inState.filter(x => x.f.kind === kind) : Object.keys(KINDS).flatMap(k => inState.filter(x => x.f.kind === k));
        const page = items.slice(offset, offset + limit);
        const shown = this.details ? await this.details.of(page.map(x => x.f), library) : page.map(() => ({}));
        return { kinds, states: Object.fromEntries(STATES.map(s => [s, all.filter(x => stateOf(x) === s).length])), left, total: items.length,
            items: page.map(({ f, answer, was }, i) => ({ id: f.id, kind: f.kind, path: f.path, reason: f.reason, state, answer, was, ...shown[i] })) };
    }

    /** What the person answered to these findings; null takes it back. Throws when a kind has no such answer. */
    mark(ids, answer, library = null) {
        const known = new Map([...this.findings(), ...(library ? this._now(library) : [])].map(f => [f.id, f]));
        const found = [...new Set(ids)].map(id => known.get(id)).filter(Boolean);
        for (const f of found) if (answer !== null && !answersOf(f.kind).has(answer)) throw new Error(`answer: one of ${[...answersOf(f.kind)].join(', ')}, or null`);
        const marks = this.marks();
        for (const f of found) {
            const { state } = marks[f.id] || {};                    // the first mark stays beside the answer
            if (answer === null && !state) delete marks[f.id];
            else marks[f.id] = { ...(state ? { state } : {}), answer, at: new Date().toISOString(), kind: f.kind, path: f.path, ...(f.keep ? { keep: f.keep } : {}) };
        }
        fs.mkdirSync(path.dirname(this.marksPath), { recursive: true });
        const tmp = `${this.marksPath}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify(marks, null, 1));
        fs.renameSync(tmp, this.marksPath);
        return found.length;
    }
}

module.exports = { Reviews, KINDS, STATES, onceEach };
