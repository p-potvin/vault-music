#!/usr/bin/env node
/**
 * The search box's query language (src/public/search-query.js, phase 7): a table of queries -> what they mean, and
 * which songs of a small library they find. No network.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const Q = require('../src/public/search-query');

// the desktop's copy is the same file
const a = fs.readFileSync(path.join(__dirname, '..', 'src', 'public', 'search-query.js'), 'utf8').replace(/\r\n/g, '\n');
const b = fs.readFileSync(path.join(__dirname, '..', 'desktop', 'renderer', 'js', 'search-query.js'), 'utf8').replace(/\r\n/g, '\n');
assert.strictEqual(a, b, 'desktop/renderer/js/search-query.js must be a copy of src/public/search-query.js');

const NOW = new Date(2026, 11, 6, 12, 0, 0).getTime();
const DAY = 86400000;
const P = (q, o = {}) => Q.parse(q, { now: NOW, ...o });
const terms = (q) => P(q).clauses.map(c => c.any.map(t => t.kind === 'text' ? `${t.negated ? '-' : ''}${t.exact ? `"${t.text}"` : t.text}` : `${t.negated ? '-' : ''}${t.field}:${JSON.stringify(t.values)}`).join(' | '));

// ── parsing ──
const table = [
    ['daft punk', ['daft', 'punk']],
    ['"daft punk"', ['"daft punk"']],
    ['-"live version" one', ['-"live version"', 'one']],
    ['a:"daft punk" al:discovery', ['artist:["daft punk"]', 'album:["discovery"]']],
    ['g:rock,punk -g:pop', ['genre:["rock","punk"]', '-genre:["pop"]']],
    ['a:tool | a:chevelle', ['artist:["tool"] | artist:["chevelle"]']],
    ['!!!', ['!!!']],                                    // the band, not a negation
    ['Re: Stacks', ['Re:', 'Stacks']],                   // an unknown key is a word
    ['3:30', ['3:30']],
    ['1999', ['1999']],                                  // never promoted to a year
    ['y:2002', ['year:[{"op":"=","value":2002}]']],
    ['y:2000..2005', ['year:[{"op":"between","value":2000,"endValue":2005}]']],
    ['y:>2015', ['year:[{"op":">","value":2015}]']],
    ['plays:0', ['plays:[{"op":"=","value":0}]']],
    ['dur:<3m', ['duration:[{"op":"<","value":180}]']],
    ['dur:4m..6m', ['duration:[{"op":"between","value":240,"endValue":360}]']],
    ['dur:>=3:30', ['duration:[{"op":">=","value":210}]']],
    ['has:lyrics -has:cover', ['has:["lyrics"]', '-has:["cover"]']],
    ['t:leaving', ['title:["leaving"]']],
];
for (const [q, want] of table) assert.deepStrictEqual(terms(q), want, q);

// scope and mode tokens; the pill
let p = P('cat: sem: y:2002 g:rock ~melancholic late night');
assert.strictEqual(p.scope, 'catalog');
assert.strictEqual(p.mode, 'meaning');
assert.strictEqual(p.meaningText, 'late night melancholic');
assert.ok(p.needsMeaning);
assert.ok(!('all' in Q.FIELDS) && P('all: x').scope === 'library', 'there is no all:');
assert.deepStrictEqual(terms('all: x'), ['all:', 'x']);
assert.deepStrictEqual(Q.describe(P('punk')), { where: 'Lib', how: 'Words', hint: 'Enter adds meaning' });
assert.deepStrictEqual(Q.describe(P('cat: h: punk')), { where: 'Catalog', how: 'Hybrid', hint: 'Enter to search' });

// zero inference: only filters, the sound model is never asked, whatever the mode
for (const q of ['y:2002 g:rock', 'h: y:2002', 'sem: a:tool', '-punk']) assert.strictEqual(P(q).needsMeaning, false, q);
assert.strictEqual(P('w: punk').needsMeaning, false, 'words only');

// a bare year is suggested, not used
p = P('prince 1999');
assert.deepStrictEqual(p.suggestions, [{ label: 'Filter by year:1999', replace: { start: 7, end: 11, text: 'y:1999' } }]);
assert.strictEqual(P('"1999"').suggestions.length, 0);

// errors and spans
p = P('y:abc has:wings sort:loudness');
assert.strictEqual(p.errors.length, 3);
assert.deepStrictEqual(p.spans.map(s => s.type), ['error', 'error', 'error']);
p = P('lib: a:"daft punk" -g:pop | "one more" y:');
assert.deepStrictEqual(p.spans.map(s => [s.type, s.start, s.end]), [['scope', 0, 4], ['predicate', 5, 18], ['predicate', 19, 25], ['or', 26, 27], ['text', 28, 38], ['incomplete', 39, 41]]);
assert.deepStrictEqual(P('sort:-plays').sort, { field: 'plays', dir: 'desc' });

// autocomplete
assert.deepStrictEqual(Q.complete('g', 1).map(c => c.label), ['g:']);
assert.deepStrictEqual(Q.complete('punk ha', 7).map(c => c.label), ['has:']);
assert.deepStrictEqual(Q.complete('has:ly', 6).map(c => c.label), ['has:lyrics']);
assert.deepStrictEqual(Q.complete('sort:-p', 7).map(c => c.label), ['sort:-plays']);

// ── matching ──
const songs = [
    { id: 1, title: 'One More Time', artist: 'Daft Punk', album: 'Discovery', genre: 'House', year: 2001, duration: 320, plays: 40, added: NOW - 2 * DAY, lyrics: 'synced', cover: true, embedded: true },
    { id: 2, title: 'Digital Love', artist: 'Daft Punk', album: 'Discovery', genre: 'House', year: 2001, duration: 301, plays: 0, added: NOW - 400 * DAY, lyrics: 'found', cover: true },
    { id: 3, title: 'Schism', artist: 'TOOL', album: 'Lateralus', genre: 'Rock', year: 2001, duration: 403, plays: 12, added: new Date(2026, 10, 5).getTime(), lyrics: 'missing', favorite: true },
    { id: 4, title: 'The Red', artist: 'Chevelle', album: 'Wonder What\'s Next', genre: 'Rock, Metal', year: 2002, duration: 237, plays: 3, added: NOW - 40 * DAY },
    { id: 5, title: '1999', artist: 'Prince', album: '1999', genre: 'Pop', year: 1982, duration: 379, plays: 1, added: NOW - 50 * DAY },
    { id: 6, title: 'Myth Takes', artist: '!!!', album: 'Myth Takes', genre: 'Dance Punk', year: 2007, duration: 260, plays: 0, added: NOW - 1 * DAY },
    { id: 7, title: 'Live Forever (Live Version)', artist: 'Oasis', album: 'Live', genre: 'Rock', year: 1995, duration: 280, plays: 2, added: NOW - 5 * DAY },
];
const find = (q) => songs.filter(s => Q.matches(P(q), s, { now: NOW })).map(s => s.id);
const want = [
    ['daft punk', [1, 2]],
    ['DAFT PÜNK', [1, 2]],
    ['"one more"', [1]],
    ['a:tool | a:chevelle', [3, 4]],
    ['a:"daft punk" -t:digital', [1]],
    ['a:daft', [1, 2]],
    ['a:"daft"', []],                      // quoted: the whole name
    ['g:rock,metal', [3, 4, 7]],
    ['g:rock -g:metal', [3, 7]],
    ['1999', [5]],                          // the song and album called 1999, not the year
    ['y:2001', [1, 2, 3]],
    ['y:2000..2002', [1, 2, 3, 4]],
    ['y:>2001', [4, 6]],
    ['plays:0', [2, 6]],
    ['plays:>10', [1, 3]],
    ['dur:<4m', [4]],
    ['dur:4m..6m', [1, 2, 6, 7]],
    ['d:<7d', [1, 6, 7]],
    ['d:>30d', [2, 3, 4, 5]],
    ['d:2026-11', [3]],
    ['d:2026-11-05', [3]],
    ['has:lyrics', [1, 2]],
    ['has:synced', [1]],
    ['-has:lyrics', [3, 4, 5, 6, 7]],
    ['has:cover', [1, 2]],
    ['has:embedding', [1]],
    ['has:favorite', [3]],
    ['!!!', [6]],
    ['-"live version" rock', [3, 4]],
    ['punk', [1, 2, 6]],
    ['lib: w: y:2001 g:house', [1, 2]],
];
for (const [q, ids] of want) assert.deepStrictEqual(find(q), ids, q);

// sort
const order = (q) => Q.sortSongs(P(q), songs.filter(s => Q.matches(P(q), s, { now: NOW }))).map(s => s.id);
assert.deepStrictEqual(order('a:"daft punk" sort:-plays'), [1, 2]);
assert.deepStrictEqual(order('y:2001 sort:title'), [2, 1, 3]);
assert.deepStrictEqual(order('d:<7d sort:-added'), [6, 1, 7]);
assert.strictEqual(Q.rank(P('one more time'), songs[0]), 0);

// ── the catalog request ──
let c = Q.catalogRequest(P('cat: a:"daft punk" y:2001 g:house discovery'));
assert.strictEqual(c.q, 'daft punk discovery');
assert.deepStrictEqual(c.params, { year_min: 2001, year_max: 2001, genre: 'house' });
assert.deepStrictEqual(c.after.clauses.map(x => x.any[0].field), ['artist'], 'the artist is checked on the answers');
c = Q.catalogRequest(P('cat: y:>2015 g:rock,punk plays:0'));
assert.strictEqual(c.q, '');
assert.deepStrictEqual(c.params, { year_min: 2016 });
assert.deepStrictEqual(c.unsupported, ['plays']);

console.log(`✓ search query: ${table.length + want.length} queries parsed and matched; scope, mode, zero inference, no year guessing, autocomplete, catalog filters`);
