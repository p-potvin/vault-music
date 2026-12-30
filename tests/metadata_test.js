const assert = require('assert').strict;
const path = require('path');
const { MetadataService } = require('../src/services/metadata-service');
const { cleanSongFilename } = require('../src/musicbrainz/tag-reader');
const { RateLimiter } = require('../src/musicbrainz/rate-limiter');
const { MusicBrainzClient } = require('../src/musicbrainz/client');
const { needs } = require('../src/services/catalog-jobs');

console.log('======================================================================');
console.log(' VAULT MUSIC: METADATA & MUSICBRAINZ TEST SUITE                       ');
console.log('======================================================================\n');

async function testMetadata() {
    // 1. Tag cleaner
    console.log('[Test 1] Testing filename cleaner...');
    assert.equal(cleanSongFilename('01 - Breezeblocks.mp3'), 'Breezeblocks');
    assert.equal(cleanSongFilename('03. Paris [320kbps].flac'), 'Paris');
    console.log('✓ [PASS] Filename cleaner verified.\n');

    // 2. Rate limiter
    console.log('[Test 2] Testing rate limiter...');
    const limiter = new RateLimiter(50);
    const results = await Promise.all([
        limiter.schedule(async () => 1),
        limiter.schedule(async () => 2)
    ]);
    assert.deepEqual(results, [1, 2]);
    console.log('✓ [PASS] Rate limiter verified.\n');

    // 3. Metadata Service Status
    console.log('[Test 3] Testing metadata service status...');
    const metaService = new MetadataService();
    const status = metaService.getStatus();
    assert.equal(typeof status.localDbAvailable, 'boolean');
    assert.equal(status.isRunning, false);
    console.log('✓ [PASS] Metadata service status verified.\n');

    // 4. The online lookup: one request a song, only the song itself, and a busy server is not "not found"
    console.log('[Test 4] Testing the musicbrainz.org lookup...');
    const rec = (title, artist, o = {}) => ({ id: `${title}|${artist}`, title, 'artist-credit': [{ name: artist, artist: { id: 'a', name: artist } }], releases: [{ id: 'r1', title: 'Other' }], ...o });
    const ask = async (song, recordings) => {
        const c = new MusicBrainzClient({ rps: 50 });
        const urls = [];
        c._requestJson = async (u) => { urls.push(new URL(u).searchParams.get('query')); return { recordings }; };
        const r = await c.searchRecording(song);
        await c.searchRecording(song);
        assert.equal(urls.length, 1, 'one request, then the kept answer');
        return { r, query: urls[0] };
    };
    let got = await ask({ title: 'Elegy (2026 Remaster)', artist: 'Feeder', album: 'Polythene' }, [rec('Multidimensional (Remaster 2026)', 'Altazores'), rec('Elegy', 'Altazores')]);
    assert.equal(got.r, null, "another artist's song is not an answer");
    assert.match(got.query, /^\+\(recording:\("Elegy"\)\) \+\(artist:\("Feeder"\)\)/);
    got = await ask({ title: 'Animal (Billboard Remix)', artist: 'Kesha' }, [rec('Animal (Brownie remix)', 'Kesha')]);
    assert.equal(got.r, null, 'another remix is not the song');
    got = await ask({ title: 'Cosmic Love', artist: 'Florence And The Machine', album: 'Lungs' },
        [rec('Cosmic Love (live)', 'Florence + the Machine'), rec('Cosmic Love', 'Florence + the Machine', { releases: [{ id: 'r1', title: 'Hits' }, { id: 'r2', title: 'Lungs', date: '2009-07-03' }] })]);
    assert.equal(got.r.title, 'Cosmic Love');
    assert.equal(got.r.releaseMbid, 'r2', "the file's album goes first");
    got = await ask({ title: '01 - The Weeknd Drinks On Us (Salva Remix)', artist: 'The Weeknd' }, [rec('Drinks on Us (Salva remix)', 'The Weeknd')]);
    assert.equal(got.r.title, 'Drinks on Us (Salva remix)');
    assert.equal((await ask({ title: '02 Bones', artist: 'COLTER WALL' }, [rec('Bones', 'Colter Wall')])).r.title, 'Bones', 'a track number with no dash');
    assert.equal((await ask({ title: '24 Hours', artist: 'A Band' }, [rec('Hours', 'A Band')])).r, null, 'a number that is the title');
    const live = { title: "Sweet Song (Live at Max's; 2015 Remaster)", artist: 'A Band' };
    assert.equal((await ask({ ...live, duration: 200 }, [rec('Sweet Song (live)', 'A Band', { length: 202000 })])).r.title, 'Sweet Song (live)', 'same length');
    assert.equal((await ask({ ...live, duration: 200 }, [rec('Sweet Song (live)', 'A Band', { length: 260000 })])).r, null, 'another length');

    const busy = (zone) => Object.assign(new Error('MusicBrainz HTTP error 503'), { status: 503, headers: { 'retry-after': '1', 'x-ratelimit-zone': zone } });
    const waits = async (zone) => {
        const l = new RateLimiter(50);
        let n = 0;
        const t = Date.now();
        await l.schedule(async () => { n += 1; if (n < 2) throw busy(zone); return n; });
        return Date.now() - t;
    };
    const [shared, own] = await Promise.all([waits('search'), waits('ws ip')]);
    assert.ok(shared >= 1050 && shared < 2000, `busy for everybody: the second it asks for (${shared} ms)`);
    assert.ok(own >= 2400, `our own excess: longer (${own} ms)`);

    const meta = new MetadataService();
    meta.localDb = { isAvailable: true, searchRecording: async () => null };
    meta.client = { searchRecording: async () => { throw busy('global'); } };
    const m = await meta.matchSingleTrack(path.join(__dirname, 'No Artist - No Song.mp3'));
    assert.equal(m.metadata, null);
    assert.equal(m.error, 'MusicBrainz is busy');
    const now = new Date().toISOString();
    assert.equal(needs('tag-new', { matched: { at: now, error: 'not found' } }), false, 'asked today');
    assert.equal(needs('tag-new', { matched: { at: '2026-01-01T00:00:00Z', error: 'not found' } }), true);
    assert.equal(needs('tag-new', { matched: { at: now, error: 'MusicBrainz is busy' } }), true);
    assert.equal(needs('tag-new', { matched: { at: '2026-12-01T00:00:00Z', error: 'not found' } }, __filename), true, 'the file changed since');
    console.log('✓ [PASS] One request, checked answers, busy is not "not found".\n');

    // one song matched again does not rename its album to the concert or compilation the recording is on
    const { albumInfo } = require('../src/services/metadata-service');
    const song = (tagAlbum, album, more = {}) => ({ fileMeta: { effectiveAlbum: tagAlbum, effectiveArtist: 'David Bowie' }, metadata: { title: 'Fame', artist: 'David Bowie', album, releaseMbid: `r-${album}`, ...more } });
    const had = { album: 'Young Americans', artist: 'David Bowie', year: 1975, genres: ['rock'], musicbrainz: { releaseMbid: 'r-old', artistMbid: 'a' } };
    const concert = song('Young Americans (Remastered)', '1974-09-05: Los Angeles');
    let info = albumInfo([concert], had);
    assert.deepEqual([info.album, info.releaseYear, info.releaseMbid], ['Young Americans', 1975, 'r-old']);
    assert.equal(albumInfo([concert, song('Young Americans (Remastered)', 'Young Americans')], { ...had, album: 'Hits' }).releaseMbid, 'r-Young Americans', 'the match on the album itself');
    assert.equal(albumInfo([concert], { ...had, artist: 'Somebody Else' }).album, '1974-09-05: Los Angeles', 'the old info was another artist\'s');
    assert.equal(albumInfo([concert], null).album, '1974-09-05: Los Angeles');

    // no artist in the file: only a recording on the album the file names
        const noArtist = new MusicBrainzClient({ host: 'example.test' });
    noArtist._getJson = async () => ({ recordings: [{ id: 'x', title: 'Shame', 'artist-credit': [{ name: 'The Walls' }], releases: [{ id: '1', title: 'New Dawn Breaking' }] }] });
    assert.equal(await noArtist.searchRecording({ title: 'Shame', artist: 'Unknown Artist', album: 'Full Circle' }), null);
    assert.equal((await noArtist.searchRecording({ title: 'Shame', artist: 'Unknown Artist', album: 'New Dawn Breaking' })).recordingMbid, 'x');
    console.log('✓ [PASS] An album keeps its own info; no artist, no guess.\n');

    console.log('======================================================================');
    console.log(' ALL METADATA TESTS PASSED!                                           ');
    console.log('======================================================================');
}

testMetadata().catch(err => {
    console.error('Metadata test failed:', err);
    process.exit(1);
});
