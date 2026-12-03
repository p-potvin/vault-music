/**
 * Tagging the library skips songs already linked in their folder's album.json (operator, Thu 03 Dec 2026), keeps
 * their entries when the folder is written again, and stores each track's release ids.
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { MetadataService } = require('../src/services/metadata-service');

(async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vm-linked-'));
    try {
        fs.writeFileSync(path.join(dir, 'album.json'), JSON.stringify({
            album: 'Old', artist: 'A', musicbrainz: { releaseMbid: 'rel-1', releaseGroupMbid: 'rg-1' },
            tracks: [{ file: '01.mp3', title: 'One', artist: 'A', recordingMbid: 'rec-1' }, { file: '02.mp3', title: 'Two' }]
        }));
        const svc = new MetadataService({ raggaeUrl: 'http://127.0.0.1:9' });
        const linked = svc.linkedEntry(path.join(dir, '01.MP3'));
        assert.strictEqual(linked.metadata.recordingMbid, 'rec-1');
        assert.strictEqual(linked.metadata.releaseMbid, 'rel-1');
        assert.strictEqual(svc.linkedEntry(path.join(dir, '02.mp3')), null, 'no recording: not linked');
        assert.strictEqual(svc.linkedEntry(path.join(dir, '03.mp3')), null, 'not listed: not linked');

        const matched = [];
        svc.matchSingleTrack = async (filePath) => {
            matched.push(path.basename(filePath));
            return { filePath, fileMeta: {}, metadata: { title: 'Two', artist: 'A', recordingMbid: 'rec-2',
                releaseMbid: 'rel-2', releaseGroupMbid: 'rg-2', album: 'New' }, source: 'test' };
        };
        const tracks = ['01.mp3', '02.mp3'].map(f => ({ filePath: path.join(dir, f), artist: 'A', title: f }));
        svc.populateLibrary(tracks, { downloadArt: false, writeNfo: false, writeJson: true });
        while (svc.status.isRunning) await new Promise(r => setTimeout(r, 10));
        assert.deepStrictEqual(matched, ['02.mp3'], 'the linked song is not matched again');
        assert.strictEqual(svc.status.alreadyLinked, 1);
        const out = JSON.parse(fs.readFileSync(path.join(dir, 'album.json'), 'utf8'));
        const byFile = Object.fromEntries(out.tracks.map(t => [t.file, t]));
        assert.strictEqual(byFile['01.mp3'].recordingMbid, 'rec-1', 'the linked entry is kept');
        assert.strictEqual(byFile['02.mp3'].releaseMbid, 'rel-2', 'each track keeps its release id');

        matched.length = 0;
        svc.populateLibrary(tracks, { downloadArt: false, writeNfo: false, writeJson: true, force: true });
        while (svc.status.isRunning) await new Promise(r => setTimeout(r, 10));
        assert.deepStrictEqual(matched, ['01.mp3', '02.mp3'], 'force relinks every song');
        // A limited run (only 02.mp3) keeps the entries of files it did not process.
        svc.populateLibrary([tracks[1]], { downloadArt: false, writeNfo: false, writeJson: true, force: true });
        while (svc.status.isRunning) await new Promise(r => setTimeout(r, 10));
        const after = JSON.parse(fs.readFileSync(path.join(dir, 'album.json'), 'utf8')).tracks.map(t => t.file).sort();
        assert.deepStrictEqual(after, ['01.mp3', '02.mp3'], 'a limited run keeps the other entries');

        // Covers: the gateway's own 404 is final; a missing route (FastAPI "Not Found") or no gateway falls back.
        const realFetch = global.fetch;
        let caa = 0;
        svc.client.getCoverArt = async () => { caa++; return null; };
        const answer = (status, detail) => async () => new Response(JSON.stringify({ detail }), { status });
        global.fetch = answer(404, 'no cover');
        await svc.fetchCover('rel', null, path.join(dir, 'c.jpg'));
        global.fetch = answer(500, 'boom');
        await svc.fetchCover('rel', null, path.join(dir, 'c.jpg'));
        assert.strictEqual(caa, 0, 'a reachable gateway is final');
        global.fetch = answer(404, 'Not Found');
        await svc.fetchCover('rel', null, path.join(dir, 'c.jpg'));
        global.fetch = async () => { throw new Error('ECONNREFUSED'); };
        await svc.fetchCover('rel', null, path.join(dir, 'c.jpg'));
        global.fetch = realFetch;
        assert.strictEqual(caa, 2, 'no route or no gateway: the cover service');
        console.log('✅ [PASS] linked songs skipped, entries kept, force relinks');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
})().catch(e => { console.error('❌ [FAIL]', e); process.exit(1); });
