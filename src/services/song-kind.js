/**
 * A song's kind: `music` (the default) or `podcast` (docs/PLAN-20261206-SONG-VERSIONS.md, operator notes of Sun 06
 * Dec 2026: Alan Watts is a podcast).
 *
 * A podcast is never matched against MusicBrainz (metadata-service.js), gets no lyrics and no Cover Art Archive cover
 * (catalog-jobs.js), and is left out of the triage's Part 6 (tag-check-service.js).
 *
 * Where the kind comes from, first found:
 *   1. the song's own `pipeline.kind` in its sidecar (pipeline-record.js), set by hand or by a later tool;
 *   2. its artist or album artist in config.PODCAST_ARTISTS (env PODCAST_ARTISTS, default "Alan Watts");
 *   3. `music`.
 */

const config = require('../config');
const { nameKey, primaryArtist } = require('./names');

const KINDS = ['music', 'podcast'];
const DEFAULT_KIND = 'music';

/** Whether this credit belongs to a podcast artist (the whole credit or its first name, case and accents aside). */
function isPodcastArtist(name, artists = config.PODCAST_ARTISTS) {
    const keys = new Set((artists || []).map(nameKey).filter(Boolean));
    if (!keys.size || !name) return false;
    return keys.has(nameKey(name)) || keys.has(nameKey(primaryArtist(name)));
}

/** The song's kind from what is known of it: { kind (stored), artist, albumArtist }. */
function kindOf({ kind = null, artist = '', albumArtist = '' } = {}, artists = config.PODCAST_ARTISTS) {
    if (KINDS.includes(kind)) return kind;
    return isPodcastArtist(artist, artists) || isPodcastArtist(albumArtist, artists) ? 'podcast' : DEFAULT_KIND;
}

const isPodcast = (song, artists) => kindOf(song, artists) === 'podcast';

module.exports = { KINDS, DEFAULT_KIND, kindOf, isPodcast, isPodcastArtist };
