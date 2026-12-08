/**
 * A song's credits for the end of the lyrics (operator, Tue 08 Dec 2026: "show credits at the end, artists' real
 * names"): who performs, sings, plays, wrote and produced it, each person with their legal name when MusicBrainz
 * knows one ("Kendrick Lamar" -> "Kendrick Lamar Duckworth"; a name that is already the legal one shows once).
 *
 * Where it comes from:
 *   - the recording: the song's catalog match (its sidecar's pipeline.matched.mbid, or the file's MusicBrainz tag),
 *     else the local MusicBrainz mirror by title and artist;
 *   - its relationships: performers, vocals, instruments, producers, engineers; the work's composers, lyricists
 *     and writers. From the local mirror when it has them (vault-raggae v0.56.0 loads the export's relationship
 *     tables; `mb_meta.credits = 1`), else from musicbrainz.org: GET /ws/2/recording/<mbid>?inc=artist-credits+
 *     artist-rels+work-rels+work-level-rels;
 *   - legal names: the mirror's artist_legal_names, else GET /ws/2/artist/<mbid>?inc=aliases (alias type "Legal
 *     name"); people only, at most MAX_ARTISTS per song;
 *   - the file's tags (composer, lyricist, label, copyright) fill what MusicBrainz lacks, and stand alone without it.
 * Asked one song at a time when its lyrics open; musicbrainz.org only without the mirror's tables, through the
 * client's rate limiter (1 request a second). Everything is cached in data/credits-cache.json (recordings 30 days, artists 180 days), so a song
 * played again asks nothing.
 */

const fs = require('fs');
const path = require('path');
const pipelineRecord = require('./pipeline-record');

const RECORDING_TTL = 30 * 24 * 3600e3;
const ARTIST_TTL = 180 * 24 * 3600e3;
const MAX_ARTISTS = 12;
const LOCAL_CHECK_MS = 10 * 60 * 1000;      // how long "the mirror has / has not the credit tables" is trusted
const MBID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// recording-artist and work-artist relationship types -> the credits' sections, in the order they roll
const SECTIONS = [
    ['performer', 'Performed by'],
    ['vocal', 'Vocals'],
    ['instrument', 'Musicians'],
    ['writer', 'Written by'],
    ['composer', 'Music by'],
    ['lyricist', 'Lyrics by'],
    ['arranger', 'Arranged by'],
    ['producer', 'Produced by'],
    ['programming', 'Programming'],
    ['remixer', 'Remixed by'],
    ['recording', 'Recorded by'],
    ['mix', 'Mixed by'],
    ['engineer', 'Engineered by'],
    ['mastering', 'Mastered by'],
    ['conductor', 'Conducted by'],
];
const TYPE_TO_SECTION = {
    performer: 'performer', 'performing orchestra': 'performer', vocal: 'vocal', instrument: 'instrument',
    writer: 'writer', composer: 'composer', lyricist: 'lyricist', librettist: 'lyricist',
    arranger: 'arranger', 'instrument arranger': 'arranger', 'vocal arranger': 'arranger', orchestrator: 'arranger',
    producer: 'producer', programming: 'programming', remixer: 'remixer', recording: 'recording', mix: 'mix',
    engineer: 'engineer', 'audio': 'engineer', 'sound': 'engineer', mastering: 'mastering', conductor: 'conductor',
};
// tags that name people (lower-cased keys from tag-editor.js)
const TAG_SECTIONS = { composer: 'composer', lyricist: 'lyricist', writer: 'writer', text: 'lyricist', arranger: 'arranger', producer: 'producer', conductor: 'conductor', 'mixed by': 'mix', mixer: 'mix', engineer: 'engineer' };

const splitNames = (v) => String(v || '').split(/\s*(?:;|\/|,|&| and | feat\.? | ft\.? )\s*/i).map(s => s.trim()).filter(Boolean);

class CreditsService {
    constructor({ client = null, localDb = null, tagEditor = null, cachePath = null, now = () => Date.now() } = {}) {
        this.client = client;           // MusicBrainzClient (musicbrainz.org, rate limited)
        this.localDb = localDb;         // LocalMusicBrainzDb (the mirror), for a recording id by title
        this.tagEditor = tagEditor;
        this.cachePath = cachePath;
        this.now = now;
        this.cache = { recordings: {}, artists: {} };
        this.inFlight = new Map();
        try {
            const c = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
            this.cache = { recordings: c.recordings || {}, artists: c.artists || {} };
        } catch (_) { /* a first run, or no cache path */ }
    }

    /** { mbid, source, sections: [{ key, role, people: [{ name, legal?, detail? }] }], label, copyright, year }. */
    async credits(track) {
        const key = track.id;
        if (this.inFlight.has(key)) return this.inFlight.get(key);
        const p = this._credits(track).finally(() => this.inFlight.delete(key));
        this.inFlight.set(key, p);
        return p;
    }

    async _credits(track) {
        let tags = {};
        if (this.tagEditor) {
            try { tags = (await this.tagEditor.read(track.filePath)).tags || {}; } catch (_) { tags = {}; }
        }
        const mbid = await this._recordingId(track, tags);
        const people = new Map();         // section -> Map(name -> person)
        const add = (section, person) => {
            if (!section || !person.name) return;
            if (!people.has(section)) people.set(section, new Map());
            const m = people.get(section);
            const k = person.name.toLowerCase();
            const had = m.get(k);
            if (!had) { m.set(k, { ...person }); return; }
            if (person.detail && !(had.detail || '').includes(person.detail)) had.detail = had.detail ? `${had.detail}, ${person.detail}` : person.detail;
            if (!had.id && person.id) had.id = person.id;
        };

        let source = 'tags';
        let rec = null;
        if (mbid) {
            rec = await this._recording(mbid);
            if (rec) source = 'musicbrainz';
        }
        if (rec) {
            for (const c of rec['artist-credit'] || []) if (c.artist) add('performer', { name: c.name || c.artist.name, id: c.artist.id });
            const rel = (r, fromWork) => {
                if (r['target-type'] !== 'artist' || !r.artist) return;
                const section = TYPE_TO_SECTION[r.type];
                if (!section) return;
                const attrs = (r.attributes || []).filter(a => !['additional', 'guest', 'solo', 'co'].includes(a));
                let detail = attrs.join(', ');
                if (r.type === 'vocal' && !detail) detail = 'vocals';
                if ((r.attributes || []).includes('co') && section === 'producer') detail = detail ? `co-producer, ${detail}` : 'co-producer';
                if (fromWork && r.type === 'arranger') detail = detail || 'arrangement';
                add(section, { name: r['target-credit'] || r.artist.name, id: r.artist.id, detail: detail || undefined });
            };
            for (const r of rec.relations || []) {
                if (r['target-type'] === 'work' && r.work) for (const w of r.work.relations || []) rel(w, true);
                else rel(r, false);
            }
        }
        // the file's tags: only what MusicBrainz did not say
        const has = (k) => Boolean(people.get(k) && people.get(k).size);
        const writing = ['writer', 'composer', 'lyricist'];
        const wroteKnown = rec && writing.some(has);         // MusicBrainz names the writers: a composer tag only repeats them
        for (const [tag, section] of Object.entries(TAG_SECTIONS)) {
            if (!tags[tag] || has(section) || (wroteKnown && writing.includes(section))) continue;
            for (const name of splitNames(tags[tag])) add(section, { name });
        }
        if (!people.has('performer') && (track.artist || tags.artist)) add('performer', { name: track.artist || tags.artist });

        await this._legalNames([...people.values()].flatMap(m => [...m.values()]));
        const sections = [];
        for (const [key, role] of SECTIONS) {
            const m = people.get(key);
            if (!m || !m.size) continue;
            sections.push({
                key, role,
                people: [...m.values()].map(({ name, legal, detail }) => ({ name, ...(legal ? { legal } : {}), ...(detail ? { detail } : {}) })),
            });
        }
        const year = String(tags.date || tags.year || track.year || '').match(/\d{4}/);
        return {
            mbid: mbid || null,
            source: sections.length ? source : null,
            sections,
            label: tags.label || tags.publisher || tags.organization || null,
            copyright: tags.copyright || null,
            year: year ? year[0] : null,
        };
    }

    async _recordingId(track, tags) {
        const tagged = tags.musicbrainz_trackid || tags['musicbrainz track id'] || tags.musicbrainz_recordingid;
        if (tagged && MBID.test(tagged)) return tagged.toLowerCase();
        try {
            const matched = pipelineRecord.get(track.filePath).matched;
            if (matched && MBID.test(matched.mbid || '')) return matched.mbid.toLowerCase();
        } catch (_) { /* no sidecar */ }
        if (this.localDb && this.localDb.isAvailable && track.title && track.artist) {
            try {
                const r = await this.localDb.searchRecording({ title: track.title, artist: track.artist, album: track.album });
                const id = r && (r.recordingMbid || (r.metadata && r.metadata.recordingMbid));
                if (id && MBID.test(id)) return id.toLowerCase();
            } catch (_) { /* the mirror is down: no id */ }
        }
        return null;
    }

    /** Whether the mirror holds the export's relationship tables (checked again every LOCAL_CHECK_MS). */
    async _local() {
        if (!this.localDb || !this.localDb.isAvailable) return false;
        if (this.localKnown && this.now() - this.localKnown.at < LOCAL_CHECK_MS) return this.localKnown.ok;
        const rows = await this.localDb.query(`SELECT value FROM mb_meta WHERE key = 'credits'`);
        const ok = Boolean(rows[0] && rows[0].value === '1');
        // the gateway did not answer (restarting: query() gives [] and starts its back-off): asked again next time,
        // not taken as "no credit tables" for LOCAL_CHECK_MS
        if (ok || this.localDb.isAvailable) this.localKnown = { at: this.now(), ok };
        return ok;
    }

    /** The recording's credits from the mirror, in the shape musicbrainz.org answers (`artist-credit`, `relations`). */
    async _recordingLocal(mbid) {
        const q = (sql, params) => this.localDb.query(sql, params);
        const [rec] = await q(`SELECT id, artist_credit_id AS ac FROM recordings WHERE gid = ?`, [mbid]);
        if (!rec) return null;
        const credit = await q(`SELECT acn.name AS credited, a.gid AS gid, a.name AS name FROM artist_credit_names acn
            JOIN artists a ON a.id = acn.artist WHERE acn.artist_credit = ? ORDER BY acn.position`, [rec.ac]);
        const rel = `lt.name AS type, a.gid AS gid, a.name AS name, x.credit AS credit,
            (SELECT group_concat(lat.name, '|') FROM link_attributes la JOIN link_attribute_types lat ON lat.id = la.attribute_type
             WHERE la.link = x.link) AS attrs`;
        const own = await q(`SELECT ${rel} FROM l_artist_recording x JOIN links k ON k.id = x.link
            JOIN link_types lt ON lt.id = k.link_type JOIN artists a ON a.id = x.artist WHERE x.recording = ?`, [rec.id]);
        const work = await q(`SELECT ${rel} FROM l_recording_work rw JOIN l_artist_work x ON x.work = rw.work
            JOIN links k ON k.id = x.link JOIN link_types lt ON lt.id = k.link_type JOIN artists a ON a.id = x.artist
            WHERE rw.recording = ?`, [rec.id]);
        const asRel = (r) => ({ 'target-type': 'artist', type: r.type, attributes: r.attrs ? String(r.attrs).split('|') : [],
            artist: { id: r.gid, name: r.name }, ...(r.credit ? { 'target-credit': r.credit } : {}) });
        return {
            'artist-credit': credit.map(c => ({ name: c.credited || c.name, artist: { id: c.gid, name: c.name } })),
            relations: [...own.map(asRel), ...(work.length ? [{ 'target-type': 'work', work: { relations: work.map(asRel) } }] : [])],
        };
    }

    async _recording(mbid) {
        const hit = this.cache.recordings[mbid];
        if (hit && this.now() - hit.at < RECORDING_TTL) return hit.data;
        if (await this._local()) {
            const data = await this._recordingLocal(mbid);
            if (data) {
                this.cache.recordings[mbid] = { at: this.now(), data, local: true };
                this._save();
                return data;
            }
        }
        if (!this.client) return hit ? hit.data : null;
        try {
            const url = `https://${this.client.host}/ws/2/recording/${mbid}?inc=artist-credits+artist-rels+work-rels+work-level-rels&fmt=json`;
            const data = await this.client._getJson(url);
            const slim = data ? { 'artist-credit': data['artist-credit'] || [], relations: data.relations || [] } : null;
            this.cache.recordings[mbid] = { at: this.now(), data: slim };
            this._save();
            return slim;
        } catch (_) {
            return hit ? hit.data : null;     // musicbrainz.org down: an old answer, else the tags alone
        }
    }

    /** Fills `legal` on people whose MusicBrainz artist has a legal name other than the one shown. */
    async _legalNames(list) {
        let ids = [...new Set(list.map(p => p.id).filter(Boolean))];
        const legal = new Map();
        if (ids.length && await this._local()) {
            // the mirror: every artist at once, no cap
            const fresh = ids.filter(id => !(this.cache.artists[id] && this.now() - this.cache.artists[id].at < ARTIST_TTL));
            if (fresh.length) {
                const rows = await this.localDb.query(`SELECT a.gid AS gid, a.type AS type, n.name AS legal, n.is_primary AS prim
                    FROM artists a LEFT JOIN artist_legal_names n ON n.artist = a.id WHERE a.gid IN (${fresh.map(() => '?').join(',')})`, fresh);
                const best = new Map();
                for (const r of rows) {
                    const people = !['Group', 'Orchestra', 'Choir'].includes(r.type);
                    const had = best.get(r.gid);
                    if (!had || (r.prim && !had.prim)) best.set(r.gid, { legal: people && r.legal ? r.legal : null, prim: r.prim });
                }
                for (const id of fresh) if (best.has(id)) this.cache.artists[id] = { at: this.now(), legal: best.get(id).legal };
                this._save();
            }
        } else {
            ids = ids.slice(0, MAX_ARTISTS);
        }
        for (const id of ids) legal.set(id, await this._artistLegal(id));
        for (const p of list) {
            const l = p.id && legal.get(p.id);
            if (l && l.toLowerCase() !== p.name.toLowerCase()) p.legal = l;
            delete p.id;
        }
    }

    async _artistLegal(id) {
        const hit = this.cache.artists[id];
        if (hit && this.now() - hit.at < ARTIST_TTL) return hit.legal;
        if (!this.client) return hit ? hit.legal : null;
        try {
            const a = await this.client._getJson(`https://${this.client.host}/ws/2/artist/${id}?inc=aliases&fmt=json`);
            let legal = null;
            if (a && a.type !== 'Group' && a.type !== 'Orchestra' && a.type !== 'Choir') {
                const names = (a.aliases || []).filter(x => x.type === 'Legal name' && !x.ended);
                const best = names.find(x => x.primary) || names[0];
                legal = best ? best.name : null;
            }
            this.cache.artists[id] = { at: this.now(), legal };
            this._save();
            return legal;
        } catch (_) {
            return hit ? hit.legal : null;
        }
    }

    _save() {
        if (!this.cachePath || this.saveTimer) return;
        this.saveTimer = setTimeout(() => {
            this.saveTimer = null;
            try {
                fs.mkdirSync(path.dirname(this.cachePath), { recursive: true });
                fs.writeFileSync(this.cachePath, JSON.stringify(this.cache));
            } catch (_) { /* a cache that cannot be written is asked again next time */ }
        }, 2000);
        if (this.saveTimer.unref) this.saveTimer.unref();
    }
}

module.exports = { CreditsService, SECTIONS, splitNames };
