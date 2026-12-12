/**
 * The `pipeline` block of a song's sidecar (docs/PLAN-20261205-CATALOG-MATCHING.md): what each Catalog Matching step
 * did to the song, so a second press of a button skips what is done.
 *
 *     pipeline: {
 *       matched:    { at, source: linked | local | api, mbid, error },
 *       cover:      { at, ok, source: local | embedded | gateway | caa, error },
 *       lyrics:     { at, status: synced | found | instrumental | missing | untagged | error, source: local | api | none | kept, error },
 *       compressed: { at, action: compressed | skipped, codec, kbps, reason, error },
 *       embedded:   { at, model: clamp3, queued, error },
 *       origin:     user_requested | tastes_build_requested | catalog_requested,  originAt, originRequest
 *       kind:       music | podcast   (optional: set by hand; without it song-kind.js goes by the artist)
 *     }
 *
 * The sidecar is the shared v2 record (desktop/src/sidecar-record.js, which owns the `pipeline` key); every write
 * re-reads it, so another tool's keys and the other steps are kept.
 */

const sidecarRecord = require('../../desktop/src/sidecar-record');

const nowIso = () => new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');

/**
 * Who a song is in the library for (docs/PLAN-20261205-CATALOG-MATCHING.md, phase 4), strongest first:
 *   user_requested          the operator asked for it (the app, the web UI), and every song from before origins
 *   tastes_build_requested  queued by the Taste Pages build (vault-raggae scripts/Build-TastePages.ps1)
 *   catalog_requested       an extra: on a torrent with the asked-for songs, kept for the catalog, greyed out
 * A weaker origin never replaces a stronger one.
 */
const ORIGINS = ['user_requested', 'tastes_build_requested', 'catalog_requested'];
const DEFAULT_ORIGIN = 'user_requested';

/** The song's origin; a song without one is the operator's (it was in the library before origins). */
function originOf(pipeline) {
    return pipeline && ORIGINS.includes(pipeline.origin) ? pipeline.origin : DEFAULT_ORIGIN;
}

/**
 * Records a song's origin unless it already has a stronger one (`force`: set it as given). Returns the origin the
 * song has afterwards, or null when the sidecar could not be written.
 */
function setOrigin(file, origin, { request = null, force = false } = {}) {
    if (!ORIGINS.includes(origin)) throw new Error(`origin must be one of ${ORIGINS.join(', ')}`);
    const current = get(file);
    if (!force && ORIGINS.includes(current.origin) && ORIGINS.indexOf(current.origin) <= ORIGINS.indexOf(origin)) return current.origin;
    const pipeline = { ...current, origin, originAt: nowIso(), ...(request ? { originRequest: request } : {}) };
    const written = sidecarRecord.update(file, { pipeline });
    return written ? origin : null;
}

/** The song's pipeline block ({} when none). */
function get(file) {
    const { record } = sidecarRecord.read(file);
    return record.pipeline && typeof record.pipeline === 'object' ? record.pipeline : {};
}

/** Records one step's result ({ at } added); returns the block written, or null when the sidecar could not be written. */
function set(file, step, value) {
    const pipeline = { ...get(file), [step]: { at: nowIso(), ...value } };
    const written = sidecarRecord.update(file, { pipeline });
    return written ? written.pipeline : null;
}

/**
 * Whether the song is an instrumental (phase 5): its vocals verdict (the title, or vault-raggae's CLAP score), or
 * LRCLIB marking it so. Its lyrics are never looked up again, and the app says "instrumental" instead of "missing".
 */
function isInstrumental(pipeline) {
    const p = pipeline || {};
    return (p.vocals && p.vocals.verdict === 'instrumental') || (p.lyrics && p.lyrics.status === 'instrumental') || false;
}

module.exports = { get, set, nowIso, ORIGINS, DEFAULT_ORIGIN, originOf, setOrigin, isInstrumental };
