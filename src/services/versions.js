/**
 * Which version of a song a release or a file name says it is (docs/PLAN-20261206-SONG-VERSIONS.md, step 1).
 *
 * The operator, Sun 06 Dec 2026: live versions are a real problem, clean versions are worse ("borderline
 * unlistenable"). A request never takes a release named live or clean unless the request itself says it, and a
 * release that says explicit ranks above an otherwise equal one.
 *
 * Words are matched whole on the shared name key (names.js: brackets, dashes and dots are spaces), so "uncensored" is
 * not "censored", "Alive" is not "live" and "Concerto" is not "concert".
 */

const { nameKey } = require('./names');

const LIVE = ['live', 'concert', 'unplugged', 'bootleg', 'session', 'sessions'];     // "live at / in", "in concert" too
const CLEAN = ['clean', 'edited', 'censored', 'radio edit', 'clean version'];
// "dirty" alone names too much ("Dirty South", "Dirty Harry", "Dirty Projectors"): only "dirty version" counts
const EXPLICIT = ['explicit', 'uncensored', 'dirty version'];

const padded = (text) => ` ${nameKey(text)} `;
const says = (text, words) => words.some(w => text.includes(` ${w} `));

/**
 * 'live' or 'clean' when the name says that version and the request (`wanted`: its artist and title or album) does
 * not; null otherwise. "Clean Bandit", "Come Clean", "Live Forever" or a requested live album keep their releases.
 */
function unwantedVersion(name, wanted = '') {
    const n = padded(name);
    const w = padded(wanted);
    const hit = (words) => words.some(x => n.includes(` ${x} `) && !w.includes(` ${x} `));
    if (hit(LIVE)) return 'live';
    if (hit(CLEAN)) return 'clean';
    return null;
}

/** Whether the name says it is the explicit version ("Explicit", "Uncensored", "Dirty Version"). */
function isExplicit(name) {
    return says(padded(name), EXPLICIT);
}

/**
 * The files of a torrent worth keeping for a request: the ones that do not say live or clean when at least one other
 * does not either ("Song (Clean).mp3" beside "Song (Explicit).mp3" or "Song.mp3"). When every file says it, all are
 * kept: the request still gets its song. `nameOf` gives the name to read (default: the item itself).
 */
function preferWantedFiles(files, wanted = '', nameOf = (f) => f) {
    const good = files.filter(f => !unwantedVersion(nameOf(f), wanted));
    return good.length ? good : files;
}

module.exports = { unwantedVersion, isExplicit, preferWantedFiles, LIVE, CLEAN, EXPLICIT };
