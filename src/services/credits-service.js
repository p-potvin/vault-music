/**
 * A song's credits for the end of the lyrics (operator, Tue 08 Dec 2026: "show credits at the end, artists' real
 * names"): who performs, sings, plays, wrote and produced it, each person with their legal name when MusicBrainz
 * knows one ("Kendrick Lamar" -> "Kendrick Lamar Duckworth"; a name that is already the legal one shows once).
 *
 * Where it comes from:
 *   - the recording: the song's catalog match (its sidecar's pipeline.matched.mbid, or the file's MusicBrainz tag),
 *     else the local MusicBrainz mirror by title and artist;
 *   - its relationships, from musicbrainz.org (the mirror has none): GET /ws/2/recording/<mbid>?inc=artist-credits+
 *     artist-rels+work-rels+work-level-rels: performers, vocals, instruments, producers, engineers; the work's
 *     composers, lyricists and writers;
 *   - legal names: GET /ws/2/artist/<mbid>?inc=aliases (alias type "Legal name"), people only, at most
 *     MAX_ARTISTS per song;
 *   - the file's tags (composer, lyricist, label, copyright) fill what MusicBrainz lacks, and stand alone without it.
 * Asked one song at a time when its lyrics open, through the client's rate limiter (1 request a second to
 * musicbrainz.org). Everything is cached in data/credits-cache.json (recordings 30 days, artists 180 days), so a song
 * played again asks nothing.
 */

const fs = require('fs');
const path = require('path');
const pipelineRecord = require('./pipeline-record');

const RECORDING_TTL = 30 * 24 * 3600e3;
const ARTIST_TTL = 180 * 24 * 3600e3;
const MAX_ARTISTS = 12;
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
        for (const [tag, section] of Object.entries(TAG_SECTIONS)) {
            if (!tags[tag] || (people.get(section) && people.get(section).size)) continue;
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

    async _recording(mbid) {
        const hit = this.cache.recordings[mbid];
        if (hit && this.now() - hit.at < RECORDING_TTL) return hit.data;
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
        const ids = [...new Set(list.map(p => p.id).filter(Boolean))].slice(0, MAX_ARTISTS);
        const legal = new Map();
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
