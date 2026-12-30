#!/usr/bin/env node
/**
 * Catalog Matching jobs (src/services/catalog-jobs.js): each step recorded in the song's sidecar (`pipeline`), a
 * second press skips what is done, local vs API counted, lyrics / covers / embed / compress on their own. No network.
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { CatalogJobs, needs } = require('../src/services/catalog-jobs');
const record = require('../src/services/pipeline-record');

const until = (jobs) => new Promise((resolve) => jobs.once('end', resolve));

async function main() {
    const lib = fs.mkdtempSync(path.join(os.tmpdir(), 'vm-catalog-'));
    const mk = (rel) => { const p = path.join(lib, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, 'audio'); return p; };
    const a1 = mk('Artist/Album/01 One.m4a');
    const a2 = mk('Artist/Album/02 Two.m4a');
    const b1 = mk('Artist/Single/01 Lone.mp3');
    fs.writeFileSync(path.join(lib, 'Artist/Album/cover.jpg'), 'jpg');
    const library = { tracks: [a1, a2, b1].map(filePath => ({ filePath })).concat([{ filePath: 'X:/remote.m4a', remote: true }]), scanLibrary() { this.scanned = true; } };

    // MusicBrainz: Album's songs are found in the local reference; Lone needs the API and is not found
    const metadata = {
        client: { requests: 0 },
        linkedEntry: () => null,
        async matchSingleTrack(f) {
            if (f === b1) { this.client.requests += 2; return { filePath: f, metadata: null, source: 'none' }; }
            return { filePath: f, fileMeta: {}, metadata: { title: path.basename(f), recordingMbid: `rec-${path.basename(f)}` }, source: 'local_db' };
        },
        albums: [],
        async writeAlbum(dir, matches) { this.albums.push([path.basename(dir), matches.length]); return { cover: null }; },
        async fetchCover() { return { success: false, status: 404, source: 'gateway' }; },
    };
    const lyricCalls = [];
    const fetchImpl = async (url, init) => {
        const body = JSON.parse(init.body);
        if (url.endsWith('/v1/music/lyrics/check')) {
            lyricCalls.push(body.paths.length);
            return { ok: true, json: async () => ({ items: body.paths.map(p => ({ path: p, status: p === a1 ? 'synced' : 'missing', source: p === a1 ? 'local' : 'api' })) }) };
        }
        if (url.endsWith('/v1/songs/embedded')) return { ok: true, json: async () => ({ embedded: [a1], missing: body.paths.filter(p => p !== a1) }) };
        if (url.endsWith('/v1/songs/ingest')) return { ok: true, json: async () => ({ accepted: body.paths.length }) };
        throw new Error(`unexpected ${url}`);
    };
    const jobs = new CatalogJobs({ libraryService: library, metadataService: metadata, compression: null, raggaeUrl: 'http://raggae', fetchImpl });

    // Tag New Songs: every local song (the remote one left out), entry + cover + lyrics recorded
    const rows = [];
    jobs.on('row', r => rows.push(r));
    let started = jobs.start('tag-new');
    assert.strictEqual(started.totals.songs, 3);
    assert.throws(() => jobs.start('lyrics'), /is running/, 'one job at a time');
    let end = await until(jobs);
    assert.deepStrictEqual(end.totals, { songs: 3, todo: 3, done: 3, skipped: 0, failed: 0, notFound: 1, noCover: 1, noLyrics: 2,
        apiCalls: 4, musicbrainz: 2, lrclib: 2, covers: 0 }, 'a song not found is done with an issue; 2 MB requests + 2 LRCLIB lookups');
    assert.deepStrictEqual(metadata.albums, [['Album', 2]], 'album.json written for the matched folder only');
    const p1 = record.get(a1);
    assert.strictEqual(p1.matched.source, 'local');
    assert.strictEqual(p1.matched.mbid, 'rec-01 One.m4a');
    assert.deepStrictEqual([p1.cover.ok, p1.cover.source], [true, 'local'], 'cover.jpg beside the songs');
    assert.deepStrictEqual([p1.lyrics.status, p1.lyrics.source], ['synced', 'local']);
    const pb = record.get(b1);
    assert.deepStrictEqual([pb.matched.source, pb.matched.error], ['api', 'not found']);
    assert.strictEqual(pb.cover.ok, false);
    const sc = JSON.parse(fs.readFileSync(`${a1}.json`, 'utf8'));
    assert.strictEqual(sc.schema, 2, 'the shared v2 record');
    assert.deepStrictEqual(rows.find(r => r.path === b1).issues, ['not found', 'no cover', 'no lyrics']);
    assert.deepStrictEqual(rows.find(r => r.path === a1).issues, []);
    assert.deepStrictEqual(rows.find(r => r.path === a2).issues, ['no lyrics'], 'missing lyrics flagged');

    // the folders in hand are announced, and none is left once the job ends
    assert.deepStrictEqual(jobs.summary().active, []);

    // a second press: the song MusicBrainz does not have waits MATCH_RETRY_DAYS; one it did not answer for is done again
    started = jobs.start('tag-new');
    assert.deepStrictEqual([started.totals.todo, started.totals.skipped], [0, 3]);
    await until(jobs);
    record.set(b1, 'matched', { source: 'api', mbid: null, error: 'MusicBrainz is busy' });
    started = jobs.start('tag-new');
    assert.deepStrictEqual([started.totals.todo, started.totals.skipped], [1, 2]);
    await until(jobs);

    // Match Lyrics: synced is final, missing waits LYRICS_RETRY_DAYS
    assert.strictEqual(needs('lyrics', record.get(a1)), false);
    assert.strictEqual(needs('lyrics', record.get(a2)), false, 'missing, checked today');
    assert.strictEqual(needs('lyrics', { lyrics: { status: 'missing', at: '2026-01-01T00:00:00Z' } }), true);
    assert.strictEqual(needs('lyrics', {}), true);

    // Download Cover Art: Lone has no release in album.json -> failed with the reason
    started = jobs.start('covers');
    assert.strictEqual(started.totals.todo, 1);
    end = await until(jobs);
    assert.deepStrictEqual([end.totals.failed, end.totals.noCover, end.totals.covers], [1, 1, 0], 'no release: nothing downloaded');
    assert.match(record.get(b1).cover.error, /no release in album.json/);

    // Embed Songs: embedded ones recorded done, missing ones queued (asked again next press)
    started = jobs.start('embed');
    await until(jobs);
    assert.strictEqual(record.get(a1).embedded.queued, false);
    assert.strictEqual(record.get(a2).embedded.queued, true);
    assert.strictEqual(needs('embed', record.get(a2)), true);
    assert.strictEqual(needs('embed', record.get(a1)), false);

    // Compress Songs: the result is recorded on the output file, the library rescanned when a file changed
    const compression = {
        async compressFile(f) {
            if (f === b1) { const out = f.replace(/\.mp3$/, '.m4a'); fs.renameSync(f, out); return { file: f, action: 'compressed', reason: 'mp3 320k', before: 10, after: 5, output: out }; }
            return { file: f, action: 'skipped', reason: 'lossy <= 160k' };
        },
    };
    const jobs2 = new CatalogJobs({ libraryService: library, metadataService: metadata, compression, raggaeUrl: 'http://raggae', fetchImpl });
    jobs2.start('compress');
    end = await until(jobs2);
    assert.strictEqual(end.totals.done, 3);
    assert.strictEqual(record.get(b1.replace(/\.mp3$/, '.m4a')).compressed.action, 'compressed');
    assert.strictEqual(record.get(a1).compressed.action, 'skipped');
    assert.ok(library.scanned, 'rescanned');

    // match given songs (the song menu): forced, even when done
    started = jobs.start('tag', { paths: [a1] });
    assert.deepStrictEqual([started.totals.songs, started.totals.todo], [1, 1]);
    await until(jobs);
    assert.throws(() => jobs.start('tag', { paths: [] }), /no song/);
    assert.throws(() => jobs.start('nope'), /unknown job/);

    // a slow folder (musicbrainz.org at one request a second) does not hold the others back
    const slow = mk('Slow/Album/01 Slow.m4a');
    const fast = [mk('Fast/A/01.m4a'), mk('Fast/B/01.m4a'), mk('Fast/C/01.m4a')];
    const order = [];
    const slowMeta = { ...metadata, client: { requests: 0 }, async matchSingleTrack(f) {
        if (f === slow) await new Promise(r => setTimeout(r, 150));
        return { filePath: f, fileMeta: {}, metadata: { recordingMbid: 'x' }, source: 'local_db' };
    }, async writeAlbum() { return { cover: null }; } };
    const jobs3 = new CatalogJobs({ libraryService: { tracks: [slow, ...fast].map(filePath => ({ filePath })) }, metadataService: slowMeta, raggaeUrl: 'http://raggae', fetchImpl });
    const actives = [];
    jobs3.on('row', r => order.push(path.basename(path.dirname(r.path))));
    jobs3.on('active', a => actives.push(a.length));
    jobs3.start('tag-new');
    await until(jobs3);
    assert.strictEqual(order[order.length - 1], 'Album', 'the slow folder finishes last');
    assert.ok(Math.max(...actives) >= 2, 'several folders in hand at once');

    fs.rmSync(lib, { recursive: true, force: true });
    console.log('✓ catalog jobs: steps recorded per song, second press skips, local vs API counted, file processing');
}

main().catch((err) => {
    console.error(err);
    process.exit(1);
});
