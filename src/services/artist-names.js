/**
 * Artists as they are shown (michael, Thu 24 Dec 2026): files write several artists four ways ("A;B", "A; B", "A, B",
 * "A & B"), the app shows "A, B". Display only: no file, sidecar, request or match changes.
 *
 * "A & B" is only taken apart when it is two artists. The MusicBrainz reference says so: the artist credit of that name
 * is made of one artist ("Simon & Garfunkel", "Earth, Wind & Fire") or of several ("Future & Young Thug"); when both
 * exist, the one more recordings use. "A/B", another way files write it, goes by the same rule (AC/DC stays). For a credit it does not have ("A, B & C"), any part of it that is one artist
 * stays whole, and the rest is separated only when both sides are artists it knows. Not sure: left as written.
 * Answers are kept 30 days (data/artist-names.json).
 */

const fs = require('fs');
const path = require('path');

const KEEP_MS = 30 * 24 * 3600 * 1000;
const FEAT = /(\s+(?:feat\.?|ft\.?|featuring)\s+)/i;
const PLAIN_JOIN = /^\s*[,&;]\s*$/;

const tidy = (s) => String(s || '').replace(/\s+/g, ' ').trim();
/** "A;B feat. C & D" -> [["A"], ["B", " feat. ", "C & D"]]: the odd ones are separators to keep. */
const pieces = (name) => String(name || '').split(';').map(tidy).filter(Boolean).map(p => p.split(FEAT));

class ArtistNames {
    /** `read(sql, params)`: rows as objects from the MusicBrainz reference; throws when it does not answer. */
    constructor({ read, file = null, now = Date.now } = {}) {
        this.read = read;
        this.file = file;
        this.now = now;
        this.known = new Map();              // lower-case credit -> { shown, at }
        try { this.known = new Map(Object.entries(JSON.parse(fs.readFileSync(file, 'utf8')))); } catch (_) { /* none yet */ }
    }

    /** The names that are shown differently: { name: shown }. */
    async show(names) {
        const list = [...new Set((names || []).filter(n => typeof n === 'string' && n && n.length <= 500))];
        const want = new Map();
        for (const n of list) for (const p of pieces(n)) p.forEach((c, i) => { if (i % 2 === 0 && /[&/]/.test(c)) want.set(c.toLowerCase(), c); });
        const fresh = (k) => { const e = this.known.get(k); return e && this.now() - e.at < KEEP_MS; };
        const ask = [...want.values()].filter(c => !fresh(c.toLowerCase()));
        if (ask.length) {
            try { await this._resolve(ask); } catch (err) { console.warn(`[artist-names] ${err.message}`); }
        }
        const out = {};
        for (const n of list) {
            const shown = pieces(n).map(p => p.map((c, i) => (i % 2 ? c : (this.known.get(c.toLowerCase()) || {}).shown || c)).join('')).join(', ');
            if (shown && shown !== n) out[n] = shown;
        }
        return out;
    }

    /** name (lower case) -> { one, several: { uses, parts } } for the credits the reference has. */
    async _credits(names) {
        const out = new Map();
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
                const k = c.name.toLowerCase();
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
        const keep = (c, shown) => this.known.set(c.toLowerCase(), { shown, at: this.now() });
        for (const c of credits) {
            const { one, several } = got.get(c.toLowerCase()) || {};
            if (one && (!several || one.uses >= several.uses)) keep(c, c);
            else if (several) keep(c, joinParts(c, several.parts));
            else rest.push(c);
        }
        // credits the reference does not have: every run of their parts, looked up as an artist
        const split = rest.map(c => { const t = c.split(/(, | & | ?\/ ?)/); return { c, names: t.filter((_, i) => i % 2 === 0), seps: t.filter((_, i) => i % 2) }; });
        const text = (s, a, b) => s.names.slice(a, b + 1).map((n, i) => (i ? s.seps[a + i - 1] : '') + n).join('');
        const runs = new Set();
        for (const s of split) for (let a = 0; a < s.names.length; a++) for (let b = a; b < Math.min(s.names.length, a + 4); b++) runs.add(text(s, a, b));
        const artists = runs.size ? await this._credits([...runs]) : new Map();
        const isOne = (n) => { const e = artists.get(n.toLowerCase()); return Boolean(e && e.one && (!e.several || e.one.uses >= e.several.uses)); };
        for (const s of split) {
            const seps = [...s.seps];
            seps.forEach((sep, k) => {
                if (sep === ', ') return;
                let whole = false;
                for (let a = Math.max(0, k - 2); a <= k; a++) for (let b = k + 1; b < Math.min(s.names.length, a + 4); b++) if (isOne(text(s, a, b))) whole = true;
                if (!whole && isOne(s.names[k]) && isOne(s.names[k + 1])) seps[k] = ', ';
            });
            keep(s.c, s.names.map((n, i) => (i ? seps[i - 1] : '') + n).join(''));
        }
        if (!this.file) return;
        try {
            fs.mkdirSync(path.dirname(this.file), { recursive: true });
            fs.writeFileSync(this.file, JSON.stringify(Object.fromEntries(this.known)));
        } catch (err) { console.warn(`[artist-names] not saved: ${err.message}`); }
    }
}

/** The credit with ", " between its artists; the letters stay as the file wrote them. */
function joinParts(credit, parts) {
    const same = parts.map(([n, j]) => n + j).join('').length === credit.length;
    let at = 0;
    return parts.map(([n, j]) => {
        const name = same ? credit.slice(at, at + n.length) : n;
        at += n.length + j.length;
        return name + (PLAIN_JOIN.test(j) ? ', ' : j);
    }).join('');
}

module.exports = { ArtistNames };
