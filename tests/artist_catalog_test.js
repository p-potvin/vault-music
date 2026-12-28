#!/usr/bin/env node
/** An artist's page from the catalog: the server's part (src/services/artist-catalog.js) and the library laid over it
 *  (desktop/renderer/js/artist-page.js `sectionsOf`). */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { ArtistCatalog } = require('../src/services/artist-catalog');

(async () => {
    // ── who, among artists of one name ──
    const release = (rg, title, name, extra = {}) => ({ rg, title, type: 'Album', gy: 2010, gm: 11, gd: 22, gid: `${rg}-${name}`, name, y: 2010, m: 11, d: 22, artist: 'Kanye West', guest: 0, songs: 13, ...extra });
    const groups = [release('g1', 'Dark Fantasy', 'Dark Fantasy'), release('g1', 'Dark Fantasy', 'Dark Fantasy', { gid: 'early', y: 2009, m: null, d: null }), release('g1', 'Dark Fantasy', 'Dark Fantasy', { songs: 15 }),
        release('g1', 'Dark Fantasy', 'Dark Fantasy (Deluxe Edition)', { songs: 14 }), release('g2', 'Late', 'Late', { gy: 2005, type: 'EP' }), release('g3', 'Live at Home', 'Live at Home', { gy: 2011 }),
        release('g4', 'Ego', 'Ego', { type: 'Single', gy: 2025, guest: 1, artist: 'Upstates feat. Ye' })];
    let reads = [];
    let votes = [{ id: 2, songs: 5 }];
    const read = async (sql, params) => {
        reads.push(params);
        if (sql.includes('FROM artist_credits ac')) return params.includes('Nobody') ? [] : [{ id: 1, gid: 'a1', name: 'Kanye West', uses: 500 }, { id: 2, gid: 'a2', name: 'Ye', uses: 3 }];
        if (sql.includes('FROM recordings r JOIN')) return votes;
        return params[0] === 2 ? groups : [];
    };
    const library = { tracks: [{ id: 't1', artist: 'Kanye West feat. Drake', recordingMbid: 'r1' }, { id: 't2', artist: 'Drake', recordingMbid: 'r2' }, { id: 't3', artist: 'Jay-Z & Kanye West' }] };
    const catalog = new ArtistCatalog({ read, library });
    const got = await catalog.open('Kanye West');
    assert.strictEqual(got.artist.gid, 'a2', "the one the library's songs are by, not the most credited of that name");
    assert.deepStrictEqual(got.groups.map(g => [g.rg_mbid, g.kind, g.other, g.guest]), [['g4', 'single', false, true], ['g3', 'album', true, false], ['g1', 'album', false, false], ['g2', 'ep', false, false]], 'newest first');
    assert.deepStrictEqual(got.groups[2].editions, [{ title: 'Dark Fantasy', release_mbid: 'early', date: '2009', songs: 13 }, { title: 'Dark Fantasy (Deluxe Edition)', release_mbid: 'g1-Dark Fantasy (Deluxe Edition)', date: '2010-11-22', songs: 14 }],
        'an edition once: its first release, the number of songs most of them have');
    assert.deepStrictEqual(catalog.songs('Kanye West').map(t => t.id), ['t1', 't3']);
    const n = reads.length;
    await catalog.open('kanye west');
    assert.strictEqual(reads.length, n, 'kept');
    assert.strictEqual(await catalog.open('Nobody'), null);
    votes = [];
    assert.strictEqual((await new ArtistCatalog({ read, library: { tracks: [] } }).open('Kanye West')).artist.gid, 'a1', 'no matched song: the most credited');
    let down = true;
    const shaky = new ArtistCatalog({ read: async (...a) => { if (down) throw new Error('down'); return read(...a); }, library });
    await assert.rejects(shaky.open('Kanye West'), /down/);
    down = false;
    assert.ok(await shaky.open('Kanye West'), 'a failure is not kept');

    // ── the library over it ──
    const normKey = (v) => String(v || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\([^()]*\)|\[[^[\]]*\]/g, ' ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
    const window = { addEventListener() {} };
    const ctx = vm.createContext({ window, normKey, albumNameKey: require('../desktop/renderer/js/album-name')(normKey), musicTitleOf: (i) => i.title,
        artistsOf: (c) => String(c || '').split(', ').filter(Boolean), artistText: (c) => c });
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../desktop/renderer/js/artist-page.js'), 'utf8'), ctx);
    const song = (title, album, extra = {}) => ({ title, album, artist: 'Ye', path: `C:\\${title}`, ...extra });
    const group = (rg_mbid, title, kind, year, editions = [title], extra = {}) => ({ rg_mbid, title, kind, year, date: String(year), artist: 'Ye', other: false, guest: false, editions: editions.map(t => ({ title: t, release_mbid: `${rg_mbid}:${t}` })), ...extra });
    const sections = window.ArtistPage.sectionsOf('Ye', [
        song('Two', 'Fantasy', { track: 2 }), song('One', 'Fantasy', { track: 1 }), song('One', 'Fantasy (Deluxe Edition)'), song('King', 'Bully - Deluxe'),
        song('Runaway', 'Runaway - Single'), song('Tape', 'Home Tape', { year: 2001 }), song('Verse', 'Their Album', { artist: 'Pusha, Ye', album_artist: 'Pusha' }),
        song('Both', 'Together', { artist: 'Jay, Ye', album_artist: 'Jay, Ye', year: 2011 }), song('Loose', null)],
        [group('f', 'Fantasy', 'album', 2010, ['Fantasy', 'Fantasy (Deluxe Edition)']), group('b', 'Bully', 'album', 2025), group('r', 'Runaway', 'single', 2010), group('ra', 'Runaway', 'album', 2009),
            group('n', 'Not Here', 'album', 2020), group('l', 'Live', 'album', 2015, ['Live'], { other: true })]);
    const seen = Object.fromEntries(sections.map(s => [s.id, s.list.map(g => `${g.title}: ${g.here.map(a => `${a.title} ${a.items.map(i => i.title).join('/')}`).join(', ') || '-'}`)]));
    assert.deepStrictEqual(JSON.parse(JSON.stringify(seen)), {
        album: ['Bully: Bully - Deluxe King', 'Not Here: -', 'Together: Together Both', 'Fantasy: Fantasy One/Two, Fantasy (Deluxe Edition) One', 'Runaway: -', 'Home Tape: Home Tape Tape'],
        single: ['Runaway: Runaway - Single Runaway'], other: ['Live: -'], guest: ['Their Album: Their Album Verse'], loose: ['Other songs: Other songs Loose'],
    }, 'an album once with its editions; what the catalog does not know stays; a guest spot apart');
    console.log('✓ artist page: the catalog, with the library over it');
})().catch((err) => { console.error(err); process.exit(1); });
