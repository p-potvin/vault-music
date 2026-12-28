/* Which album a name is (michael, Mon 28 Dec 2026: a Deluxe, a Live and a Remastered are albums of their own, owned side by
   side). UMD: the renderer loads it after util.js, the server requires it with the same normKey.

   "X (Deluxe)", "X [Deluxe Edition]" and "X - Deluxe Version" are one edition; "X" is another. What says nothing of the
   edition ("(Explicit)", "(CD 2)", "[320kbps]", "(feat. …)") is left out, as before. */
(function (root, make) {
    if (typeof module === 'object' && module.exports) module.exports = make;
    else root.albumNameKey = make(root.normKey);
})(typeof self !== 'undefined' ? self : this, function (normKey) {
    const EDITION = /\b(deluxe|expanded|anniversary|remaster(?:ed)?|reissue|re-?release|live|unplugged|acoustic|instrumentals?|remix(?:es|ed)?|special|limited|collector'?s?|platinum|gold|bonus tracks?|b-?sides|demos?|dj mix|sped up|slowed|chopped|clean|director'?s cut|(?:taylor|tailor)'?s version|reloaded|[\w'’]+ (?:edition|version))\b/i;
    const NOISE = /\b(explicit|retail|original|standard|regular|album|digital|cd|disc|disk|the|edition|version|release|with|and)\b/g;
    const PLAIN = /^(explicit|clean|original|standard|regular|album|digital|cd|retail) (edition|version)$/i;

    /** The words of a bracket that name an edition, '' when it names none. */
    function edition(text) {
        if (!EDITION.test(text) || (PLAIN.test(text.trim()) && !/clean/i.test(text))) return '';
        return normKey(text).replace(/\bremaster\b/g, 'remastered').replace(/\b(?:tailor|taylor)(?: ?s)?\b/g, 'taylor')
            .replace(/(\d+)(?:st|nd|rd|th)?(?: year)? anniversary/g, '$1 anniversary').replace(/\b(track|remix|instrumental|demo)s?(?:es)?\b/g, '$1')
            .replace(NOISE, ' ').split(' ').filter(Boolean).sort().join(' ');
    }
    const known = new Map();
    return function albumNameKey(name) {
        if (!known.has(name)) { if (known.size > 50000) known.clear(); known.set(name, keyOf(name)); }
        return known.get(name);
    };
    function keyOf(name) {
        // " - Deluxe Edition" at the end says the same as brackets
        const text = String(name || '').replace(/\s+[-–—:]\s+([^-–—:()[\]]+)$/, (all, tail) => (EDITION.test(tail) && /\b(edition|version|deluxe|remaster(ed)?|reissue)\b/i.test(tail) ? ` (${tail})` : all));
        const base = normKey(text);
        const of = [...new Set((text.match(/\([^()]*\)|\[[^[\]]*\]/g) || []).map(b => edition(b.slice(1, -1))).filter(Boolean))].sort().join(' ');
        return of ? `${base}~${of}` : base;
    }
});
