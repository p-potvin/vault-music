const path = require('path');

/**
 * Songs moved or renamed in the library (a folder renamed in Explorer to fix a mistake): the shared settings keep
 * favorites by full path, so a rename would drop them. Two ways to find a song's new path:
 *  - between two scans of one run: a path that left and one that came, with the same file name, size and date;
 *  - after a restart (no earlier scan to compare): a favorite that no longer exists, and exactly one song with its
 *    file name whose artist or album folder still has the old name (renaming one of the two, not both at once).
 * Only unique matches move: two candidates and the favorite is left as it is.
 */
const fold = (p) => String(p || '').replace(/\//g, '\\').toLowerCase();

function detectMoves(oldTracks, newTracks) {
    const moves = new Map();
    if (!Array.isArray(oldTracks) || !oldTracks.length) return moves;
    const nowThere = new Set(newTracks.map(t => fold(t.filePath)));
    const wasThere = new Set(oldTracks.map(t => fold(t.filePath)));
    const key = (t) => `${String(t.fileName || path.win32.basename(t.filePath)).toLowerCase()}|${t.fileSize}|${new Date(t.lastModified).getTime()}`;
    const gone = new Map();
    for (const t of oldTracks) {
        if (nowThere.has(fold(t.filePath))) continue;
        const k = key(t);
        gone.set(k, gone.has(k) ? null : t);
    }
    const came = new Map();
    for (const t of newTracks) {
        if (wasThere.has(fold(t.filePath))) continue;
        const k = key(t);
        came.set(k, came.has(k) ? null : t);
    }
    for (const [k, from] of gone) {
        const to = came.get(k);
        if (from && to) moves.set(fold(from.filePath), to.filePath);
    }
    return moves;
}

/** The two folders above a file: [album folder, artist folder], folded. */
const parents = (p) => {
    const parts = fold(p).split('\\');
    return [parts[parts.length - 2], parts[parts.length - 3]];
};

/**
 * favorites (paths) -> { favorites, changed }: each one missing from the library moved to its new path, when known.
 */
function followPaths(favorites, tracks, moves = new Map()) {
    if (!Array.isArray(favorites) || !favorites.length) return { favorites, changed: 0 };
    const have = new Map(tracks.filter(t => t.filePath).map(t => [fold(t.filePath), t.filePath]));
    let byName = null;
    const out = [];
    const seen = new Set();
    let changed = 0;
    for (const fav of favorites) {
        let next = fav;
        if (typeof fav === 'string' && !have.has(fold(fav))) {
            let to = moves.get(fold(fav)) || null;
            if (!to) {
                if (!byName) {
                    byName = new Map();
                    for (const t of tracks) {
                        if (!t.filePath) continue;
                        const n = path.win32.basename(fold(t.filePath));
                        if (!byName.has(n)) byName.set(n, []);
                        byName.get(n).push(t.filePath);
                    }
                }
                const [album, artist] = parents(fav);
                const hits = (byName.get(path.win32.basename(fold(fav))) || []).filter((p) => {
                    const [a, b] = parents(p);
                    return a === album || b === artist;
                });
                if (hits.length === 1) to = hits[0];
            }
            if (to) { next = to; changed++; }
        }
        const k = typeof next === 'string' ? fold(next) : next;
        if (seen.has(k)) continue;   // moved onto a song already a favorite: once is enough
        seen.add(k);
        out.push(next);
    }
    return { favorites: out, changed };
}

module.exports = { detectMoves, followPaths };
