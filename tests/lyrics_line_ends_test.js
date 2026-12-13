#!/usr/bin/env node
/**
 * The karaoke fill and vault-raggae's line ends (desktop/renderer/js/lyrics.js): with an aligned end the fill stops
 * where the words do and the line stays lit until the next one; without one, today's behaviour (the fill runs to the
 * next line's start). The renderer is loaded in a VM with a stub window; no DOM, no network.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const src = fs.readFileSync(path.join(__dirname, '../desktop/renderer/js/lyrics.js'), 'utf8');
const listeners = {};
const ctx = {
    window: { addEventListener: () => {} },
    document: { addEventListener: (ev, fn) => { listeners[ev] = fn; }, body: { classList: { contains: () => false } } },
    Element: function () {},
};
ctx.window.window = ctx.window;
vm.createContext(ctx);
vm.runInContext(src, ctx);
const { parseLrc, stageLines, withLineEnds } = ctx.window.LyricsPanel;

const lrc = '[00:10.00]first line\n[00:14.00]second line\n[00:30.00]third line';
const plain = (o) => JSON.parse(JSON.stringify(o));

// no line ends: the fill runs to the next start (the long pause after "second" is guessed as a break, as before)
const before = plain(stageLines(parseLrc(lrc), 60));
assert.deepStrictEqual(before.map(l => [l.t, l.end, l.fillEnd, Boolean(l.gap)]), [
    [0, 10, undefined, true], [10, 14, 14, false], [14, 14 + 2.5, 14 + 2.5, false], [16.5, 30, undefined, true], [30, 35, 35, false],
]);

// line ends from vault-raggae: fill to the end, lit until the next line; a pause of GAP_S or more becomes a break
const ends = [[10, 12.4], [14, 17.2], [30, null]];
const lines = withLineEnds(parseLrc(lrc), ends);
assert.deepStrictEqual(plain(lines).map(l => l.sungEnd), [12.4, 17.2, undefined]);
const after = plain(stageLines(lines, 60));
assert.deepStrictEqual(after.map(l => [l.t, l.end, l.fillEnd, Boolean(l.gap)]), [
    [0, 10, undefined, true], [10, 14, 12.4, false], [14, 17.2, 17.2, false], [17.2, 30, undefined, true], [30, 35, 35, false],
]);

// ends matched by start when the lists differ; an end past the next start is not trusted
const odd = plain(withLineEnds(parseLrc(lrc), [[14, 15], [10.01, 99]]));
assert.deepStrictEqual(odd.map(l => l.sungEnd), [99, 15, undefined]);
assert.strictEqual(plain(stageLines(withLineEnds(parseLrc(lrc), [[10.01, 99]]), 60))[1].fillEnd, 14);

// nothing from vault-raggae: unchanged
assert.deepStrictEqual(plain(withLineEnds(parseLrc(lrc), undefined)), plain(parseLrc(lrc)));

console.log('lyrics line ends: ok');
