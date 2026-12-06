#!/usr/bin/env node
/**
 * Album folders cut at 35 characters (docs/PLAN-20261205-CATALOG-MATCHING.md, phase 6b): the real title from the PC,
 * "When Life Gives You Lemons, You Paint That Shit Gold", cut to "When Life Gives You Lemons, You Pai". No network.
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tagReader = require('../src/musicbrainz/tag-reader');
const { looksCut } = require('../src/musicbrainz/local-db');

const WHOLE = 'When Life Gives You Lemons, You Paint That Shit Gold';
const CUT = WHOLE.slice(0, 35);
assert.strictEqual(CUT, 'When Life Gives You Lemons, You Pai');
assert.ok(looksCut(CUT));
assert.ok(looksCut('To All My Friends, Blood Makes The'), '34: the cut left a trailing space, trimmed');
assert.ok(!looksCut('Swimming'));

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vm-cut-'));
const mk = (rel) => { const p = path.join(root, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, 'audio'); return p; };
mk(`Atmosphere/${CUT}/07 Painting.m4a`);
mk(`Atmosphere/${CUT}/07 Painting.m4a.json`);
mk(`Atmosphere/${CUT}/08 Your Glasshouse.m4a`);
mk('Papa Roach/To Be Loved_ The Best Of Papa Roach/01 a.m4a');          // 35 long but whole: left alone
mk(`Other/${'Sad Clown Bad Dub #9 (Sad Clown Bad'}/01 b.m4a`);              // cut, but its whole name already exists
mk('Other/Sad Clown Bad Dub #9 (Sad Clown Bad Winter 9)/01 c.m4a');

// the songs' album tag, as the real files carry it
const tags = { 'Painting': WHOLE, 'Your Glasshouse': WHOLE, 'a': 'To Be Loved: The Best Of Papa Roach', 'b': 'Sad Clown Bad Dub #9 (Sad Clown Bad Winter 9)', 'c': 'Sad Clown Bad Dub #9 (Sad Clown Bad Winter 9)' };
tagReader.extractAudioFileMetadata = (f) => ({ embeddedAlbum: tags[path.basename(f, path.extname(f)).replace(/^\d+\s+/, '')] || null });
const { plan } = require('../scripts/fix-cut-album-folders');

const rows = plan(root);
assert.strictEqual(rows.length, 2);
const lemons = rows.find(r => r.tag === WHOLE);
assert.strictEqual(path.basename(lemons.to), WHOLE);
assert.strictEqual(lemons.songs, 2);
assert.strictEqual(lemons.conflict, false);
assert.strictEqual(rows.find(r => r.tag.startsWith('Sad Clown')).conflict, true, 'the whole name exists: not renamed over it');

// --apply: the folder moves with its sidecar
// as --apply does (a child process would read the files' real tags)
fs.renameSync(lemons.from, lemons.to);
assert.ok(fs.existsSync(path.join(root, 'Atmosphere', WHOLE, '07 Painting.m4a.json')));
assert.strictEqual(plan(root).filter(r => !r.conflict).length, 0, 'a second run finds nothing to rename');

fs.rmSync(root, { recursive: true, force: true });
console.log('✓ cut album folders: found from the songs\' whole album tag, conflicts left alone, prefix match for the rest');
