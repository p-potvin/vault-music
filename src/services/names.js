/**
 * One way to compare artist, album and song names (docs/PLAN-20261205-CATALOG-MATCHING.md, phase 6). Before it, five
 * normalizers disagreed:
 *   - only some mapped "$" to "s", so "$uicideboy$" and "Suicideboys" never met;
 *   - `[^a-z0-9]` erased every non-Latin name, so any two Japanese artists compared equal;
 *   - the library's artist list kept names apart by letter case. On the PC (Sun 06 Dec 2026), 16 artists (631 songs)
 *     were split that way: "$uicideboy$ | $Uicideboy$ | $UICIDEBOY$", "Mac Miller | MAC MILLER", "NoFx | NOFX".
 *
 * nameKey: lower case, accents off, "$" as "s" (Ke$ha, A$AP, $uicideboy$), "&" and " 'n' " as "and", every other run
 * of non-letters / non-digits as one space. Letters of every script are kept.
 */

function nameKey(value) {
    return String(value || '')
        .normalize('NFKD').replace(/[\u0300-\u036f]/g, '').normalize('NFC')   // Latin accents off; kana voicing marks kept
        .toLowerCase()
        .replace(/\$/g, 's')
        .replace(/\s+/g, ' ')                       // one space first, so the patterns below never rescan a run of them
        .replace(/ ?& ?/g, ' and ')
        .replace(/ ['’‘]?n['’‘]? /g, ' and ')
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .trim();
}

/** nameKey, or the name in lower case when it has no letter or digit (the band "!!!"): for grouping, never empty. */
function groupKey(value) {
    return nameKey(value) || String(value || '').toLowerCase().trim();
}

/** Whether two names are the same once case, accents and punctuation are set aside. Empty names never match. */
function sameName(a, b) {
    const ka = nameKey(a);
    return ka !== '' && ka === nameKey(b);
}

/**
 * The spelling to show for a group of names that share a key: the most common one, ties going to the one with more
 * lower-case letters ("Mac Miller" before "MAC MILLER"), then the first seen.
 */
function displayName(spellings) {
    const counts = new Map();
    for (const s of spellings) if (s) counts.set(s, (counts.get(s) || 0) + 1);
    let best = null;
    let bestN = -1;
    let bestLower = -1;
    for (const [s, n] of counts) {
        const lower = (s.match(/\p{Ll}/gu) || []).length;
        if (n > bestN || (n === bestN && lower > bestLower)) { best = s; bestN = n; bestLower = lower; }
    }
    return best;
}

module.exports = { nameKey, groupKey, sameName, displayName };
