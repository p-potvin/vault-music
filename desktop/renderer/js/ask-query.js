/**
 * What a question in the Ask bar asks for (vault-raggae docs/PLAN-20261122-SEMANTIC-FEATURES.md section 6):
 *
 *   "the song that goes hello from the other side"  -> { intent: 'lyrics', words: 'hello from the other side' }
 *   "a song about losing your home"                 -> { intent: 'about',  words: 'losing your home' }
 *   "sad piano with rain"                           -> { intent: 'sound',  words: 'sad piano with rain' }
 *
 * `lyrics` looks in the lyrics only; `about` in the lyrics first, then by sound; `sound` by sound first, then lyrics.
 * Shared (UMD): the renderer loads it, the tests require it.
 */
(function (root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.AskQuery = api;
})(typeof self !== 'undefined' ? self : this, function () {
    const SONG = "(?:(?:what(?:'s| is) |find |play )?(?:me )?(?:the |that |this |a |some )?(?:song|songs|track|tune|one) )";
    const GOES = new RegExp(`^${SONG}(?:that |which |where |with |when )?(?:it |he |she |they |the singer )?(?:goes|go|says|say|sings|sing|the (?:lyrics|words|line)|lyrics)\\b[\\s:,]*(?:something )?(?:like\\b)?[\\s:,]*(.+)$`, 'i');
    const LYRICS = /^(?:lyrics?|goes like|it goes)\b\s*:?\s*(.+)$/i;
    const ABOUT = new RegExp(`^(?:${SONG}(?:that is |that's |which is )?|songs )about (.+)$`, 'i');
    const QUOTED = /^["“”'‘’](.+)["“”'‘’]$/;
    const trim = (s) => String(s || '').replace(/^[\s.…"“”]+|[\s.…?"“”]+$/g, '').trim();

    function parse(text) {
        const q = String(text || '').replace(/\s+/g, ' ').trim();
        if (!q) return { intent: null, words: '' };
        const quoted = QUOTED.exec(q);
        for (const [re, intent] of [[GOES, 'lyrics'], [LYRICS, 'lyrics'], [ABOUT, 'about']]) {
            const m = re.exec(q);
            if (m && trim(m[1])) return { intent, words: trim(m[1]) };
        }
        if (quoted && trim(quoted[1])) return { intent: 'lyrics', words: trim(quoted[1]) };
        return { intent: 'sound', words: trim(q) || q };
    }

    return { parse };
});
