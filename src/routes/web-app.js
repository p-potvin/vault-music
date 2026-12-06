const express = require('express');
const { rateLimit } = require('express-rate-limit');
const fs = require('fs');
const path = require('path');

/**
 * The web app (docs/PLAN-20261206-WEB-REDESIGN.md, step 2): the desktop app's renderer, served at /app, with
 * js/vm-web.js standing in for Electron's preload (it calls /api/v1/app/*). The old web UI stays at / until step 5.
 *
 * index.html is the desktop's own, with the browser's scripts and a viewport put in front of the renderer's; every
 * other file is served as it is.
 */
const RENDERER = path.join(__dirname, '..', '..', 'desktop', 'renderer');

const WEB_HEAD = [
    '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">',
    '<meta name="theme-color" content="#0e0b16">',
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
    return html.replace('</title>', () => `</title>\n  ${WEB_HEAD}`).replace('</head>', () => `  ${WEB_TAIL}\n</head>`);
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
    // the renderer's "../assets/logo-64.png" (desktop/assets): the pictures only, not make_icons.py
    for (const file of ['logo-64.png', 'icon-512.png']) router.get(`/assets/${file}`, (req, res) => res.sendFile(path.join(rendererDir, '..', 'assets', file)));
    router.use('/app', express.static(rendererDir, { index: false, setHeaders: (res) => res.set('Cache-Control', 'no-cache') }));
    return router;
}

module.exports = { createWebAppRouter, webIndex };
