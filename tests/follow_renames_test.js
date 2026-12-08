#!/usr/bin/env node
/**
 * Favorites follow a renamed folder (src/services/follow-renames.js): between two scans by file name, size and date;
 * after a restart by file name plus the one folder name left as it was. Ambiguous cases are left alone.
 */
const assert = require('assert');
const { detectMoves, followPaths } = require('../src/services/follow-renames');

const W = (p) => p.replace(/\//g, '\\');   // written with / here, Windows paths in the library
const T = (p, size = 100, at = '2026-12-01T00:00:00Z') => ({ filePath: W(p), fileName: p.split('/').pop(), fileSize: size, lastModified: new Date(at) });

// between two scans: the artist folder renamed
const before = [T('G:/Music/Bad Nmae/Album/01 Song.mp3'), T('G:/Music/Bad Nmae/Album/02 Other.mp3', 200), T('G:/Music/X/Y/01 Intro.mp3', 5)];
const after = [T('G:/Music/Good Name/Album/01 Song.mp3'), T('G:/Music/Good Name/Album/02 Other.mp3', 200), T('G:/Music/X/Y/01 Intro.mp3', 5)];
const moves = detectMoves(before, after);
assert.strictEqual(moves.size, 2);
assert.strictEqual(moves.get(W('g:/music/bad nmae/album/01 song.mp3')), W('G:/Music/Good Name/Album/01 Song.mp3'));
assert.strictEqual(detectMoves([], after).size, 0, 'the first scan moves nothing');

let r = followPaths([W('G:/Music/Bad Nmae/Album/01 Song.mp3'), W('G:/Music/X/Y/01 Intro.mp3')], after, moves);
assert.deepStrictEqual(r.favorites, [W('G:/Music/Good Name/Album/01 Song.mp3'), W('G:/Music/X/Y/01 Intro.mp3')]);
assert.strictEqual(r.changed, 1);

// two files alike that both moved: neither is guessed
const twins = detectMoves([T('A/a/x.mp3'), T('A/b/x.mp3')], [T('B/a2/x.mp3'), T('B/b2/x.mp3')]);
assert.strictEqual(twins.size, 0);

// after a restart: no moves known, the album folder renamed (the artist folder kept)
const lib = [T('G:/Music/Artist/Fixed Title/01 Song.mp3'), T('G:/Music/Someone/Else/01 Song.mp3')];
r = followPaths([W('G:/Music/Artist/Wrong Title/01 Song.mp3')], lib);
assert.deepStrictEqual(r.favorites, [W('G:/Music/Artist/Fixed Title/01 Song.mp3')]);
// both folders renamed at once: no folder left to tell the two "01 Song.mp3" apart
r = followPaths([W('G:/Music/Old/Older/01 Song.mp3')], lib);
assert.deepStrictEqual(r, { favorites: [W('G:/Music/Old/Older/01 Song.mp3')], changed: 0 });
// two candidates keeping a folder name: left alone
r = followPaths([W('G:/Music/Artist/Gone/01 Song.mp3')], [...lib, T('G:/Music/Artist/Other/01 Song.mp3')]);
assert.strictEqual(r.changed, 0);
// moved onto a song already a favorite: kept once
r = followPaths([W('G:/Music/Bad Nmae/Album/01 Song.mp3'), W('G:/Music/Good Name/Album/01 Song.mp3')], after, moves);
assert.deepStrictEqual(r.favorites, [W('G:/Music/Good Name/Album/01 Song.mp3')]);

console.log('✓ follow renames: favorites move with their songs, never on a guess');
