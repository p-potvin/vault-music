#!/usr/bin/env node
/** Artists shown as "A, B" (src/services/artist-names.js): real names stay whole, by the MusicBrainz credit. */
const assert = require('assert');
const { ArtistNames } = require('../src/services/artist-names');

// credit: [uses, [artist, join], ...]
const CREDITS = [['Simon & Garfunkel', 500, ['Simon & Garfunkel', '']], ['Simon & Garfunkel', 0, ['Simon', ' & '], ['Garfunkel', '']],
    ['Earth, Wind & Fire', 500, ['Earth, Wind & Fire', '']], ['Future & Young Thug', 18, ['Future', ' & '], ['Young Thug', '']],
    ['Whitney Houston & Kygo', 1, ['Whitney Houston', ' & '], ['Kygo', '']],
    ...['AC/DC', 'Don Toliver', 'Swedish House Mafia', 'The Weeknd', 'Moojo', 'Quavo', 'Drake'].map(n => [n, 9, [n, '']]), ['Quavo & Offset', 2, ['Quavo', ' & '], ['Offset', '']]];
(async () => {
    let reads = 0;
    const read = async (sql, names) => {
        reads++;
        const want = new Set(names.map(n => n.toLowerCase()));
        return CREDITS.flatMap(([name, uses, ...parts], id) => (want.has(name.toLowerCase()) ? parts.map(([part, joined], position) => ({ id, name, uses, position, part, joined })) : []));
    };
    const a = new ArtistNames({ read });
    const names = ['Simon & Garfunkel', 'Earth, Wind & Fire', 'Future & Young Thug', 'WHITNEY HOUSTON & Kygo', 'Young Thug;21 Savage; Doe Boy', 'Rich The Kid feat. Quavo & Offset',
        'Swedish House Mafia, The Weeknd & Moojo', 'Earth, Wind & Fire & Drake', 'Nobody & Noone', 'AC/DC', 'Drake/Don Toliver', 'Drake/Nobody', 'Tyler, The Creator', 'Drake'];
    const want = { 'Drake/Don Toliver': 'Drake, Don Toliver', 'Future & Young Thug': 'Future, Young Thug', 'WHITNEY HOUSTON & Kygo': 'WHITNEY HOUSTON, Kygo', 'Young Thug;21 Savage; Doe Boy': 'Young Thug, 21 Savage, Doe Boy',
        'Rich The Kid feat. Quavo & Offset': 'Rich The Kid feat. Quavo, Offset', 'Swedish House Mafia, The Weeknd & Moojo': 'Swedish House Mafia, The Weeknd, Moojo' };
    const got = await a.show(names);
    assert.strictEqual(got['Earth, Wind & Fire & Drake'], undefined, 'not sure where the name ends: left as written');
    assert.deepStrictEqual(got, want);
    const before = reads;
    await a.show(names);
    assert.strictEqual(reads, before, 'kept');
    const down = new ArtistNames({ read: async () => { throw new Error('gateway down'); } });
    assert.deepStrictEqual(await down.show(['A & B', 'A;B']), { 'A;B': 'A, B' }, 'no answer: only what needs none');
    console.log('✓ artist names: one way to show them, real names whole');
})().catch((err) => { console.error(err); process.exit(1); });
