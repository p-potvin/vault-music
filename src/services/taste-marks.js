/**
 * What the listener turned down, read from vault-raggae's listening history (the taste profile's own source; nothing
 * is kept here): the active Not for me marks (GET /v1/history/not-for-me) and the songs skipped in generated content
 * (For You, Discover, New Releases, radio) in the last SKIP_DAYS and not played since.
 *
 * Reading them takes ~2 s (every song's facts), so the answer is kept TTL_MS and refreshed in the background; `note`
 * (the history route) applies a new mark at once. Out of reach: the last answer, or nothing marked.
 */
const { nameKey, primaryArtist } = require('./names');

const TTL_MS = 5 * 60 * 1000;
const RETRY_MS = 30 * 1000;
const SKIP_DAYS = 60;
const SKIPS_SQL = `SELECT DISTINCT s.vw_id FROM events s WHERE s.at >= ? AND s.kind = 'skip'
    AND s.context IN ('for_you', 'discover', 'new_releases', 'generated') AND s.vw_id IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM events p WHERE p.vw_id = s.vw_id AND p.kind = 'play' AND p.at > s.at)`;

const pair = (a, b) => `${nameKey(a)}|${nameKey(b)}`;
/** A mark's key as compared here: ids as they are, "artist|title" names through nameKey. */
const markKey = (k) => (String(k).includes('|') ? String(k).split('|').map(nameKey).join('|') : String(k));

class TasteMarks {
    constructor({ fetchImpl = globalThis.fetch, raggaeUrl, remote = false, now = Date.now } = {}) {
        this.fetch = fetchImpl;
        this.raggaeUrl = raggaeUrl;
        this.remote = remote;
        this.now = now;
        this.value = { hidden: new Set(), song: new Set(), album: new Set(), artist: new Set(), skipped: new Set() };
        this.nextAt = 0;
        this.loading = null;
        this.loaded = false;
        this.again = false;
    }

    async _json(url, opts = {}) {
        const r = await this.fetch(url, { ...opts, headers: { 'Content-Type': 'application/json', 'X-Raggae-Project': 'vault-music' }, signal: AbortSignal.timeout(20000) });
        if (!r.ok) throw new Error(`${r.status} from ${url}`);
        return r.json();
    }

    async _load() {
        const since = new Date(this.now() - SKIP_DAYS * 86400000).toISOString().slice(0, 16) + 'Z';
        const [marks, skips] = await Promise.allSettled([
            this._json(`${this.raggaeUrl}/v1/history/not-for-me`),
            this._json(`${this.raggaeUrl}/v1/sql/history`, { method: 'POST', body: JSON.stringify({ op: 'read', sql: SKIPS_SQL, params: [since] }) }),
        ]);
        const v = { ...this.value };
        if (marks.status === 'fulfilled') {
            const m = marks.value.marks || {};
            v.hidden = new Set(Object.keys(marks.value.library_hidden || {}));
            for (const t of ['song', 'album', 'artist']) v[t] = new Set((m[t] || []).map(x => markKey(x.key)));
            this.loaded = true;
        }
        if (skips.status === 'fulfilled') v.skipped = new Set((skips.value.rows || []).map(r => r[0]));
        this.value = v;
        this.nextAt = this.now() + (marks.status === 'fulfilled' && skips.status === 'fulfilled' ? TTL_MS : RETRY_MS);
    }

    _refresh() {
        if (!this.loading) {
            this.loading = this._load().finally(() => {
                this.loading = null;
                if (this.again) { this.again = false; this._refresh(); }
            });
        }
        return this.loading;
    }

    /** The marks: waits for the first read (at most `wait` ms), later ones are refreshed behind the answer. */
    async get({ wait = 6000 } = {}) {
        if (this.remote) return this.value;                  // another device: it has no taste profile of its own
        if (this.now() >= this.nextAt) {
            const p = this._refresh();
            if (!this.loaded) {
                let timer;
                await Promise.race([p, new Promise(r => { timer = setTimeout(r, wait); })]);
                clearTimeout(timer);
            }
        }
        return this.value;
    }

    /** History events the gateway has just stored: a song's mark counts at once, the rest is read again. */
    note(events) {
        if (this.remote) return;
        let stale = false;
        for (const e of events || []) {
            const known = e.vw_id && (this.value.hidden.has(e.vw_id) || this.value.skipped.has(e.vw_id));
            if (e.kind === 'not_for_me' || e.kind === 'not_for_me_clear') {
                stale = true;
                if ((e.target || 'song') === 'song' && e.vw_id) this.value.hidden[e.kind === 'not_for_me' ? 'add' : 'delete'](e.vw_id);
                // a New Releases card names its release or artist by MBID alone
                const mbid = e.target === 'album' ? e.release_mbid : e.target === 'artist' ? e.artist_mbid : null;
                if (mbid) this.value[e.target][e.kind === 'not_for_me' ? 'add' : 'delete'](mbid);
            } else if (e.kind === 'skip' || (e.kind === 'play' && known)) stale = true;
        }
        if (!stale) return;
        if (this.loading) this.again = true;                 // the read under way may have missed them
        else this._refresh();
    }

    /** Whether a mark hides this song, album or release ({ vw_id, artist, title, album, kind, *_mbid }). */
    hides(it, v = this.value) {
        if (!it) return false;
        if (it.vw_id && (v.hidden.has(it.vw_id) || v.song.has(it.vw_id))) return true;
        const whole = it.kind === 'album' || it.kind === 'release';
        const album = whole ? it.title : it.album;
        const artist = primaryArtist(it.artist || '');
        if (!whole && ((it.recording_mbid && v.song.has(it.recording_mbid)) || (it.title && v.song.has(pair(it.artist, it.title))))) return true;
        if ([it.rg_mbid, it.release_mbid].some(id => id && v.album.has(id)) || (album && v.album.has(pair(artist, album)))) return true;
        return Boolean((it.artist_mbid && v.artist.has(it.artist_mbid)) || (artist && v.artist.has(nameKey(artist))));
    }

    /**
     * A taste page without what was turned down. vault-raggae leaves marked items out when it builds a page (daily) and
     * draws each visit from that build, so a mark made since would still show. A playlist loses its marked and skipped
     * songs; a playlist or a row left empty goes.
     */
    page(data, v = this.value) {
        const item = (it) => {
            if (!it) return null;
            if (it.kind === 'playlist') {
                const songs = (it.songs || []).filter(x => !this.hides(x, v) && !(x.vw_id && v.skipped.has(x.vw_id)));
                if (!songs.length) return null;
                return songs.length === (it.songs || []).length ? it : { ...it, songs, count: songs.length };
            }
            return this.hides(it, v) ? null : it;
        };
        const out = { ...data };
        if (Array.isArray(data.items)) out.items = data.items.map(item).filter(Boolean);
        if (Array.isArray(data.sections)) {
            out.sections = data.sections.map(s => ({ ...s, items: (s.items || []).map(item).filter(Boolean) })).filter(s => s.items.length);
        }
        return out;
    }
}

module.exports = { TasteMarks, SKIP_DAYS };
