/**
 * Tag text written with the wrong byte order.
 *
 * Some taggers write ID3v2.3 UTF-16 text in big-endian order behind a little-endian byte-order mark. Every correct
 * reader (ffmpeg, Explorer) then turns each letter into a CJK character: "Tee Grizzley" becomes "吀攀攀 䜀爀椀稀稀氀攀礀"
 * (U+0054 "T" read as U+5400). Seen on Sun 06 Dec 2026 in "Tee Grizzley - They Forgot (2026) 320_kbps": the import
 * copied the tags into the m4a and named the folders after them.
 *
 * Such text is easy to tell apart: every character has 00 as its low byte and a printable Latin-1 character as its
 * high byte. Real CJK text almost never does (1 character in 256 ends in 00), and two or more in a row are required.
 */

function swappedChar(code) {
    if ((code & 0xff) !== 0) return false;
    const hi = code >> 8;
    return (hi >= 0x20 && hi <= 0x7e) || (hi >= 0xa0 && hi <= 0xff);
}

/** The text with each character's two bytes swapped back when it is byte-swapped UTF-16; otherwise the text as is. */
function fixByteOrder(value) {
    if (typeof value !== 'string') return value;
    const chars = [...value];
    const swapped = chars.filter(c => swappedChar(c.codePointAt(0))).length;
    // every character but spaces and punctuation already decoded right (some taggers keep plain ASCII spaces)
    const rest = chars.filter(c => !swappedChar(c.codePointAt(0)));
    if (swapped < 2 || rest.some(c => !/^[\s\-.,'&()\[\]!?/]$/.test(c))) return value;
    return chars.map(c => {
        const code = c.codePointAt(0);
        return swappedChar(code) ? String.fromCharCode(code >> 8) : c;
    }).join('');
}

/** { tags: every tag with its text fixed, changed: only the tags that were fixed } */
function fixTags(tags = {}) {
    const out = {};
    const changed = {};
    for (const [k, v] of Object.entries(tags || {})) {
        out[k] = fixByteOrder(v);
        if (out[k] !== v) changed[k] = out[k];
    }
    return { tags: out, changed };
}

module.exports = { fixByteOrder, fixTags };
