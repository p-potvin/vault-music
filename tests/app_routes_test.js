/**
 * /api/v1/app: the web app's stand-in for the desktop's main process (docs/PLAN-20261206-WEB-REDESIGN.md, step 1),
 * on a temporary library with real sidecars (Sun 06 Dec 2026).
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');
const { createAppRouter } = require('../src/routes/app');

async function serve(router) {
    const app = express();
    app.use(express.json());
    app.use('/api/v1', router);
    return new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
}

(async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vm-app-'));
    const albumDir = path.join(root, 'Music', 'Daft Punk', 'Discovery');
    fs.mkdirSync(albumDir, { recursive: true });
    const song = path.join(albumDir, 'One More Time.m4a');
    const other = path.join(albumDir, 'Digital Love.m4a');
    fs.writeFileSync(song, 'x');
    fs.writeFileSync(other, 'x');
    fs.writeFileSync(path.join(albumDir, 'album.nfo'), '<album><title>Discovery</title><year>2001</year></album>');
    const outside = path.join(root, 'secret.txt');
    fs.writeFileSync(outside, 'no');
    const artDir = path.join(root, 'art');
    fs.mkdirSync(artDir);
    fs.writeFileSync(path.join(artDir, '01ABCDEFGH.jpg'), 'jpeg');

    const tracks = [
        { id: 't1', title: 'One More Time (raw)', artist: 'Daft Punk', album: 'Discovery', filePath: song, fileName: 'One More Time.m4a', streamUrl: '/api/v1/stream/t1', coverUrl: '/api/v1/art/a1', duration: 320 },
        { id: 't2', title: 'Digital Love', artist: 'Daft Punk', album: 'Discovery', filePath: other, fileName: 'Digital Love.m4a', streamUrl: '/api/v1/stream/t2', coverUrl: null, duration: 301 },
    ];
    const libraryService = { tracks, listTracks: () => ({ tracks }) };
    const raggaeTracks = async () => new Map([[song.toLowerCase(), { vw_id: '01ABCDEFGH', title: 'One More Time', art: true, year: 2000 }]]);
    const settingsPath = path.join(root, 'data', 'shared.json');

    const s = await serve(createAppRouter({ libraryService, raggaeTracks, artDir, settingsPath }));
    const base = `http://127.0.0.1:${s.address().port}/api/v1/app`;
    const post = (u, body, method = 'POST') => fetch(`${base}${u}`, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

    // the library, as the renderer wants it, for a browser
    let r = await fetch(`${base}/library`);
    assert.ok(r.headers.get('ratelimit-policy') || r.headers.get('ratelimit'), 'rate-limited');
    r = await r.json();
    assert.strictEqual(r.success, true);
    const one = r.items.find(i => i.id === 't1');
    assert.strictEqual(one.title, 'One More Time', "vault-raggae's title over the file's");
    assert.strictEqual(one.local, false, 'a browser never plays from disk');
    assert.strictEqual(one.src, '/api/v1/stream/t1');
    assert.strictEqual(one.artFile, null);
    assert.strictEqual(one.coverUrl, '/api/v1/app/art/01ABCDEFGH', "the song's own picture, as a URL");
    assert.strictEqual(r.items.find(i => i.id === 't2').coverUrl, null);
    r = await fetch(`${base}/art/01ABCDEFGH`);
    assert.strictEqual(r.status, 200);
    assert.strictEqual(await r.text(), 'jpeg');
    assert.strictEqual((await fetch(`${base}/art/..%2Fsecret`)).status, 400);
    assert.strictEqual((await fetch(`${base}/art/01ZZZZZZZZ`)).status, 404);

    // plays and skips, in the sidecar, asked back under the path as the renderer spells it
    r = await (await post('/plays', { path: song, kind: 'play' })).json();
    assert.strictEqual(r.plays, 1);
    await post('/plays', { path: song.toUpperCase(), kind: 'play' });
    await post('/plays', { path: song, kind: 'skip' });
    assert.strictEqual((await post('/plays', { path: song, kind: 'love' })).status, 400);
    assert.strictEqual((await post('/plays', { path: outside, kind: 'play' })).status, 404, 'only songs of the library');
    r = await (await post('/listening', { paths: [song, other, outside] })).json();
    assert.deepStrictEqual(Object.keys(r), [song], 'only songs with plays, never a file outside the library');
    assert.strictEqual(r[song].plays, 2);
    assert.strictEqual(r[song].skips, 1);
    assert.strictEqual((await post('/listening', { paths: 'x' })).status, 400);

    // playback options and Song Info
    r = await (await post('/playback', { path: song, playback: { startAt: 1.23456, volumeAdjust: 5, bogus: 1 } }, 'PUT')).json();
    assert.deepStrictEqual(r, { startAt: 1.235 }, 'cleaned: a volume adjust over 1 and unknown keys dropped');
    r = await (await post('/listening', { paths: [song] })).json();
    assert.deepStrictEqual(r[song].playback, { startAt: 1.235 });
    r = await (await fetch(`${base}/info?path=${encodeURIComponent(song)}`)).json();
    assert.strictEqual(r.local, true);
    assert.strictEqual(r.sidecar.listening.plays, 2);
    assert.strictEqual(r.albumNfo.year, '2001');
    r = await (await fetch(`${base}/info?path=${encodeURIComponent(outside)}`)).json();
    assert.deepStrictEqual(r, { local: false }, 'nothing about a file outside the library');

    // the shared settings: only the shared keys, merged, null removes
    assert.deepStrictEqual(await (await fetch(`${base}/settings`)).json(), {});
    r = await (await post('/settings', { favorites: [song], musicColumns: ['title'], searchMacros: { fresh: 'd:<30d' } }, 'PUT')).json();
    assert.deepStrictEqual(r, { favorites: [song], searchMacros: { fresh: 'd:<30d' } }, 'per-device keys are not kept');
    r = await (await post('/settings', { searchMacros: null }, 'PUT')).json();
    assert.deepStrictEqual(r, { favorites: [song] });
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(settingsPath, 'utf8')), { favorites: [song] });
    assert.strictEqual((await post('/settings', [1], 'PUT')).status, 400);

    s.close();
    fs.rmSync(root, { recursive: true, force: true });
    console.log('✓ app routes: library for a browser, song pictures, plays / skips / playback / Song Info on library songs only, shared settings');
    console.log('\nALL APP ROUTE TESTS PASSED');
})().catch((err) => { console.error(err); process.exit(1); });

// step 2: the renderer at /app, with the browser's scripts in front of its own
(async () => {
    const { createWebAppRouter, webIndex } = require('../src/routes/web-app');
    const app = express();
    app.use(createWebAppRouter());
    const s = await new Promise((resolve) => { const srv = app.listen(0, '127.0.0.1', () => resolve(srv)); });
    const base = `http://127.0.0.1:${s.address().port}`;
    let r = await fetch(`${base}/app`, { redirect: 'manual' });
    assert.strictEqual(r.status, 301);
    const html = await (await fetch(`${base}/app/`)).text();
    const at = (src) => html.indexOf(`<script src="${src}"></script>`);
    assert.ok(at('js/vm-web.js') > 0 && at('js/vm-web.js') < at('js/util.js') && at('js/vm-web.js') < at('js/app.js'), 'vm-web.js before the renderer');
    assert.ok(at('js/history-event.js') < at('js/vm-web.js'));
    assert.ok(html.includes('name="viewport"'));
    r = await fetch(`${base}/app/js/search-query.js`);
    assert.strictEqual(r.status, 200);
    assert.ok((await r.text()).includes('SearchQuery'));
    assert.strictEqual((await fetch(`${base}/app/../package.json`)).status, 404);
    assert.strictEqual((await fetch(`${base}/assets/logo-64.png`)).status, 200, "the renderer's ../assets/logo-64.png");
    assert.strictEqual((await fetch(`${base}/assets/make_icons.py`)).status, 404);
    assert.throws(() => webIndex('<html></html>'), /title/);
    // step 4: installable, and a service worker that knows the app's files
    assert.ok(html.includes('rel="manifest"') && html.includes('apple-mobile-web-app-capable'));
    const man = await (await fetch(`${base}/app/manifest.webmanifest`)).json();
    assert.strictEqual(man.start_url, '/app/');
    assert.strictEqual(man.scope, '/app/');
    r = await fetch(`${base}/app/sw.js`);
    assert.strictEqual(r.status, 200);
    assert.ok(/javascript/.test(r.headers.get('content-type')));
    const sw = await r.text();
    const shell = JSON.parse(/^self\.SHELL = (.*);$/m.exec(sw)[1]);
    assert.ok(shell.includes('/app/') && shell.includes('/app/js/player.js') && shell.includes('/app/touch.css'), 'the shell lists the renderer');
    assert.ok(!shell.includes('/app/js/sw-app.js') && !shell.includes('/app/index.html'));
    assert.ok(/^self\.SHELL_VERSION = '[0-9a-f]{12}';$/m.test(sw));
    assert.ok(sw.includes("addEventListener('fetch'"));
    // step 5: / is the web app; the old web UI's service worker retires itself
    r = await fetch(`${base}/`, { redirect: 'manual' });
    assert.strictEqual(r.status, 302);
    assert.strictEqual(r.headers.get('location'), '/app/');
    const versions = html.match(/<!-- v\d+\.\d+\.\d+ -->/g);
    assert.deepStrictEqual(versions, [`<!-- v${require('../package.json').version} -->`], "the server's version in <head>, not the desktop's");
    const old = await (await fetch(`${base}/sw.js`)).text();
    assert.ok(old.includes('unregister()') && old.includes("startsWith('vault-music-shell-')") && !old.includes("addEventListener('fetch'"));
    s.close();
    console.log('✓ web app: the renderer at /app with vm-web.js in front of it');
})().catch((err) => { console.error(err); process.exit(1); });
