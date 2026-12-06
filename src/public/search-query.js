/**
 * The search box's query language (docs/PLAN-20261205-CATALOG-MATCHING.md, phase 7; the operator's Gemini plan,
 * agreed Sun 06 Dec 2026). One module for the desktop renderer, the web app and the server's tests: the desktop keeps a
 * byte-for-byte copy in desktop/renderer/js/search-query.js (tests/search_query_test.js checks they are equal).
 *
 *   words                 anywhere in title / artist / album / album artist / genre
 *   "exact phrase"        those words together, in that order
 *   -word  -"phrase"  !x  not that (`!` is the same as `-`)
 *   a | b                 either (between any two terms or predicates)
 *   key:value             a filter (below); `key:a,b` is either value; `-key:value` excludes
 *   lib:  cat:            where: the library (default) or the whole catalog. There is no `all:`.
 *   w:  sem:  h:          how: words only, meaning only, both. Default: words as you type, meaning added on Enter.
 *   vibe:text  ~text      words for the meaning search only
 *
 *   a: artist:            artist or album artist        "quoted": the whole name, else a part of it
 *   al: album:            album
 *   t: title: track:      title
 *   y: year:              y:2002  y:2000..2005  y:>2015  y:<=1999
 *   g: genre:             g:rock,punk
 *   d: added:             d:<7d (added in the last 7 days)  d:>30d (longer ago)  d:2026-11  d:2026-11-05  d:2026
 *                         d:2026-01..2026-03     units: h d w mo y
 *   dur: duration:        dur:<3m  dur:4m..6m  dur:>=3:30  (s, m, h, or m:ss)
 *   plays:                plays:0  plays:>10  plays:5..20
 *   has:                  has:lyrics  has:synced  has:cover  has:embedding  has:favorite  (-has:lyrics: has none)
 *   sort:                 sort:added  sort:-plays  (- is descending): added year plays title artist album duration
 *   l: lyrics:            l:"cold night" (the phrase)  l:cold,night (either word)  -l:love  — the songs' stored lyrics
 *                         (vault-raggae /v1/music/lyrics/find); the caller fills each term's `hits` (a Set of vw_ids)
 *   like:                 like:@playing  like:"Song title"  -like:"Other song"  — ranked by sound (CLaMP 3), nearest first;
 *                         -like: drops the songs nearest that one. The caller resolves the anchors.
 *   name:                 a saved macro (`parse(text, { macros: { fresh: 'lib: d:<30d plays:0' } })`), expanded in place
 *
 * Never guessed: a bare 1999 stays a word (songs and albums are called "1999", "21", "1989"); `suggestions` offers
 * `y:1999` instead. A query with only filters needs no sound model (`needsMeaning` false), whatever the mode.
 * Unknown keys (`Re: Stacks`) are plain words.
 */
(function (root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.SearchQuery = api;
})(typeof self !== 'undefined' ? self : this, function () {
    const FIELDS = {
        artist: ['a', 'artist'],
        album: ['al', 'album'],
        title: ['t', 'title', 'track'],
        year: ['y', 'year'],
        genre: ['g', 'genre'],
        added: ['d', 'added'],
        duration: ['dur', 'duration'],
        plays: ['plays'],
        has: ['has'],
        sort: ['sort'],
        vibe: ['vibe'],
        lyrics: ['l', 'lyrics'],
        like: ['like'],
    };
    const SCOPES = { lib: 'library', library: 'library', cat: 'catalog', catalog: 'catalog' };
    const MODES = { w: 'words', words: 'words', sem: 'meaning', meaning: 'meaning', h: 'hybrid', hybrid: 'hybrid' };
    const KEY_TO_FIELD = {};
    for (const [field, keys] of Object.entries(FIELDS)) for (const k of keys) KEY_TO_FIELD[k] = field;
    const HAS = ['lyrics', 'synced', 'cover', 'embedding', 'favorite'];
    const SORTS = { added: 'added', year: 'year', plays: 'plays', title: 'title', artist: 'artist', album: 'album', duration: 'duration', dur: 'duration' };
    const RANGE_FIELDS = new Set(['year', 'added', 'duration', 'plays']);

    // ── tokenizer: [start, end) spans over the raw text ──
    function tokenize(text, macros = null) {
        const s = String(text || '');
        const out = [];
        let i = 0;
        const readValue = (from) => {
            // a value: "quoted" (may hold spaces) or up to the next space; a quoted value may be followed by ,more
            let j = from, parts = [], quotedAll = true;
            for (;;) {
                if (s[j] === '"') {
                    const close = s.indexOf('"', j + 1);
                    const end = close < 0 ? s.length : close;
                    parts.push({ text: s.slice(j + 1, end), quoted: true, open: close < 0 });
                    j = close < 0 ? s.length : close + 1;
                } else {
                    let k = j;
                    while (k < s.length && !/\s/.test(s[k]) && s[k] !== ',' && s[k] !== '"') k++;
                    parts.push({ text: s.slice(j, k), quoted: false });
                    quotedAll = false;
                    j = k;
                }
                if (s[j] === ',' ) { j++; continue; }
                break;
            }
            return { end: j, parts, quoted: quotedAll };
        };
        while (i < s.length) {
            if (/\s/.test(s[i])) { i++; continue; }
            const start = i;
            if (s[i] === '|') { out.push({ type: 'or', raw: '|', start, end: i + 1 }); i++; continue; }
            let negated = false;
            // `-x` / `!x` is "not x" only before a letter, digit, quote or ~ ("!!!" is a band, "-" a word)
            if ((s[i] === '-' || s[i] === '!') && /[\p{L}\p{N}"~]/u.test(s[i + 1] || '')) { negated = true; i++; }
            if (s[i] === '~') {
                const v = readValue(i + 1);
                out.push({ type: 'predicate', field: 'vibe', key: '~', raw: s.slice(start, v.end), start, end: v.end, negated, parts: v.parts, quoted: v.quoted });
                i = v.end;
                continue;
            }
            if (s[i] === '"') {
                const v = readValue(i);
                out.push({ type: 'text', raw: s.slice(start, v.end), start, end: v.end, negated, text: v.parts[0].text, exact: true, open: v.parts[0].open });
                i = v.end;
                continue;
            }
            const m = /^([A-Za-z~]+):/.exec(s.slice(i));
            if (m) {
                const key = m[1].toLowerCase();
                const after = i + m[0].length;
                const bare = after >= s.length || /\s/.test(s[after]);
                if (bare && SCOPES[key]) { out.push({ type: 'scope', value: SCOPES[key], raw: s.slice(start, after), start, end: after }); i = after; continue; }
                if (bare && MODES[key]) { out.push({ type: 'mode', value: MODES[key], raw: s.slice(start, after), start, end: after }); i = after; continue; }
                if (bare && !negated && macros && !KEY_TO_FIELD[key] && Object.prototype.hasOwnProperty.call(macros, key)) {
                    out.push({ type: 'macro', name: key, raw: s.slice(start, after), start, end: after });
                    i = after;
                    continue;
                }
                if (KEY_TO_FIELD[key]) {
                    const v = bare ? { end: after, parts: [], quoted: false } : readValue(after);
                    out.push({ type: 'predicate', field: KEY_TO_FIELD[key], key, raw: s.slice(start, v.end), start, end: v.end, negated, parts: v.parts, quoted: v.quoted, incomplete: bare });
                    i = v.end;
                    continue;
                }
            }
            // a plain word (an unknown key:value stays one word)
            let k = i;
            while (k < s.length && !/\s/.test(s[k]) && s[k] !== '"' && s[k] !== '|') k++;
            if (k === i) k = i + 1;
            out.push({ type: 'text', raw: s.slice(start, k), start, end: k, negated, text: s.slice(i, k), exact: false });
            i = k;
        }
        return out;
    }

    // ── values ──
    const DAY = 86400000;
    const UNIT_MS = { h: 3600000, d: DAY, w: 7 * DAY, mo: 30 * DAY, m: 30 * DAY, y: 365 * DAY };

    /** "4m" / "3:30" / "200" / "200s" / "1h" -> seconds */
    function seconds(v) {
        const t = String(v).trim().toLowerCase();
        let m = /^(\d+):(\d{1,2})$/.exec(t);
        if (m) return Number(m[1]) * 60 + Number(m[2]);
        m = /^(\d+(?:\.\d+)?)(s|m|h)?$/.exec(t);
        if (!m) return null;
        return Number(m[1]) * ({ s: 1, m: 60, h: 3600 }[m[2] || 's']);
    }

    /** A date value as a [from, to) time range in ms, or a relative age ("7d"), or null. */
    function dateRange(v, now) {
        const t = String(v).trim().toLowerCase();
        let m = /^(\d+)(h|d|w|mo|y)$/.exec(t);
        if (m) return { age: Number(m[1]) * UNIT_MS[m[2]] };
        m = /^(\d{4})(?:-(\d{1,2})(?:-(\d{1,2}))?)?$/.exec(t);
        if (!m) return null;
        const y = Number(m[1]), mo = m[2] ? Number(m[2]) - 1 : null, d = m[3] ? Number(m[3]) : null;
        if (mo !== null && (mo < 0 || mo > 11)) return null;
        const from = new Date(y, mo === null ? 0 : mo, d === null ? 1 : d).getTime();
        const to = d !== null ? new Date(y, mo, d + 1).getTime() : mo !== null ? new Date(y, mo + 1, 1).getTime() : new Date(y + 1, 0, 1).getTime();
        void now;
        return { from, to };
    }

    /** One value of a range field as { op, value, endValue } in the field's own unit, or { error }. */
    function rangeValue(field, raw, now) {
        const t = String(raw).trim();
        let op = '=', rest = t;
        const m = /^(>=|<=|>|<|=)(.*)$/.exec(t);
        if (m) { op = m[1]; rest = m[2]; }
        const between = rest.split('..');
        const conv = (x) => {
            if (field === 'year') return /^\d{4}$/.test(x) ? Number(x) : null;
            if (field === 'plays') return /^\d+$/.test(x) ? Number(x) : null;
            if (field === 'duration') return seconds(x);
            if (field === 'added') return dateRange(x, now);
            return null;
        };
        if (between.length === 2 && op === '=') {
            const a = conv(between[0]), b = conv(between[1]);
            if (a === null || b === null) return { error: `${field}: "${raw}" is not a range` };
            return { op: 'between', value: a, endValue: b };
        }
        const v = conv(rest);
        if (v === null) return { error: `${field}: "${raw}" is not a ${field === 'added' ? 'date (2026-11, 7d)' : field === 'duration' ? 'length (3m, 3:30)' : 'number'}` };
        return { op, value: v };
    }

    // ── parse: tokens -> what to search ──
    function parse(text, { defaultScope = 'library', defaultMode = 'auto', now = Date.now(), macros = null } = {}) {
        const tokens = tokenize(text, macros);
        const out = {
            scope: defaultScope, mode: defaultMode, scopeSet: false, modeSet: false,
            clauses: [],          // AND of clauses; a clause is { any: [term...] } (| joins terms)
            vibe: [],             // meaning-only words
            like: [],             // { ref: '@playing' | a song's name, negated }: ranked by sound
            sort: null,
            errors: [],           // { start, end, message }
            suggestions: [],      // { label, replace: { start, end, text } }
            spans: [],
        };
        let pendingOr = false;
        for (const tok of tokens) {
            const span = { type: tok.type, start: tok.start, end: tok.end, raw: tok.raw };
            out.spans.push(span);
            if (tok.type === 'scope') { out.scope = tok.value; out.scopeSet = true; continue; }
            if (tok.type === 'mode') { out.mode = tok.value; out.modeSet = true; continue; }
            if (tok.type === 'or') { pendingOr = out.clauses.length > 0; continue; }
            if (tok.type === 'macro') {
                // its text is parsed on its own (a macro holds no macro) and merged in where it stands
                const sub = parse(macros[tok.name], { defaultScope: out.scope, defaultMode: out.mode, now });
                if (sub.errors.length) { span.type = 'error'; out.errors.push({ start: tok.start, end: tok.end, message: `${tok.name}: ${sub.errors[0].message}` }); continue; }
                if (sub.scopeSet) { out.scope = sub.scope; out.scopeSet = true; }
                if (sub.modeSet) { out.mode = sub.mode; out.modeSet = true; }
                out.clauses.push(...sub.clauses);
                out.vibe.push(...sub.vibe);
                out.like.push(...sub.like);
                if (sub.sort) out.sort = sub.sort;
                pendingOr = false;
                continue;
            }
            let term = null;
            if (tok.type === 'text') {
                if (!tok.text) continue;
                term = { kind: 'text', text: tok.text, exact: tok.exact, negated: tok.negated };
                if (!tok.exact && !tok.negated && /^(19|20)\d\d$/.test(tok.text)) {
                    out.suggestions.push({ label: `Filter by year:${tok.text}`, replace: { start: tok.start, end: tok.end, text: `y:${tok.text}` } });
                }
            } else if (tok.type === 'predicate') {
                const values = tok.parts.map(p => p.text).filter(v => v !== '');
                if (tok.incomplete || !values.length) { span.type = 'incomplete'; continue; }
                if (tok.field === 'vibe') { if (!tok.negated) out.vibe.push(values.join(' ')); else span.type = 'error', out.errors.push({ start: tok.start, end: tok.end, message: 'vibe: cannot be negated yet' }); continue; }
                if (tok.field === 'like') { for (const v of values) out.like.push({ ref: v, negated: tok.negated }); continue; }
                if (tok.field === 'sort') {
                    const v = values[0].toLowerCase();
                    const desc = v.startsWith('-');
                    const f = SORTS[v.replace(/^-/, '')];
                    if (!f) { span.type = 'error'; out.errors.push({ start: tok.start, end: tok.end, message: `sort: one of ${Object.keys(SORTS).filter(k => k !== 'dur').join(', ')}` }); continue; }
                    out.sort = { field: f, dir: desc ? 'desc' : 'asc' };
                    continue;
                }
                if (tok.field === 'has') {
                    const bad = values.find(v => !HAS.includes(v.toLowerCase()));
                    if (bad) { span.type = 'error'; out.errors.push({ start: tok.start, end: tok.end, message: `has: one of ${HAS.join(', ')}` }); continue; }
                    term = { kind: 'field', field: 'has', values: values.map(v => v.toLowerCase()), negated: tok.negated };
                } else if (RANGE_FIELDS.has(tok.field)) {
                    const ranges = values.map(v => rangeValue(tok.field, v, now));
                    const bad = ranges.find(r => r.error);
                    if (bad) { span.type = 'error'; out.errors.push({ start: tok.start, end: tok.end, message: bad.error }); continue; }
                    term = { kind: 'field', field: tok.field, values: ranges, negated: tok.negated };
                } else {
                    term = { kind: 'field', field: tok.field, values, exact: tok.quoted, negated: tok.negated };
                }
            }
            if (!term) continue;
            if (pendingOr) out.clauses[out.clauses.length - 1].any.push(term);
            else out.clauses.push({ any: [term] });
            pendingOr = false;
        }
        const free = out.clauses.flatMap(c => c.any).filter(t => t.kind === 'text' && !t.negated);
        out.freeText = free.map(t => t.text).join(' ');
        out.meaningText = [out.freeText, ...out.vibe].filter(Boolean).join(' ').trim();
        // the sound model runs only when there are words to listen for and the mode wants it
        out.needsMeaning = out.mode !== 'words' && out.meaningText !== '';
        out.needsLike = out.like.length > 0;
        out.empty = !out.clauses.length && !out.vibe.length && !out.like.length;
        return out;
    }

    // ── matching a library song ──
    const fold = (v) => String(v || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').normalize('NFC').toLowerCase()
        .replace(/\$/g, 's').replace(/\s+/g, ' ').replace(/ ?& ?/g, ' and ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

    function inRange(r, x, now) {
        if (x === null || x === undefined || Number.isNaN(x)) return false;
        const cmp = (op, a, b) => op === '>' ? a > b : op === '>=' ? a >= b : op === '<' ? a < b : op === '<=' ? a <= b : a === b;
        if (r.value && typeof r.value === 'object') {              // a date
            const t = x;
            const span = (v) => (v.age !== undefined ? { from: now - v.age, to: now + 1 } : v);
            if (r.op === 'between') return t >= span(r.value).from && t < span(r.endValue).to;
            if (r.value.age !== undefined) {
                // d:<7d: younger than 7 days (added after now - 7d); d:>30d: older
                const edge = now - r.value.age;
                return r.op === '<' || r.op === '<=' || r.op === '=' ? t >= edge : t < edge;
            }
            const { from, to } = r.value;
            if (r.op === '=') return t >= from && t < to;
            if (r.op === '>') return t >= to;
            if (r.op === '>=') return t >= from;
            if (r.op === '<') return t < from;
            return t < to;                                          // <=
        }
        if (r.op === 'between') return x >= Math.min(r.value, r.endValue) && x <= Math.max(r.value, r.endValue);
        return cmp(r.op, x, r.value);
    }

    /**
     * Whether a library song passes `query`'s clauses. `song` fields: title, artist, album, album_artist, genre, year,
     * duration (s), plays, added (ms), lyrics ('synced' | 'found' | ...), cover, embedded, favorite.
     */
    function matches(query, song, { now = Date.now() } = {}) {
        const f = song._fold || (song._fold = {
            title: fold(song.title), artist: fold(song.artist), album_artist: fold(song.album_artist),
            album: fold(song.album), genre: fold(song.genre),
        });
        const hay = ` ${f.title} ${f.artist} ${f.album_artist} ${f.album} ${f.genre} `;
        const test = (t) => {
            if (t.kind === 'text') {
                const w = fold(t.text);
                if (!w) {
                    // no letter or digit ("!!!"): compared as written
                    const raw = String(t.text).toLowerCase();
                    return [song.title, song.artist, song.album_artist, song.album].some(v => String(v || '').toLowerCase().includes(raw));
                }
                return t.exact ? hay.includes(` ${w} `) : w.split(' ').every(x => hay.includes(x));
            }
            const one = (v) => {
                switch (t.field) {
                    case 'artist': { const w = fold(v); return t.exact ? (f.artist === w || f.album_artist === w) : (f.artist.includes(w) || f.album_artist.includes(w)); }
                    case 'album': { const w = fold(v); return t.exact ? f.album === w : f.album.includes(w); }
                    case 'title': { const w = fold(v); return t.exact ? f.title === w : f.title.includes(w); }
                    case 'genre': { const w = fold(v); return t.exact ? f.genre === w : f.genre.includes(w); }
                    case 'year': return inRange(v, song.year ? Number(song.year) : null, now);
                    case 'plays': return inRange(v, Number(song.plays || 0), now);
                    case 'duration': return inRange(v, song.duration ? Number(song.duration) : null, now);
                    case 'added': return inRange(v, song.added ? Number(song.added) : null, now);
                    case 'lyrics': return t.hits.has(song.vw_id);
                    case 'has': return v === 'lyrics' ? (song.lyrics === 'synced' || song.lyrics === 'found')
                        : v === 'synced' ? song.lyrics === 'synced' : v === 'cover' ? !!song.cover
                        : v === 'embedding' ? !!song.embedded : v === 'favorite' ? !!song.favorite : false;
                    default: return false;
                }
            };
            return t.values.some(one);
        };
        // a lyrics term not looked up yet (no `hits`: the web app, or still on its way) is left out, either way round
        const pending = (t) => t.kind === 'field' && t.field === 'lyrics' && !t.hits;
        return query.clauses.every(c => c.any.some(t => pending(t) || (t.negated ? !test(t) : test(t))));
    }

    /** A rank for the words search: 0 is best (the title is the phrase) .. 5. */
    function rank(query, song) {
        const phrase = fold(query.freeText);
        if (!phrase) return 5;
        const f = song._fold || {};
        const title = f.title || fold(song.title);
        return title === phrase ? 0 : title.startsWith(phrase) ? 1 : title.includes(phrase) ? 2
            : phrase.split(' ').every(w => title.includes(w)) ? 3 : (f.artist || fold(song.artist)).includes(phrase) ? 4 : 5;
    }

    function sortKey(field, song) {
        switch (field) {
            case 'added': return Number(song.added || 0);
            case 'year': return Number(song.year || 0);
            case 'plays': return Number(song.plays || 0);
            case 'duration': return Number(song.duration || 0);
            default: return String(song[field] || '').toLowerCase();
        }
    }

    function sortSongs(query, songs) {
        if (!query.sort) return songs;
        const { field, dir } = query.sort;
        const sign = dir === 'desc' ? -1 : 1;
        return [...songs].sort((a, b) => {
            const x = sortKey(field, a), y = sortKey(field, b);
            return (x < y ? -1 : x > y ? 1 : 0) * sign;
        });
    }

    // ── the catalog: what the gateway takes, the rest checked on its answers ──
    function catalogRequest(query) {
        const params = {};
        const words = [];
        const after = [];                         // checked on each result
        for (const c of query.clauses) {
            if (c.any.length > 1) { after.push(c); continue; }
            const t = c.any[0];
            if (t.kind === 'text') { if (!t.negated) words.push(t.text); else after.push(c); continue; }
            if (t.negated) { after.push(c); continue; }
            if (t.field === 'year' && t.values.length === 1) {
                const r = t.values[0];
                if (r.op === 'between') { params.year_min = Math.min(r.value, r.endValue); params.year_max = Math.max(r.value, r.endValue); }
                else if (r.op === '=') { params.year_min = r.value; params.year_max = r.value; }
                else if (r.op === '>') params.year_min = r.value + 1;
                else if (r.op === '>=') params.year_min = r.value;
                else if (r.op === '<') params.year_max = r.value - 1;
                else if (r.op === '<=') params.year_max = r.value;
                continue;
            }
            if (t.field === 'genre' && t.values.length === 1) { params.genre = t.values[0]; continue; }
            if (t.field === 'artist' || t.field === 'album' || t.field === 'title') {
                // the words find candidates; the field is checked on what comes back
                words.push(...t.values);
                after.push(c);
                continue;
            }
            after.push(c);
        }
        const unsupported = query.clauses.flatMap(c => c.any)
            .filter(t => t.kind === 'field' && ['added', 'plays', 'has', 'duration', 'lyrics'].includes(t.field)).map(t => t.field);
        if (query.like.length) unsupported.push('like');
        return { q: words.join(' '), params, after: { ...query, clauses: after.filter(c => !c.any.some(t => t.field === 'lyrics')) }, unsupported: [...new Set(unsupported)] };
    }

    /** The pill: where and how this query runs. */
    function describe(query) {
        const where = query.scope === 'catalog' ? 'Catalog' : 'Lib';
        if (query.empty && !query.errors.length) return { where, how: query.mode === 'auto' ? 'Words' : cap(query.mode), hint: '' };
        if (query.like.some(l => !l.negated)) return { where, how: query.freeText ? 'Words + like' : 'Like', hint: '' };
        if (!query.meaningText) return { where, how: 'Filters', hint: query.mode !== 'words' && query.mode !== 'auto' ? 'no words to listen for' : '' };
        if (query.mode === 'auto') return { where, how: 'Words', hint: 'Enter adds meaning' };
        return { where, how: cap(query.mode), hint: query.mode === 'words' ? '' : 'Enter to search' };
    }
    const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

    /** What to offer at the cursor: keys after a word start, values after `key:`. */
    function complete(text, cursor, { macros = null } = {}) {
        const s = String(text || '').slice(0, cursor);
        const m = /(^|\s)(-|!)?([A-Za-z]*)(?::([^\s"]*))?$/.exec(s);
        if (!m) return [];
        const key = (m[3] || '').toLowerCase();
        if (m[4] !== undefined) {
            const field = KEY_TO_FIELD[key];
            const pre = m[4].toLowerCase();
            const list = field === 'has' ? HAS : field === 'sort' ? Object.keys(SORTS).filter(k => k !== 'dur').flatMap(k => [k, `-${k}`])
                : field === 'added' ? ['<7d', '<30d', '>1y', new Date().toISOString().slice(0, 7)] : field === 'duration' ? ['<3m', '3m..5m', '>6m']
                : field === 'plays' ? ['0', '>10'] : field === 'year' ? ['>2015', '2000..2009'] : field === 'like' ? ['@playing'] : [];
            return list.filter(v => v.startsWith(pre)).map(v => ({ label: `${key}:${v}`, insert: v, from: cursor - pre.length }));
        }
        if (!key) return [];
        const keys = [...Object.entries(FIELDS).map(([field, ks]) => ({ k: ks[0], field })), ...['lib', 'cat'].map(k => ({ k, field: 'scope' })),
            ...['w', 'sem', 'h'].map(k => ({ k, field: 'mode' })), ...Object.keys(macros || {}).map(k => ({ k, field: 'macro' }))];
        return keys.filter(({ k }) => k.startsWith(key))
            .map(({ k, field }) => ({ label: `${k}:`, detail: field, insert: `${k}:`, from: cursor - key.length }));
    }

    return { tokenize, parse, matches, rank, sortSongs, catalogRequest, describe, complete, fold, FIELDS, HAS };
});
