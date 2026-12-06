#!/usr/bin/env node
/**
 * Instrumentals (docs/PLAN-20261205-CATALOG-MATCHING.md, phase 5): the title pass keeps a song from ever being sent
 * to the lyrics check, vault-raggae's vocals verdict is kept beside the lyrics, an instrumental is never asked about
 * again, and Match Lyrics does not flag it. No network.
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const record = require('../src/services/pipeline-record');
const { CatalogJobs, needs } = require('../src/services/catalog-jobs');
const { titleSaysInstrumental } = require('../src/services/vocals');

const until = (jobs) => new Promise(resolve => jobs.once('end', resolve));

async function main() {
    for (const t of ['Lemons (Instrumental)', 'Song (instr.)', 'Karaoke Version', 'Drake Type Beat', 'Off Vocal', 'Track 3 [Beat]', 'Backing Track']) {
        assert.ok(titleSaysInstrumental(t), t);
    }
    for (const t of ['Beat It', 'Beats Per Minute', 'Instrumentality', 'Vocal Point', '', null]) assert.ok(!titleSaysInstrumental(t), String(t));

    const lib = fs.mkdtempSync(path.join(os.tmpdir(), 'vm-instr-'));
    const mk = (rel) => { const p = path.join(lib, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, 'audio'); return p; };
    const byTitle = mk('Atmosphere/Lemons/01 Painting (Instrumental).m4a');
    const bySound = mk('Atmosphere/Lemons/02 Quiet.m4a');
    const sung = mk('Atmosphere/Lemons/03 Sung.m4a');
    const library = { tracks: [byTitle, bySound, sung].map(filePath => ({ filePath })) };

    const sent = [];
    const fetchImpl = async (url, init) => {
        const body = JSON.parse(init.body);
        assert.ok(url.endsWith('/v1/music/lyrics/check'), url);
        sent.push(...body.paths);
        return { ok: true, json: async () => ({ items: body.paths.map(p => p === bySound
            ? { path: p, status: 'instrumental', source: 'vocals', vocals: { verdict: 'instrumental', score: -0.41, source: 'clap', at: 'x' } }
            : { path: p, status: 'missing', source: 'api', vocals: { verdict: 'vocal', score: 0.2, source: 'clap', at: 'x' } }) }) };
    };
    const jobs = new CatalogJobs({ libraryService: library, metadataService: { client: { requests: 0 } }, raggaeUrl: 'http://raggae', fetchImpl });
    const rows = [];
    jobs.on('row', r => rows.push(r));
    jobs.start('lyrics');
    const end = await until(jobs);

    assert.deepStrictEqual(sent.sort(), [bySound, sung].sort(), 'a title marked instrumental is never sent');
    assert.deepStrictEqual([record.get(byTitle).lyrics.status, record.get(byTitle).lyrics.source], ['instrumental', 'title']);
    assert.deepStrictEqual(record.get(byTitle).vocals.verdict, 'instrumental');
    assert.deepStrictEqual([record.get(bySound).lyrics.status, record.get(bySound).lyrics.source], ['instrumental', 'clap']);
    assert.strictEqual(record.get(bySound).vocals.score, -0.41);
    assert.strictEqual(record.get(bySound).lyrics.vocals, undefined, 'the verdict has its own step, not inside lyrics');
    assert.strictEqual(record.get(sung).vocals.verdict, 'vocal');
    assert.strictEqual(end.totals.noLyrics, 1, 'only the sung song is flagged');
    assert.deepStrictEqual(rows.find(r => r.path === byTitle).issues, []);

    // never asked again, however old: a vocals verdict or LRCLIB's own instrumental mark
    assert.strictEqual(needs('lyrics', { vocals: { verdict: 'instrumental' }, lyrics: { status: 'missing', at: '2020-01-01T00:00:00Z' } }), false);
    assert.strictEqual(needs('lyrics', { lyrics: { status: 'instrumental', at: '2020-01-01T00:00:00Z' } }), false);
    assert.strictEqual(needs('lyrics', { vocals: { verdict: 'unsure' }, lyrics: { status: 'missing', at: '2020-01-01T00:00:00Z' } }), true);
    assert.ok(record.isInstrumental(record.get(bySound)) && !record.isInstrumental(record.get(sung)));

    // Re-Tag (force) asks again, even about a song already known; the kept verdict is not rewritten without force
    sent.length = 0;
    const before = record.get(bySound).lyrics.at;
    jobs.metadata = { client: { requests: 0 }, linkedEntry: () => null, matchSingleTrack: async (f) => ({ filePath: f, metadata: null, source: 'none' }), writeAlbum: async () => ({ cover: null }) };
    jobs.start('tag-new');   // the three songs have no `matched`: all done again, lyrics without force
    await until(jobs);
    assert.deepStrictEqual(sent, [sung], 'tag-new: instrumentals are not sent again');
    assert.strictEqual(record.get(bySound).lyrics.at, before, 'a song already known keeps its record');

    fs.rmSync(lib, { recursive: true, force: true });
    console.log('✓ instrumentals: title pass, vault-raggae\'s verdict kept, never asked again, not flagged');
}

main().catch((err) => {
    console.error(err);
    process.exit(1);
});
