/**
 * The desktop app's shared settings (desktop/src/shared-settings.js) against the web app's real route
 * (GET / PUT /api/v1/app/settings), on a temporary file (Sun 06 Dec 2026).
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');
const { createAppRouter, SHARED_KEYS } = require('../src/routes/app');
const { createSharedSettings, SHARED_KEYS: DESKTOP_KEYS } = require('../desktop/src/shared-settings');

(async () => {
    assert.deepStrictEqual(DESKTOP_KEYS, SHARED_KEYS, 'the desktop and the server share the same keys');
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vm-shared-'));
    const settingsPath = path.join(root, 'shared.json');
    const app = express();
    app.use(express.json());
    app.use('/api/v1', createAppRouter({ libraryService: { tracks: [], listTracks: () => ({ tracks: [] }) }, raggaeTracks: async () => new Map(), artDir: root, settingsPath }));
    const s = await new Promise((resolve) => { const srv = app.listen(0, '127.0.0.1', () => resolve(srv)); });
    const base = `http://127.0.0.1:${s.address().port}`;
    const onServer = () => JSON.parse(fs.readFileSync(settingsPath, 'utf8'));

    // first run after the update: the server has nothing, the desktop's favorites go up; per-device keys stay here
    let shared = createSharedSettings({ serverUrl: () => base });
    let got = await shared.merge({ favorites: ['a.m4a'], musicColumns: ['title'], navCollapsed: true });
    assert.deepStrictEqual(got, { favorites: ['a.m4a'], musicColumns: ['title'], navCollapsed: true });
    assert.deepStrictEqual(onServer(), { favorites: ['a.m4a'] });

    // the web app changes them: the server wins over the desktop's copy
    fs.writeFileSync(settingsPath, JSON.stringify({ favorites: ['a.m4a', 'b.m4a'], searchMacros: { fresh: 'd:<30d' } }));
    got = await shared.merge({ favorites: ['a.m4a'], musicColumns: ['title'] });
    assert.deepStrictEqual(got, { favorites: ['a.m4a', 'b.m4a'], searchMacros: { fresh: 'd:<30d' }, musicColumns: ['title'] });

    // a save sends only what changed, null for a key removed
    assert.strictEqual(await shared.save({ favorites: ['b.m4a'], musicColumns: ['artist'] }), true);
    assert.deepStrictEqual(onServer(), { favorites: ['b.m4a'] });
    assert.strictEqual(await shared.save({ favorites: ['b.m4a'] }), true, 'nothing changed: nothing sent');

    // the server out of reach: the local copy as it is, and saves wait for the next merge
    shared = createSharedSettings({ serverUrl: () => 'http://127.0.0.1:9', timeout: 1500 });
    const warn = console.warn; console.warn = () => {};
    got = await shared.merge({ favorites: ['x.m4a'], musicColumns: ['title'] });
    assert.deepStrictEqual(got, { favorites: ['x.m4a'], musicColumns: ['title'] });
    assert.strictEqual(await shared.save({ favorites: ['y.m4a'] }), false);
    console.warn = warn;

    s.close();
    fs.rmSync(root, { recursive: true, force: true });
    console.log('✓ shared settings: sent up when the server lacks them, the server wins after, changes only, the local copy when out of reach');
    console.log('\nALL SHARED SETTINGS TESTS PASSED');
})().catch((err) => { console.error(err); process.exit(1); });
