/**
 * One listening-history event as it leaves the app (vault-raggae PLAN-20261201-MUSIC-TASTE step 5): from the
 * player's { kind, item, listened, context, shuffle, repeat, target? }, or an older queue line. Only anonymized
 * fields: the song's ids, times, the kind of list it was played from, shuffle / repeat, a random session id. No
 * paths, names or titles, except an "artist|title" key for a song with no id.
 *
 * Shared (UMD): the desktop's main process requires it (desktop/main.js), the web app loads it (js/vm-web.js).
 */
(function (root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.HistoryEvent = api;
})(typeof self !== 'undefined' ? self : this, function () {
    const norm = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

    function contextOf(key) {
        const k = String(key || '');
        if (k.startsWith('pl:') || k.startsWith('apple:')) return 'playlist';
        if (k.startsWith('album:') || k.startsWith('rel:')) return 'album';
        if (k.startsWith('artist:') || k.startsWith('artist-songs:')) return 'artist';
        if (k === 'all' || k === 'songs') return 'library';
        if (k === 'favorites') return 'playlist';
        if (k === 'find' || k === 'find_catalog' || k === 'ask') return 'search';      // the sidebar search's list, the Ask view
        if (['search', 'for_you', 'discover', 'new_releases', 'generated'].includes(k)) return k;
        if (k.startsWith('gen:')) return 'generated';
        if (k.startsWith('taste:')) return k.split(':')[1];     // a section of For You / Discover / New Releases             // a playlist we made (vault-raggae counts its skips)
        return k ? 'other' : null;
    }

    /** `device`: 'desktop' | 'web'; `session`: this run's random id. */
    function toEvent(e, { device = 'desktop', session = null } = {}) {
        if (e.source) return e;                                   // already in the sent format
        const item = e.item || e;                                 // older lines: the song's fields at the top level
        const out = {
            at: e.at || new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
            kind: String(e.kind || 'play'),
            vw_id: item.vw_id || null,
            recording_mbid: item.recording_mbid || null,
            release_mbid: item.release_mbid || null,
            artist_mbid: item.artist_mbid || null,
            listened_s: typeof e.listened === 'number' ? e.listened : null,
            length_s: typeof item.duration === 'number' ? item.duration : null,
            context: contextOf(e.context),
            shuffle: typeof e.shuffle === 'boolean' ? e.shuffle : null,
            repeat: e.repeat || null,
            device,
            session: e.session || session,
            source: device === 'web' ? 'vault-music-web' : 'vault-music-desktop',
        };
        // Not for me (song / album / artist): the album or artist is the one of the song sent, or the release / artist
        // MBID alone (a New Releases card). No names leave the app.
        if (['song', 'album', 'artist'].includes(e.target)) out.target = e.target;
        const byMbid = (out.target === 'album' && out.release_mbid) || (out.target === 'artist' && out.artist_mbid);
        if (!out.vw_id && !byMbid && (item.artist || item.title)) out.title_key = `${norm(item.artist)}|${norm(item.title)}`;
        return out;
    }

    return { toEvent, contextOf, norm };
});
