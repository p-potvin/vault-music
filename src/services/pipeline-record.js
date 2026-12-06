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
 *     }
 *
 * The sidecar is the shared v2 record (desktop/src/sidecar-record.js, which owns the `pipeline` key); every write
 * re-reads it, so another tool's keys and the other steps are kept.
 */

const sidecarRecord = require('../../desktop/src/sidecar-record');

const nowIso = () => new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');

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

module.exports = { get, set, nowIso };
