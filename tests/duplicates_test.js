#!/usr/bin/env node
/** Find duplicates (src/services/duplicates.js): copies by title and artist or album; other versions never. */
const assert = require('assert');
const { findDuplicates } = require('../src/services/duplicates');

const S = (id, file, title, artist, album, duration, fileSize = 10, origin = 'user_requested') => ({ id, filePath: `G:\\Music\\${file}`, title, artist, album, duration, fileSize, origin });
const got = findDuplicates([
    S('a1', 'Nas\\Illmatic\\01 One Love.m4a', 'One Love', 'Nas', 'Illmatic', 325, 10, 'catalog_requested'), S('a2', 'Nas\\Best Of\\07 One Love.mp3', 'One Love', 'Nas', 'Best Of', 326, 20),
    S('b1', 'X\\Album\\02 Song.m4a', 'Song', 'X', 'Album', 200), S('b2', 'Unknown Artist\\Album\\Song.m4a', 'Song', 'Unknown Artist', 'Album', 201),
    S('c1', 'Y\\A\\Tune.m4a', 'Tune', 'Y', 'A', 200), S('c2', 'Y\\A\\Tune (Live).m4a', 'Tune', 'Y', 'A', 200), S('c3', 'Y\\Live at Home\\Tune.m4a', 'Tune', 'Y', 'Live at Home', 200),
    S('c4', 'Y\\B\\Tune.m4a', 'Tune', 'Y', 'B', 209), S('c5', 'Y\\A\\Tune (Clean).m4a', 'Tune (Clean)', 'Y', 'A', 200), S('c6', 'Y\\A\\Tune (Remix).m4a', 'Tune (Remix)', 'Y', 'A', 200),
]);
assert.deepStrictEqual(got.map(g => g.songs.map(s => s.id)), [['a2', 'a1'], ['b1', 'b2']], 'the one asked for first; live, clean, remix and other lengths left out');
console.log('✓ duplicates: same song by title and artist or album; versions are not copies');
