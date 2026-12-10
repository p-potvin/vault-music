#!/usr/bin/env node
/**
 * Two failures read on the PC on Wed 09 Dec 2026. No network.
 *  - "Request missing albums" grouped a playlist by each track's credit: HEROES & VILLAINS became 13 "albums" (one per
 *    featured artist) and the requests asked for "Playboi Carti & Travis Scott - MUSIC", which exists nowhere.
 *  - Torrent searches sent "Atmosphere – La vida" as typed: indexers match words, the dash matched nothing real.
 */
const assert = require('assert');

const { primaryArtist, albumArtist, searchQuery } = require('../src/services/names');
const { LocalDownloadReconstructor } = require('../src/services/local-download-reconstructor');

// ── the album's artist from its tracks' credits ──
assert.strictEqual(albumArtist(['Metro Boomin & 21 Savage', 'Metro Boomin', 'Metro Boomin, Future & Chris Brown']), 'Metro Boomin');
assert.strictEqual(albumArtist(['Tyler, The Creator', 'Tyler, The Creator & Kali Uchis']), 'Tyler, The Creator',
    'a comma inside the name is not a split');
assert.strictEqual(albumArtist(['Playboi Carti & Future', 'Playboi Carti, Young Thug & Ty Dolla $ign']), 'Playboi Carti',
    'no solo track: the primary artist');
assert.strictEqual(albumArtist(['Simon & Garfunkel']), 'Simon & Garfunkel', 'one credit is kept whole');
assert.strictEqual(albumArtist(['Metro Boomin', 'Metro Boominx']), 'Metro Boomin', 'a prefix must end on a word');
assert.strictEqual(albumArtist([]), '');
assert.strictEqual(primaryArtist('A$AP Rocky feat. Drake'), 'A$AP Rocky');

// ── torrent queries ──
for (const [typed, sent] of [
    ['Atmosphere – La vida', 'Atmosphere La vida'],                 // en dash
    ['Atmosphere — La vida local', 'Atmosphere La vida local'],     // em dash
    ['Atmosphere - La vida local', 'Atmosphere La vida local'],     // spaced hyphen as a separator
    ['Jay-Z – The Blueprint', 'Jay-Z The Blueprint'],               // in-word hyphens stay
    ['Wu-Tang Clan  -  Enter the Wu‐Tang', 'Wu-Tang Clan Enter the Wu Tang'],
    ['Guns N’ Roses “Appetite”', 'Guns N\' Roses "Appetite"'],
    ['  -  ', ''],
    [null, ''],
]) assert.strictEqual(searchQuery(typed), sent, typed);

// ── missing-album suggestions: one album per record, whatever its tracks' credits ──
const rec = Object.create(LocalDownloadReconstructor.prototype);
const hv = (artist, title) => ({ artist, title, album: 'HEROES & VILLAINS' });
const playlist = {
    name: 'test',
    tracks: [
        hv('Metro Boomin', 'On Time'), hv('Metro Boomin & 21 Savage', 'Umbrella'), hv('Metro Boomin & A$AP Rocky', 'Feel The Fiyaaaah'),
        hv('Metro Boomin, Future & Chris Brown', 'Superhero'), hv('Metro Boomin, The Weeknd & 21 Savage', 'Creepin\''),
        { artist: 'Playboi Carti & Travis Scott', title: 'FINE SHIT', album: 'MUSIC' },
        { artist: 'Playboi Carti & Future', title: 'TRIM', album: 'MUSIC' },
        { artist: 'Someone Else', title: 'x', album: 'MUSIC' },          // another artist's MUSIC stays apart
    ],
};
const library = [
    { artist: 'Metro Boomin & 21 Savage', title: 'Umbrella', album: 'HEROES & VILLAINS' },   // owned under its full credit
    { artist: 'Metro Boomin', title: 'Superhero', album: 'HEROES & VILLAINS' },              // owned under the primary artist
];
const out = rec.buildSuggestions(playlist, library, { maxAlbums: 10 });
const byName = Object.fromEntries(out.albums.map(a => [`${a.artist} | ${a.album}`, a]));
assert.deepStrictEqual(Object.keys(byName).sort(), ['Metro Boomin | HEROES & VILLAINS', 'Playboi Carti | MUSIC', 'Someone Else | MUSIC']);
assert.strictEqual(byName['Metro Boomin | HEROES & VILLAINS'].totalTracks, 5);
assert.strictEqual(byName['Metro Boomin | HEROES & VILLAINS'].missingCount, 3, 'Umbrella and Superhero are owned');
assert.strictEqual(byName['Metro Boomin | HEROES & VILLAINS'].alreadyInLibrary, true);
assert.strictEqual(byName['Playboi Carti | MUSIC'].missingCount, 2);

console.log('✓ album artist from track credits; torrent queries without dashes; one suggestion per album');
