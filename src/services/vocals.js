/**
 * The title pass of the instrumentals check (docs/PLAN-20261205-CATALOG-MATCHING.md, phase 5), the same marks as
 * vault-raggae's app/music/vocals.py: "instrumental", "(instr.)", "karaoke", "type beat", "off vocal", "[beat]",
 * "minus one", "backing track", "no vocals". A title alone never says a song is sung. The sound pass (CLAP) runs in
 * vault-raggae; its verdict comes back with the lyrics check.
 */
const TITLE = /\binstrumental\b|\binstru?\.?\)|\(instr\b|\bkaraoke\b|\btype\s+beat\b|\boff[\s-]?vocal\b|[(\[]\s*beat\s*[)\]]|\bminus\s+one\b|\bbacking\s+track\b|\bno\s+vocals?\b/i;

/** Whether any of these (title, album, file name) marks the song as an instrumental. */
function titleSaysInstrumental(...texts) {
    return texts.some(t => typeof t === 'string' && TITLE.test(t));
}

module.exports = { titleSaysInstrumental };
