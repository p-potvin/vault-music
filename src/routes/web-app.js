const express = require('express');
const { rateLimit } = require('express-rate-limit');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

/**
 * The web app (docs/PLAN-20261206-WEB-REDESIGN.md, step 2): the desktop app's renderer, served at /app, with
 * js/vm-web.js standing in for Electron's preload (it calls /api/v1/app/*). Since step 5 it is the only web UI: /
 * sends there, and /sw.js retires the old web UI's service worker.
 *
 * index.html is the desktop's own, with the browser's scripts and a viewport put in front of the renderer's; every
 * other file is served as it is.
 */
const RENDERER = path.join(__dirname, '..', '..', 'desktop', 'renderer');
const { version: VERSION } = require('../../package.json');

/**
 * The old web UI's service worker (scope /) is still installed on the phones that used it. A browser looks for a new
 * /sw.js on each visit: this one deletes the old UI's cache (only that one: the web app's caches and the songs saved
 * in IndexedDB stay), unregisters itself and reloads the pages it had, which then land on /app/.
 */
const RETIRED_SW = `self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => {
    event.waitUntil((async () => {
        for (const k of await caches.keys()) if (k.startsWith('vault-music-shell-')) await caches.delete(k);
        await self.registration.unregister();
        for (const c of await self.clients.matchAll({ type: 'window' })) c.navigate('/app/').catch(() => {});
    })());
});
`;

const WEB_HEAD = [
    `<!-- v${VERSION} -->`,
    '<link rel="icon" href="/favicon.png">',
    '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">',
    '<meta name="theme-color" content="#0e0b16">',
    // installable (step 4): the home screen's icon and name, full screen on iOS
    '<link rel="manifest" href="manifest.webmanifest">',
    '<link rel="apple-touch-icon" href="/apple-touch-icon.png">',
    '<meta name="apple-mobile-web-app-capable" content="yes">',
    '<meta name="mobile-web-app-capable" content="yes">',
    '<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">',
    '<meta name="apple-mobile-web-app-title" content="Vault Music">',
    '<script src="js/history-event.js"></script>',
    '<script src="js/vm-web.js"></script>',
].join('\n  ');

// phones and tablets (step 3): after the renderer's style.css, which touch.css overrides below given widths
const WEB_TAIL = [
    '<link rel="stylesheet" href="touch.css">',
    '<script src="js/touch.js"></script>',
].join('\n  ');

function webIndex(html) {
    if (!html.includes('</title>') || !html.includes('</head>')) throw new Error('desktop/renderer/index.html: no </title> or </head> to put the web scripts at');
    // the desktop app's version comment out: the page carries the server's (WEB_HEAD)
    return html.replace(/[ \t]*<!-- v\d+\.\d+\.\d+ -->\r?\n?/, '').replace('</title>', () => `</title>\n  ${WEB_HEAD}`).replace('</head>', () => `  ${WEB_TAIL}\n</head>`);
}

const MANIFEST = {
    name: 'Vault Music',
    short_name: 'Vault Music',
    start_url: '/app/',
    scope: '/app/',
    display: 'standalone',
    background_color: '#0e0b16',
    theme_color: '#0e0b16',
    icons: [
        { src: '/icon-192.png', sizes: '192x192', type: 'image/png' },
        { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any maskable' },
    ],
};

/** The app's files for the service worker to keep (step 4), and a version that changes when any of them does. */
function shellOf(rendererDir) {
    const files = [];
    const walk = (dir, rel) => {
        for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
            const r = rel ? `${rel}/${e.name}` : e.name;
            if (e.isDirectory()) walk(path.join(dir, e.name), r);
            else if (r !== 'index.html' && r !== 'js/sw-app.js') files.push({ r, st: fs.statSync(path.join(dir, e.name)) });
        }
    };
    walk(rendererDir, '');
    const version = crypto.createHash('sha1').update(files.map(f => `${f.r}:${f.st.size}:${f.st.mtimeMs}`).join('|')
        + fs.statSync(path.join(rendererDir, 'index.html')).mtimeMs).digest('hex').slice(0, 12);
    return { urls: ['/app/', '/assets/logo-64.png', ...files.map(f => `/app/${f.r}`)], version };
}

function createWebAppRouter({ rendererDir = RENDERER } = {}) {
    const router = express.Router();
    // a page load is ~25 files; the bound only keeps a runaway client off the disk (CodeQL)
    const limit = rateLimit({ windowMs: 60 * 1000, limit: 1200, standardHeaders: 'draft-7', legacyHeaders: false });
    router.use(['/app', '/assets'], limit);
    let cached = null, cachedAt = 0;
    const index = (req, res) => {
        try {
            const file = path.join(rendererDir, 'index.html');
            const mtime = fs.statSync(file).mtimeMs;
            if (!cached || mtime !== cachedAt) { cached = webIndex(fs.readFileSync(file, 'utf8')); cachedAt = mtime; }
            res.set('Cache-Control', 'no-cache');
            res.type('html').send(cached);
        } catch (err) {
            res.status(500).type('text').send(`The web app could not be served: ${err.message}`);
        }
    };
    // Express matches '/app' and '/app/' alike: the bare one moves to '/app/' so the page's relative URLs resolve
    router.get(['/app', '/app/index.html'], (req, res) => (req.originalUrl.split('?')[0] === '/app' ? res.redirect(301, '/app/') : index(req, res)));
    router.get('/', (req, res) => res.redirect(302, '/app/'));
    router.get('/sw.js', (req, res) => { res.set('Cache-Control', 'no-cache'); res.type('text/javascript').send(RETIRED_SW); });
    router.get('/app/manifest.webmanifest', (req, res) => res.type('application/manifest+json').send(JSON.stringify(MANIFEST)));
    // the service worker (step 4): js/sw-app.js with the files to keep in front; scope /app/
    router.get('/app/sw.js', (req, res) => {
        try {
            const shell = shellOf(rendererDir);
            const body = fs.readFileSync(path.join(rendererDir, 'js', 'sw-app.js'), 'utf8');
            res.set('Cache-Control', 'no-cache');
            res.type('text/javascript').send(`self.SHELL = ${JSON.stringify(shell.urls)};
self.SHELL_VERSION = '${shell.version}';
${body}`);
        } catch (err) {
            res.status(500).type('text').send(`// the service worker could not be built: ${err.message}`);
        }
    });
    // the renderer's "../assets/logo-64.png" (desktop/assets): the pictures only, not make_icons.py
    for (const file of ['logo-64.png', 'icon-512.png']) router.get(`/assets/${file}`, (req, res) => res.sendFile(path.join(rendererDir, '..', 'assets', file)));
    router.use('/app', express.static(rendererDir, { index: false, setHeaders: (res) => res.set('Cache-Control', 'no-cache') }));
    return router;
}

module.exports = { createWebAppRouter, webIndex, shellOf, MANIFEST, RETIRED_SW };
