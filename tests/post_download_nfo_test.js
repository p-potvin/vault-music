/**
 * The finish hook's MusicBrainz step (post-download-processor processFiles) called a `TagReader` and a track .nfo
 * writer that never existed, so every imported song failed it ("Cannot read properties of undefined (reading
 * 'readTags')"). It now hands the files to the library's own tagger (metadata-service populateLibrary) and waits for
 * it: album.json + album.nfo / artist.nfo next to the songs (operator, Fri 04 Dec 2026).
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { PostDownloadProcessor } = require('../src/services/post-download-processor');

(async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vm-nfo-'));
    try {
        const album = path.join(root, 'Jacques Brel', 'Best Of Vol. 1');
        const song = path.join(album, '02 Ne Me Quitte Pas.m4a');
        fs.mkdirSync(album, { recursive: true });
        fs.writeFileSync(song, Buffer.alloc(64));          // no tags: artist / album / title from the path

        let rescans = 0;
        const pdp = new PostDownloadProcessor({ downloadsDir: root, libraryService: { scanLibrary: () => rescans++ } });
        const asked = [];
        Object.defineProperty(pdp.metadata.localDb, 'isAvailable', { get: () => true });
        pdp.metadata.localDb.searchRecording = async (q) => {
            asked.push(q);
            return { title: 'Ne me quitte pas', artist: 'Jacques Brel', album: 'Best Of', recordingMbid: 'rec-1',
                releaseMbid: 'rel-1', releaseGroupMbid: 'rg-1', trackNumber: 2, genres: ['chanson'] };
        };
        pdp.metadata.client.searchRecording = async () => { throw new Error('live MusicBrainz is not needed here'); };

        const out = await pdp.processFiles([song], { downloadArt: false });
        assert.strictEqual(out.processedCount, 1, 'the song is matched (and waited for)');
        assert.strictEqual(asked.length, 1);
        assert.strictEqual(asked[0].artist, 'Jacques Brel');
        assert.strictEqual(asked[0].album, 'Best Of Vol. 1');
        assert.match(asked[0].title, /Ne Me Quitte Pas/i);
        const json = JSON.parse(fs.readFileSync(path.join(album, 'album.json'), 'utf8'));
        assert.strictEqual(json.tracks[0].recordingMbid, 'rec-1');
        assert.strictEqual(json.tracks[0].file, '02 Ne Me Quitte Pas.m4a');
        assert.ok(fs.existsSync(path.join(album, 'album.nfo')) && fs.existsSync(path.join(root, 'Jacques Brel', 'artist.nfo')));
        assert.strictEqual(rescans, 1, 'the library is rescanned once');

        const again = await pdp.processFiles([song], { downloadArt: false });
        assert.strictEqual(asked.length, 1, 'a song already linked in album.json is not looked up again');
        assert.strictEqual(again.processedCount, 1);
        console.log('✓ finished downloads get their MusicBrainz data (album.json, .nfo) from the library tagger');
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
})().catch(e => { console.error(e); process.exit(1); });
