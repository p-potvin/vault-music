#!/usr/bin/env node
/**
 * One way to compare names (docs/PLAN-20261205-CATALOG-MATCHING.md, phase 6), with the real failures read on the PC
 * on Sun 06 Dec 2026: 16 artists (631 songs) and 10 albums (101 songs) were split by letter case alone. No network.
 */
const assert = require('assert');

const { nameKey, sameName, displayName } = require('../src/services/names');
const { LibraryService } = require('../src/services/library-service');
const { RequestService } = require('../src/services/request-service');

// ── the comparison ──
for (const [a, b] of [
    ['$uicideboy$', '$UICIDEBOY$'], ['$uicideboy$', '$Uicideboy$'], ['$uicideboy$', 'Suicideboys'],
    ['Mac Miller', 'MAC MILLER'], ['NoFx', 'NOFX'], ['Tyler, the Creator', 'Tyler, The Creator'],
    ['Yung Gravy, bbno$', 'Yung Gravy, Bbno$'], ['Lil Peep, Xxxtentacion', 'Lil Peep, XXXTENTACION'],
    ['In the Aeroplane Over the Sea', 'In The Aeroplane Over The Sea'], ['Go:od Am', 'GO:OD AM'], ['Riot!', 'RIOT!'],
    ['Beyoncé', 'Beyonce'], ['Kill Rock & Roll', "Kill Rock 'n' Roll"], ['A$AP Rocky', 'ASAP Rocky'], ['Ke$ha', 'Kesha'],
]) assert.ok(sameName(a, b), `${a} = ${b}`);
for (const [a, b] of [['宇多田ヒカル', '米津玄師'], ['バンド', 'ハンド'], ['Air', 'Aire'], ['', ''], [null, undefined]]) {
    assert.ok(!sameName(a, b), `${a} != ${b}`);
}
assert.strictEqual(nameKey('宇多田ヒカル'), '宇多田ヒカル', 'every script is kept (before: erased to "")');
assert.strictEqual(nameKey('Rock  &   Roll'), nameKey("Rock 'n' Roll"), 'any spacing around & and \'n\'');
// CodeQL: no pattern rescans a long run of spaces (the old /\s*&\s*|\s+'?n'?\s+/ took quadratic time on one)
for (const evil of [' '.repeat(200000) + 'x', ' '.repeat(100000) + 'n' + ' '.repeat(100000) + 'x']) {
    const t0 = Date.now();
    nameKey(evil);
    assert.ok(Date.now() - t0 < 500, `nameKey of ${evil.length} characters took ${Date.now() - t0} ms`);
}
assert.strictEqual(displayName(['MAC MILLER', 'Mac Miller']), 'Mac Miller', 'a tie goes to the spelling with lower case');
assert.strictEqual(displayName(['$UICIDEBOY$', '$Uicideboy$', '$uicideboy$', '$uicideboy$']), '$uicideboy$', 'the most common');

// ── the library: one artist and one album whatever the case ──
const lib = new LibraryService('X:/none', [], { remote: true });
const song = (n, artist, album, title) => ({ vw_id: `v${String(n).padStart(11, '0')}`, path: `G:/Music/$UICIDEBOY$/${album}/${title}.m4a`, artist, album, title });
lib._loadRemote([
    song(1, '$uicideboy$', 'STOP STARING AT THE SHADOWS', 'A'),
    song(2, '$uicideboy$', 'Sing Me a Lullaby, My Sweet Temptation', 'B'),
    song(3, '$Uicideboy$', 'I Want To Die In New Orleans', 'C'),
    song(4, '$UICIDEBOY$', 'I WANT TO DIE IN NEW ORLEANS', 'D'),
    song(5, 'Mac Miller', 'Swimming', 'E'),
    song(6, 'MAC MILLER', 'Swimming', 'F'),
    song(7, '!!!', 'Myth Takes', 'G'),
]);
assert.strictEqual(lib.artists.size, 3, 'three artists, not six');
assert.strictEqual(lib.getArtist('!!!').name, '!!!', 'a name with no letter is still an artist');
const boys = lib.getArtist('$UICIDEBOY$');
assert.ok(boys && boys === lib.getArtist('suicideboys'), 'found by any spelling');
assert.strictEqual(boys.name, '$uicideboy$');
assert.strictEqual(boys.trackCount, 4);
assert.strictEqual(boys.albumCount, 3, '"I Want To Die In New Orleans" in two cases is one album');
assert.deepStrictEqual(boys.spellings.sort(), ['$UICIDEBOY$', '$Uicideboy$', '$uicideboy$']);
assert.strictEqual(lib.getArtist('mac miller').trackCount, 2);
assert.strictEqual(lib.albums.size, 5);
assert.strictEqual(lib.listTracks({ artist: 'Suicideboys', limit: 50 }).total, 4, 'the artist page lists every spelling');
assert.strictEqual(lib.listTracks({ artist: 'mac', limit: 50 }).total, 2, 'a partial name still filters');

// ── requests: the same key ──
const rs = new RequestService({ qbit: {}, reconstructor: {}, storePath: require('path').join(require('os').tmpdir(), `vm-names-${process.pid}.json`), autoStart: false });
assert.strictEqual(rs._key('$UICIDEBOY$ - New World Depression'), rs._key('$uicideboy$ - NEW WORLD DEPRESSION'));
assert.notStrictEqual(rs._key('宇多田ヒカル'), '', 'a non-Latin request no longer matches every non-Latin torrent');

console.log('✓ names: one comparison for case, accents, $ and &, every script; one artist and album whatever the case');
