#!/usr/bin/env node
/** Generated covers take the colours of the list's own covers (desktop/renderer/js/covers.js). */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const window = {};
vm.runInContext(fs.readFileSync(path.join(__dirname, '../desktop/renderer/js/covers.js'), 'utf8'), vm.createContext({ window, document: { documentElement: {} }, getComputedStyle: () => ({ getPropertyValue: () => '' }) }));
const { mainColours, ramp, background } = window.Covers;
const pixels = (...parts) => parts.flatMap(([n, r, g, b]) => Array.from({ length: n }, () => [r, g, b, 255]).flat());
const rgb = (css) => css.match(/\d+/g).map(Number);
const light = (css) => { const [r, g, b] = rgb(css); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };

let c = mainColours(pixels([500, 30, 60, 200], [300, 220, 40, 30], [900, 20, 20, 20], [5, 30, 220, 40]));
assert.strictEqual(c.length, 2, 'the two that count; neither the black around them nor a speck of green');
let [r, g, b] = rgb(ramp(c[0], c[0])(0.4));
assert.ok(b > r && b > g, `blue leads (${[r, g, b]})`);
[r, g, b] = rgb(ramp(c[0], c[1])(0.75));
assert.ok(r > g && r > b, `towards the red (${[r, g, b]})`);
c = mainColours(pixels([5000, 235, 235, 235], [3000, 15, 15, 15], [400, 190, 160, 240]));
[r, g, b] = rgb(ramp(c[0], c[0])(0.5));
assert.ok(c.length === 1 && b > g + 40, `one lilac cover among black and white ones gives lilac (${[r, g, b]})`);
c = mainColours(pixels([500, 128, 128, 128], [500, 10, 10, 10]));
[r, g, b] = rgb(ramp(c[0], c[0])(0.6));
assert.ok(c.length === 1 && Math.max(r, g, b) - Math.min(r, g, b) < 6, 'a cover in black and white gives greys');
for (const pair of [[[0.6, 0.2, 0.1], [0.9, -0.1, 0.1]], [[0.1, 0, 0], [0.1, 0, 0]]]) {
    const shade = ramp(...pair);
    const steps = [-1, 0, 0.2, 0.4, 0.6, 0.8, 1, 2].map(v => light(shade(v)));
    assert.ok(steps.every((v, i) => !i || v >= steps[i - 1]) && steps[6] - steps[1] > 120, `dark to light whatever the colours (${steps.map(Math.round)})`);
}
assert.ok(background('Road trip').includes('rgb') && !background('Road trip').includes('NaN'));
assert.strictEqual(background('Road trip'), background('Road trip'));
console.log("✓ generated covers: the covers' own colours, else the app's");
