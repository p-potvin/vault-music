#!/usr/bin/env node
/** Artists shown as "A, B", each apart (src/services/artist-names.js): real names stay whole, by the MusicBrainz credit. */
const assert = require('assert');
const { ArtistNames } = require('../src/services/artist-names');

// credit: [uses, [artist, join], ...]
const CREDITS = [['Simon & Garfunkel', 500, ['Simon & Garfunkel', '']], ['Simon & Garfunkel', 0, ['Simon', ' & '], ['Garfunkel', '']],
    ['Earth, Wind & Fire', 500, ['Earth, Wind & Fire', '']], ['Future & Young Thug', 18, ['Future', ' & '], ['Young Thug', '']],
    ['Whitney Houston & Kygo', 1, ['Whitney Houston', ' & '], ['Kygo', '']],
    ...['AC/DC', 'Don Toliver', 'Swedish House Mafia', 'The Weeknd', 'Moojo', 'Quavo', 'Drake'].map(n => [n, 9, [n, '']]), ['Quavo & Offset', 2, ['Quavo', ' & '], ['Offset', '']],
    ['Tyler, The Creator', 400, ['Tyler, The Creator', '']], ['Sleeping With Sirens', 90, ['Sleeping With Sirens', '']], ['Tom Jones with Drake', 2, ['Tom Jones', ' with '], ['Drake', '']],
    ['Metro Boomin, Drake', 0, ['Metro Boomin, Drake', '']], ['Ab‐Soul', 80, ['Ab‐Soul', '']], ['Florence & the Machine', 4, ['Florence & the Machine', '']], ['Florence', 500, ['Florence', '']], ['the Machine', 500, ['the Machine', '']],
    ['Quavo & Drake', 5, ['Quavo & Drake', '']]].map(c => (['Quavo', 'Drake'].includes(c[0]) ? [c[0], 300, ...c.slice(2)] : c));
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
        'Rich The Kid feat. Quavo & Offset': 'Rich The Kid, Quavo, Offset', 'Swedish House Mafia, The Weeknd & Moojo': 'Swedish House Mafia, The Weeknd, Moojo' };
    const got = await a.show(names);
    assert.strictEqual(got['Earth, Wind & Fire & Drake'], undefined, 'not sure where the name ends: left as written');
    assert.deepStrictEqual(got, want);
    const lists = await a.lists(['Metro Boomin, Drake', "Drake/Ab-Soul", 'Florence & the Machine', 'Quavo & Drake', 'Drake', 'Tyler, The Creator', 'Quavo, Drake', 'Quavo, Somebody New', 'Nobody, Noone', 'Offspring, The', 'Quavo (feat. Drake)', 'Quavo Ft. Tyler, The Creator',
        'Sleeping With Sirens', 'Tom Jones with Drake', 'Drake and Quavo', 'Little Feat & Friends', 'Drake;drake', 'Simon & Garfunkel']);
    assert.deepStrictEqual(lists, { 'Metro Boomin, Drake': ['Metro Boomin', 'Drake'], 'Drake/Ab-Soul': ['Drake', 'Ab-Soul'], 'Quavo & Drake': ['Quavo', 'Drake'],
        'Quavo, Drake': ['Quavo', 'Drake'], 'Quavo, Somebody New': ['Quavo', 'Somebody New'], 'Quavo (feat. Drake)': ['Quavo', 'Drake'],
        'Quavo Ft. Tyler, The Creator': ['Quavo', 'Tyler, The Creator'], 'Tom Jones with Drake': ['Tom Jones', 'Drake'], 'Drake;drake': ['Drake'] }, 'each artist apart; not sure: one, as written');
    const before = reads;
    await a.show(names);
    assert.strictEqual(reads, before, 'kept');
    const down = new ArtistNames({ read: async () => { throw new Error('gateway down'); } });
    assert.deepStrictEqual(await down.show(['A & B', 'A;B']), { 'A;B': 'A, B' }, 'no answer: only what needs none');
    console.log('✓ artist names: one way to show them, real names whole');
})().catch((err) => { console.error(err); process.exit(1); });
