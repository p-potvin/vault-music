#!/usr/bin/env node
/**
 * Song credits for the end of the lyrics (src/services/credits-service.js): MusicBrainz relationships into sections,
 * legal names, the file's tags as a fallback, and the cache (a song played again asks nothing). No network: the
 * MusicBrainz client and the tag reader are stand-ins.
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { CreditsService, splitNames } = require('../src/services/credits-service');

const REC = '11111111-1111-1111-1111-111111111111';
const KL = 'aaaaaaaa-0000-0000-0000-000000000001';
const SZA = 'aaaaaaaa-0000-0000-0000-000000000002';
const PROD = 'aaaaaaaa-0000-0000-0000-000000000003';
const BAND = 'aaaaaaaa-0000-0000-0000-000000000004';

const recording = {
    'artist-credit': [{ name: 'Kendrick Lamar', artist: { id: KL, name: 'Kendrick Lamar' } }, { name: 'SZA', artist: { id: SZA, name: 'SZA' } }],
    relations: [
        { 'target-type': 'artist', type: 'vocal', attributes: ['lead vocals'], artist: { id: KL, name: 'Kendrick Lamar' } },
        { 'target-type': 'artist', type: 'vocal', attributes: [], artist: { id: SZA, name: 'SZA' } },
        { 'target-type': 'artist', type: 'producer', attributes: [], artist: { id: PROD, name: 'Sounwave' } },
        { 'target-type': 'artist', type: 'producer', attributes: ['co'], artist: { id: BAND, name: 'The Band' } },
        { 'target-type': 'artist', type: 'instrument', attributes: ['guitar'], artist: { id: PROD, name: 'Sounwave' } },
        { 'target-type': 'artist', type: 'instrument', attributes: ['bass guitar'], artist: { id: PROD, name: 'Sounwave' } },
        { 'target-type': 'artist', type: 'something new', artist: { id: PROD, name: 'Sounwave' } },
        { 'target-type': 'work', type: 'performance', work: { relations: [
            { 'target-type': 'artist', type: 'composer', artist: { id: KL, name: 'Kendrick Lamar' } },
            { 'target-type': 'artist', type: 'lyricist', 'target-credit': 'K. Duckworth', artist: { id: KL, name: 'Kendrick Lamar' } },
        ] } },
    ],
};
const artists = {
    [KL]: { type: 'Person', aliases: [{ type: 'Legal name', name: 'Kendrick Lamar Duckworth', primary: null }, { type: 'Artist name', name: 'K-Dot' }] },
    [SZA]: { type: 'Person', aliases: [{ type: 'Legal name', name: 'Solána Imani Rowe', primary: true }, { type: 'Legal name', name: 'Old Name', ended: true }] },
    [PROD]: { type: 'Person', aliases: [{ type: 'Legal name', name: 'sounwave' }] },          // same as shown: once
    [BAND]: { type: 'Group', aliases: [{ type: 'Legal name', name: 'Band LLC' }] },          // a group: no legal name
};

(async () => {
    assert.deepStrictEqual(splitNames('A; B / C & D feat. E'), ['A', 'B', 'C', 'D', 'E']);

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vm-credits-'));
    const asked = [];
    const client = {
        host: 'musicbrainz.org',
        async _getJson(url) {
            asked.push(url);
            if (url.includes('/recording/')) return recording;
            const id = url.match(/artist\/([^?]+)/)[1];
            return artists[id] || null;
        },
    };
    const tagEditor = { async read() { return { tags: { musicbrainz_trackid: REC, composer: 'Someone Else', label: 'TDE', date: '2017-04-14' } }; } };
    const cachePath = path.join(dir, 'credits-cache.json');
    const cs = new CreditsService({ client, tagEditor, cachePath });
    const track = { id: 't1', filePath: path.join(dir, 'song.m4a'), title: 'LOVE.', artist: 'Kendrick Lamar' };

    const c = await cs.credits(track);
    assert.strictEqual(c.mbid, REC, 'the file\'s MusicBrainz tag gives the recording');
    assert.strictEqual(c.source, 'musicbrainz');
    const sec = Object.fromEntries(c.sections.map(s => [s.key, s]));
    assert.deepStrictEqual(c.sections.map(s => s.role), ['Performed by', 'Vocals', 'Musicians', 'Music by', 'Lyrics by', 'Produced by'], 'sections in rolling order; an unknown type ignored');
    assert.deepStrictEqual(sec.performer.people, [{ name: 'Kendrick Lamar', legal: 'Kendrick Lamar Duckworth' }, { name: 'SZA', legal: 'Solána Imani Rowe' }]);
    assert.deepStrictEqual(sec.vocal.people.map(p => p.detail), ['lead vocals', 'vocals']);
    assert.deepStrictEqual(sec.instrument.people, [{ name: 'Sounwave', detail: 'guitar, bass guitar' }], 'one line per person, a legal name equal to the shown one left out');
    assert.deepStrictEqual(sec.producer.people, [{ name: 'Sounwave' }, { name: 'The Band', detail: 'co-producer' }], 'a group has no legal name');
    assert.deepStrictEqual(sec.composer.people, [{ name: 'Kendrick Lamar', legal: 'Kendrick Lamar Duckworth' }], 'MusicBrainz composers win over the composer tag');
    assert.deepStrictEqual(sec.lyricist.people, [{ name: 'K. Duckworth', legal: 'Kendrick Lamar Duckworth' }], 'the credited name is shown');
    assert.deepStrictEqual([c.label, c.year], ['TDE', '2017']);
    assert.strictEqual(asked.length, 1 + 4, 'the recording, then each artist once');

    // cached: a second open asks nothing, even from a new instance reading the file
    await cs.credits(track);
    assert.strictEqual(asked.length, 5);
    await new Promise(r => setTimeout(r, 2100));
    assert.ok(fs.existsSync(cachePath), 'the cache is written');
    const again = new CreditsService({ client, tagEditor, cachePath });
    const c2 = await again.credits(track);
    assert.deepStrictEqual(c2.sections, c.sections);
    assert.strictEqual(asked.length, 5, 'read from the cache file');

    // no MusicBrainz id, no mirror: the file's tags alone
    const tagsOnly = new CreditsService({ client: null, tagEditor: { async read() { return { tags: { composer: 'A. Writer / B. Writer', producer: 'P' } }; } } });
    const t = await tagsOnly.credits({ id: 't2', filePath: path.join(dir, 'none.mp3'), artist: 'Band' });
    assert.strictEqual(t.source, 'tags');
    assert.deepStrictEqual(t.sections.map(s => [s.role, s.people.map(p => p.name).join(' | ')]),
        [['Performed by', 'Band'], ['Music by', 'A. Writer | B. Writer'], ['Produced by', 'P']]);

    // musicbrainz.org down: the tags still answer
    const down = new CreditsService({ client: { host: 'musicbrainz.org', async _getJson() { throw new Error('timeout'); } }, tagEditor });
    const d = await down.credits(track);
    assert.strictEqual(d.source, 'tags');
    assert.deepStrictEqual(d.sections.find(s => s.key === 'composer').people, [{ name: 'Someone Else' }]);

    // the mirror has the export's credit tables (vault-raggae v0.56.0): musicbrainz.org is never asked
    const sqls = [];
    const localDb = {
        isAvailable: true,
        async query(sql, params) {
            sqls.push(sql);
            if (/FROM mb_meta/.test(sql)) return [{ value: '1' }];
            if (/FROM recordings WHERE gid/.test(sql)) return params[0] === REC ? [{ id: 100, ac: 10 }] : [];
            if (/FROM artist_credit_names/.test(sql)) return [{ credited: 'Kendrick Lamar', gid: KL, name: 'Kendrick Lamar' }];
            if (/FROM l_artist_recording/.test(sql)) return [
                { type: 'producer', gid: PROD, name: 'Sounwave', credit: null, attrs: null },
                { type: 'vocal', gid: SZA, name: 'SZA', credit: null, attrs: 'background vocals' },
            ];
            if (/FROM l_recording_work/.test(sql)) return [{ type: 'writer', gid: KL, name: 'Kendrick Lamar', credit: 'K. Duckworth', attrs: null }];
            if (/artist_legal_names/.test(sql)) return [
                { gid: KL, type: 'Person', legal: 'Kendrick Lamar Duckworth', prim: 1 },
                { gid: SZA, type: 'Person', legal: 'Solána Imani Rowe', prim: 0 },
                { gid: PROD, type: 'Person', legal: null, prim: null },
            ];
            return [];
        },
    };
    const remote = [];
    const local = new CreditsService({ client: { host: 'musicbrainz.org', async _getJson(u) { remote.push(u); return null; } }, localDb, tagEditor });
    const l = await local.credits(track);
    assert.deepStrictEqual(remote, [], 'nothing asked of musicbrainz.org');
    assert.deepStrictEqual(l.sections.map(x => [x.role, x.people.map(p => `${p.name}${p.legal ? ` (${p.legal})` : ''}${p.detail ? ` [${p.detail}]` : ''}`).join(' | ')]), [
        ['Performed by', 'Kendrick Lamar (Kendrick Lamar Duckworth)'],
        ['Vocals', 'SZA (Solána Imani Rowe) [background vocals]'],
        ['Written by', 'K. Duckworth (Kendrick Lamar Duckworth)'],
        ['Produced by', 'Sounwave'],
    ]);
    assert.strictEqual(sqls.filter(q => /artist_legal_names/.test(q)).length, 1, 'every legal name in one query');

    // the gateway restarting (query gives [] and the back-off starts): not remembered as "no credit tables"
    const flaky = { isAvailable: true, down: true, async query(sql, params) {
        if (this.down) { this.isAvailable = false; return []; }
        return localDb.query(sql, params);
    } };
    const during = new CreditsService({ client: null, localDb: flaky, tagEditor });
    assert.strictEqual(await during._local(), false);
    flaky.down = false; flaky.isAvailable = true;
    assert.strictEqual(await during._local(), true, 'asked again once the gateway answers, not 10 min later');

    fs.rmSync(dir, { recursive: true, force: true });
    console.log('✓ credits: MusicBrainz sections with legal names, tags as fallback, cached');
})().catch((err) => { console.error(err); process.exit(1); });
