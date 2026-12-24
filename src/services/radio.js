/**
 * Radio: the songs that follow one song (GET /api/v1/radio/:vwId). The library songs nearest it in sound
 * (vault-raggae /v1/songs/{vw_id}/similar, stored CLaMP 3 vectors, no model start), nudged by the taste profile
 * (/v1/taste/default/score, its anti-taste included), without what was turned down (taste-marks.js: Not for me, and
 * recent skips in generated content), podcasts, second copies of a song, or more than PER_ARTIST songs by an artist.
 *
 * The sound leads: TASTE_WEIGHT keeps the profile to a nudge, so a radio from an unusual song stays near that song.
 * Without the profile or the marks (gateway busy, another device's library) it is the plain neighbour list.
 */
const { nameKey, primaryArtist } = require('./names');
const { isPodcast } = require('./song-kind');

const POOL = 200;              // neighbours read; the rules below leave fewer
const PER_ARTIST = 3;
const TASTE_WEIGHT = 0.25;     // neighbours' cosines sit ~0.5-0.7, taste scores ~-0.4..0.8
const ANTI_WEIGHT = 0.6;       // between Discover (0.25) and For You (1.0): asked for, but chosen by us

/** What a path says of its song when the library has no entry for it: G:\Music\<artist>\<album>\<nn title>.m4a */
function fromPath(p) {
    const parts = String(p || '').split(/[\\/]/);
    const file = (parts.pop() || '').replace(/\.[^.]+$/, '');
    return { title: file.replace(/^[\d\s.\-_]+/, '') || file, artist: parts.length > 1 ? parts[parts.length - 2] : '' };
}

/**
 * `hits`: [{ vw_id, path, score }] nearest first; `songOf(hit)`: { artist, title, album, albumArtist, kind } or null;
 * `taste`: Map vw_id -> score; `hides(song)`: turned down. Returns { tracks: [{ vw_id, score, sound }], left_out }.
 */
function rank({ hits, seed = null, songOf = () => null, taste = new Map(), hides = () => false, skipped = new Set(), k = 50 }) {
    const left = { not_for_me: 0, skipped: 0, podcast: 0, copies: 0, artist: 0 };
    const key = (s) => `${nameKey(primaryArtist(s.artist))}|${nameKey(s.title)}`;
    const scored = hits.filter(h => h && h.vw_id)
        .map(h => ({ h, song: { ...(songOf(h) || fromPath(h.path)), vw_id: h.vw_id }, score: h.score + TASTE_WEIGHT * (taste.get(h.vw_id) || 0) }))
        .sort((a, b) => b.score - a.score);
    const seen = new Set(seed ? [key(seed)] : []);
    const per = new Map();
    const kept = [];
    for (const x of scored) {
        if (hides(x.song)) { left.not_for_me++; continue; }
        if (skipped.has(x.h.vw_id)) { left.skipped++; continue; }
        if (isPodcast(x.song)) { left.podcast++; continue; }
        const id = key(x.song);
        if (seen.has(id)) { left.copies++; continue; }
        const artist = nameKey(primaryArtist(x.song.artist));
        if (artist && (per.get(artist) || 0) >= PER_ARTIST) { left.artist++; continue; }
        seen.add(id);
        per.set(artist, (per.get(artist) || 0) + 1);
        kept.push({ artist, out: { vw_id: x.h.vw_id, score: Math.round(x.score * 1e4) / 1e4, sound: x.h.score } });
        if (kept.length >= k) break;
    }
    // no two songs in a row by one artist while another is left (the best of the others comes forward)
    const tracks = [];
    let last = seed ? nameKey(primaryArtist(seed.artist)) : null;
    while (kept.length) {
        const i = Math.max(0, kept.findIndex(x => !x.artist || x.artist !== last));
        const [x] = kept.splice(i, 1);
        last = x.artist;
        tracks.push(x.out);
    }
    return { tracks, left_out: left };
}

class Radio {
    constructor({ fetchImpl = globalThis.fetch, raggaeUrl, marks = null, libraryService = null, remote = false } = {}) {
        Object.assign(this, { fetch: fetchImpl, raggaeUrl, marks, library: libraryService, remote });
    }

    async _json(path, { body = null, timeout = 30000 } = {}) {
        const r = await this.fetch(`${this.raggaeUrl}${path}`, {
            method: body ? 'POST' : 'GET',
            headers: { 'Content-Type': 'application/json', 'X-Raggae-Project': 'vault-music' },
            ...(body ? { body: JSON.stringify(body) } : {}),
            signal: AbortSignal.timeout(timeout),
        });
        const out = await r.json().catch(() => ({}));
        if (!r.ok) throw Object.assign(new Error(out.detail || `vault-raggae answered ${r.status}`), { status: r.status });
        return out;
    }

    /** vault-raggae's hits carry paths; the library's own tags are better than a file name. */
    _songs() {
        const by = new Map();
        for (const t of (this.library && this.library.tracks) || []) {
            const s = { artist: t.artist, title: t.title, album: t.album, albumArtist: t.albumArtist, kind: t.kind };
            if (t.vw_id) by.set(t.vw_id, s);
            if (t.filePath) by.set(String(t.filePath).replace(/\//g, '\\').toLowerCase(), s);
        }
        return (h) => by.get(h.vw_id) || by.get(String(h.path || '').replace(/\//g, '\\').toLowerCase()) || null;
    }

    async from(vwId, k = 50) {
        const near = await this._json(`/v1/songs/${vwId}/similar?k=${POOL}`);
        const hits = near.hits || [];
        const [marks, scored] = await Promise.all([
            this.marks && !this.remote ? this.marks.get() : null,
            // the profile is this PC's: a radio on another device goes by sound alone
            this.remote || !hits.length ? null : this._json('/v1/taste/default/score', {
                body: { candidates: hits.map(h => ({ vw_id: h.vw_id })), anti_taste_weight: ANTI_WEIGHT }, timeout: 12000,
            }).catch(() => null),
        ]);
        const taste = new Map(((scored && scored.items) || []).filter(x => typeof x.score === 'number').map(x => [x.vw_id, x.score]));
        const songOf = this._songs();
        const seedTrack = songOf({ vw_id: vwId });
        const out = rank({ hits, seed: seedTrack, songOf, taste, k,
            hides: marks ? (s) => this.marks.hides(s) : undefined, skipped: marks ? marks.skipped : undefined });
        return { seed: vwId, taste: taste.size > 0, ...out };
    }
}

module.exports = { Radio, rank, fromPath, PER_ARTIST };
