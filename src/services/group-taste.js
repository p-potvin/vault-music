/**
 * What the other apps say of a release (vault-raggae's shared taste, POST /v1/taste-groups/general/score): films, TV,
 * books and photos also have genres, decades, languages and people. New Releases already come ranked by the music
 * profile, so the group is asked without vault-music (`exclude_app`) and only nudges the order; a hard filter
 * (`filtered`) takes the release out.
 *
 * Nothing depends on it: without the route (404), with the gateway away or slow, the page is what it was.
 */
const WEIGHT = 0.2;                     // of a -1..1 score, beside music scores that sit ~0..0.6
const MAX = 500;                        // the route refuses more
const TIMEOUT_MS = 3000;
const NO_ROUTE_MS = 10 * 60 * 1000;     // a gateway without the route is asked again after this
const RETRY_MS = 60 * 1000;

const yearOf = (it) => parseInt(String(it.date || it.year || '').slice(0, 4), 10) || undefined;

class GroupTaste {
    constructor({ fetchImpl = globalThis.fetch, raggaeUrl, group = 'general', now = Date.now } = {}) {
        Object.assign(this, { fetch: fetchImpl, url: `${raggaeUrl}/v1/taste-groups/${group}/score`, now, quietUntil: 0 });
    }

    /** Map id -> { score, filtered } for the candidates; null when there is no answer. */
    async score(candidates) {
        if (!candidates.length || this.now() < this.quietUntil) return null;
        try {
            const r = await this.fetch(this.url, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-Raggae-Project': 'vault-music' },
                body: JSON.stringify({ candidates: candidates.slice(0, MAX), anti_weight: 1, exclude_app: 'vault-music' }),
                signal: AbortSignal.timeout(TIMEOUT_MS),
            });
            if (!r.ok) { this.quietUntil = this.now() + (r.status === 404 ? NO_ROUTE_MS : RETRY_MS); return null; }
            const out = await r.json();
            return new Map((out.results || []).map(x => [x.id, { score: Number(x.score) || 0, filtered: x.filtered === true }]));
        } catch (_) {
            this.quietUntil = this.now() + RETRY_MS;
            return null;
        }
    }

    /** A New Releases page (sections of releases) with the shared taste laid over each row's order. */
    async page(data) {
        const sections = data.sections || [];
        const byId = new Map();
        for (const it of sections.flatMap(s => s.items || [])) {
            const id = it.kind === 'release' && it.rg_mbid;
            if (id && !byId.has(id)) byId.set(id, { id, kind: 'music', genres: it.genres || [], year: yearOf(it), people: it.artist ? [it.artist] : [] });
        }
        const scores = await this.score([...byId.values()]);
        if (!scores || ![...scores.values()].some(s => s.filtered || s.score)) return data;      // nothing to say: the order as built
        const of = (it) => scores.get(it.rg_mbid) || { score: 0, filtered: false };
        return { ...data, sections: sections.map(s => (s.kind === 'songs' ? s : { ...s, items: (s.items || []).filter(it => !of(it).filtered)
            .map((it, i) => ({ it, i, v: (Number(it.score) || 0) + WEIGHT * of(it).score }))
            .sort((a, b) => b.v - a.v || a.i - b.i).map(x => x.it) })).filter(s => s.items.length) };
    }
}

module.exports = { GroupTaste, WEIGHT };
