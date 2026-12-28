/**
 * Artists as they are shown (michael, Thu 24 and Mon 28 Dec 2026): files write several artists many ways ("A;B", "A / B",
 * "A & B", "A feat. B"), the app shows "A, B", each a link of its own. Display only: no file, sidecar, request or match
 * changes.
 *
 * A credit is only taken apart when it is several artists. The MusicBrainz reference says so: the artist credit of that
 * name is made of one artist ("Simon & Garfunkel", "Earth, Wind & Fire", "Tyler, The Creator") or of several ("Future &
 * Young Thug"); when both exist, the one more recordings use. "A/B" goes by the same rule (AC/DC stays). For a credit it
 * does not have ("A, B & C"), any part of it that is one artist stays whole, and the rest is separated only between
 * artists it knows. "A with B" and "A and B" are separated only when the reference has that very credit as several.
 * A name the reference has as one artist but that (nearly) no recording uses is a mistake in it ("Metro Boomin, Travis
 * Scott") when both artists are well known. Not sure: left as written, one link. Answers are kept 30 days (data/artist-names.json).
 */

const fs = require('fs');
const path = require('path');

const KEEP_MS = 30 * 24 * 3600 * 1000;
const FEAT = /\s+[([]?(?:feat\.|ft\.|featuring\s|(?:feat|ft)\s+(?![,&;/]))\s*/i;      // "Little Feat & Friends" is not one
const JOINED = /[,;&/]|\b(?:feat|ft|featuring|with|and)\b/i;        // a name that may hold several artists

const FEW = 10;                      // recordings: an artist with fewer, whose name reads as two artists used 20 times more, is those two
const typed = (n) => n.replace(/[‐‑]/g, '-').replace(/[‘’]/g, "'").toLowerCase();       // the reference writes “Ab‐Soul” with its own hyphen
const printed = (n) => [n, n.replace(/-/g, '‐').replace(/'/g, '’')];
const tidy = (s) => String(s || '').replace(/\s+/g, ' ').trim();
/** "A;B (feat. C & D)" -> ["A", "B", "C & D"]: what is certain without asking. */
const pieces = (name) => String(name || '').split(';').flatMap(p => p.split(FEAT))
    .map(p => tidy(/[([]/.test(p) ? p : p.replace(/[)\]]\s*$/, ''))).filter(Boolean);

class ArtistNames {
    /** `read(sql, params)`: rows as objects from the MusicBrainz reference; throws when it does not answer. */
    constructor({ read, file = null, now = Date.now } = {}) {
        this.read = read;
        this.file = file;
        this.now = now;
        this.known = new Map();              // lower-case credit -> { list, at }
        try { this.known = new Map(Object.entries(JSON.parse(fs.readFileSync(file, 'utf8')))); } catch (_) { /* none yet */ }
    }

    /** The artists of each name that is several, or written another way: { name: [artist, …] }. */
    async lists(names) {
        const all = [...new Set((names || []).filter(n => typeof n === 'string' && n && n.length <= 500))];
        const want = new Map();
        for (const n of all) for (const p of pieces(n)) if (JOINED.test(p)) want.set(p.toLowerCase(), p);
        const kept = (k) => { const e = this.known.get(k); return e && e.list ? e : null; };
        const ask = [...want.values()].filter(c => { const e = kept(c.toLowerCase()); return !e || this.now() - e.at >= KEEP_MS; });
        if (ask.length) {
            try { await this._resolve(ask); } catch (err) { console.warn(`[artist-names] ${err.message}`); }
        }
        const out = {};
        for (const n of all) {
            const seen = new Set();
            const list = pieces(n).flatMap(p => (kept(p.toLowerCase()) || { list: [p] }).list)
                .filter(a => !seen.has(a.toLowerCase()) && seen.add(a.toLowerCase()));
            if (list.length > 1 || (list.length && list[0] !== n)) out[n] = list;
        }
        return out;
    }

    /** The names that are shown differently: { name: "A, B" }. */
    async show(names) { return shownOf(await this.lists(names)); }

    /** name (lower case) -> { one, several: { uses, parts } } for the credits the reference has. */
    async _credits(names) {
        const out = new Map();
        names = [...new Set(names.flatMap(printed))];
        for (let i = 0; i < names.length; i += 200) {
            const part = names.slice(i, i + 200);
            const rows = await this.read(`SELECT ac.id, ac.name, n.position, n.name AS part, n.join_phrase AS joined,
                (SELECT COUNT(*) FROM (SELECT 1 FROM recordings r WHERE r.artist_credit_id = ac.id LIMIT 500)) AS uses
                FROM artist_credits ac JOIN artist_credit_names n ON n.artist_credit = ac.id
                WHERE ac.name COLLATE NOCASE IN (${part.map(() => '?').join(',')}) ORDER BY ac.id, n.position`, part);
            const byId = new Map();
            for (const r of rows) {
                if (!byId.has(r.id)) byId.set(r.id, { name: r.name, uses: r.uses, parts: [] });
                byId.get(r.id).parts.push([r.part, r.joined || '']);
            }
            for (const c of byId.values()) {
                const k = typed(c.name);
                if (!out.has(k)) out.set(k, { one: null, several: null });
                const slot = c.parts.length === 1 ? 'one' : 'several';
                const had = out.get(k)[slot];
                if (!had || c.uses > had.uses) out.get(k)[slot] = c;
            }
        }
        return out;
    }

    async _resolve(credits) {
        const got = await this._credits(credits);
        const rest = [];
        const keep = (c, list) => this.known.set(c.toLowerCase(), { list, at: this.now() });
        for (const c of credits) {
            const { one, several } = got.get(typed(c)) || {};
            if (one && one.uses >= FEW && (!several || one.uses >= several.uses)) keep(c, [c]);
            else if (several && several.uses) keep(c, partsOf(c, several.parts));
            else rest.push(c);
        }
        // credits the reference does not have: every run of their parts, looked up as an artist
        const split = rest.map(c => { const t = c.split(/(, | & | ?\/ ?)/); return { c, names: t.filter((_, i) => i % 2 === 0), seps: t.filter((_, i) => i % 2) }; });
        const text = (s, a, b) => s.names.slice(a, b + 1).map((n, i) => (i ? s.seps[a + i - 1] : '') + n).join('');
        const runs = new Set();
        for (const s of split) for (let a = 0; a < s.names.length; a++) for (let b = a; b < Math.min(s.names.length, a + 4); b++) runs.add(text(s, a, b));
        const artists = runs.size ? await this._credits([...runs]) : new Map();
        const uses = (n) => { const e = artists.get(typed(n)); return e && e.one && (!e.several || e.one.uses >= e.several.uses) ? e.one.uses : -1; };
        const isOne = (n) => uses(n) >= 0;
        /** The run of names is one artist, and not two better known ones that the reference has as one by mistake. */
        const isWhole = (run, left, right) => {
            const n = uses(run);
            return n > 0 && (n >= FEW || /^(the|his|her|their)\b/i.test(right) || Math.min(uses(left), uses(right)) < 20 * n);
        };
        for (const s of split) {
            const list = [s.names[0]];
            const someone = s.names.some(isOne);
            s.seps.forEach((sep, k) => {
                let whole = /^the$/i.test(s.names[k + 1]);                 // "Offspring, The"
                for (let a = Math.max(0, k - 2); a <= k; a++) for (let b = k + 1; b < Math.min(s.names.length, a + 4); b++) if (isWhole(text(s, a, b), s.names[k], s.names[k + 1])) whole = true;
                const [left, right] = [isOne(s.names[k]), isOne(s.names[k + 1])];
                if (!whole && (sep === ', ' ? someone : left && right)) list.push(s.names[k + 1]);
                else list[list.length - 1] += sep + s.names[k + 1];
            });
            keep(s.c, list);
        }
        if (!this.file) return;
        try {
            fs.mkdirSync(path.dirname(this.file), { recursive: true });
            fs.writeFileSync(this.file, JSON.stringify(Object.fromEntries(this.known)));
        } catch (err) { console.warn(`[artist-names] not saved: ${err.message}`); }
    }
}

/** A credit's artists; the letters stay as the file wrote them. */
function partsOf(credit, parts) {
    const same = parts.map(([n, j]) => n + j).join('').length === credit.length;
    let at = 0;
    return parts.map(([n, j]) => {
        const name = same ? credit.slice(at, at + n.length) : n;
        at += n.length + j.length;
        return name;
    });
}

/** { name: [artist, …] } -> { name: "A, B" }, the ones shown as written left out. */
const shownOf = (lists) => Object.fromEntries(Object.entries(lists).map(([n, l]) => [n, l.join(', ')]).filter(([n, t]) => n !== t));

module.exports = { ArtistNames, shownOf, JOINED };
