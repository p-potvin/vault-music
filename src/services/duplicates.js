/**
 * Songs that are in the library twice (michael, 18 Dec 2026: "keys songs on title + artist or title + album"). Lists
 * them, changes nothing: the Downloads tab removes a copy only when it is clicked, one at a time, to the recycle bin.
 *
 * Two songs under one key are copies only when version-fixes.js says they are the same song (title, length, the
 * version words in the file names), and neither is live, clean, a remix… while the other is not. Lengths further than
 * GAP_S apart are two versions.
 */

const path = require('path');
const { sameSong, isLive } = require('./version-fixes');
const { norm } = require('./tag-check-service');
const { nameKey, primaryArtist } = require('./names');

const GAP_S = 5;
const WORDS = /\b(live|unplugged|session|clean|censored|edited|explicit|dirty|remix|mix|edit|acoustic|instrumental|karaoke|demo|extended|acapella|a cappella|sped up|slowed|nightcore|reprise|remaster(?:ed)?|anniversary)\b/g;
const words = (s) => [...new Set(`${s.title} ${path.basename(s.filePath)}`.toLowerCase().replace(/_/g, ' ').match(WORDS) || [])].sort().join();
const liveAlbum = (s) => isLive(s.title, s.album) || isLive(s.title, path.basename(path.dirname(s.filePath)));
const asSong = (s) => ({ path: s.filePath, tags: { title: s.title, artist: s.artist, duration: s.duration } });

function copies(a, b) {
    return a.duration != null && b.duration != null && Math.abs(a.duration - b.duration) <= GAP_S
        && words(a) === words(b) && liveAlbum(a) === liveAlbum(b) && sameSong(asSong(a), asSong(b));
}

/** Groups of copies, each with the one to keep first: [{ title, artist, songs: [{ id, path, album, duration, size, … }] }]. */
function findDuplicates(tracks) {
    const songs = tracks.filter(t => t.filePath && !t.remote && t.title);
    const by = new Map();
    const add = (k, s) => { if (!by.has(k)) by.set(k, []); by.get(k).push(s); };
    for (const s of songs) {
        const title = norm(s.title);
        if (!title) continue;
        const artist = nameKey(primaryArtist(s.artist));
        if (artist && artist !== 'unknown artist') add(`a|${title}|${artist}`, s);
        const album = nameKey(s.album);
        if (album && album !== 'unknown album') add(`b|${title}|${album}`, s);
    }
    // a song can be a copy by its artist and another by its album: one group of all of them
    const group = new Map();
    for (const list of by.values()) {
        for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
            const [a, b] = [list[i], list[j]];
            if (group.has(a) && group.get(a) === group.get(b)) continue;
            if (!copies(a, b)) continue;
            const ga = group.get(a) || new Set([a]), gb = group.get(b) || new Set([b]);
            for (const s of gb) ga.add(s);
            for (const s of ga) group.set(s, ga);
        }
    }
    // kept first: one asked for, on an album, with its artist, the bigger file
    const score = (s) => [s.origin && s.origin !== 'user_requested' ? 0 : 1, nameKey(s.album) && nameKey(s.album) !== 'unknown album' ? 1 : 0,
        /^unknown artist$/i.test(s.artist || '') ? 0 : 1, s.fileSize || 0];
    const better = (a, b) => { const x = score(a), y = score(b); for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return y[i] - x[i]; return a.filePath.localeCompare(b.filePath); };
    return [...new Set(group.values())].map(g => [...g].sort(better)).map(g => ({ title: g[0].title, artist: g[0].artist,
        songs: g.map(s => ({ id: s.id, path: s.filePath, title: s.title, artist: s.artist, album: s.album, duration: s.duration, size: s.fileSize, origin: s.origin })) }))
        .sort((a, b) => String(a.artist).localeCompare(String(b.artist)) || String(a.title).localeCompare(String(b.title)));
}

module.exports = { findDuplicates, copies };
