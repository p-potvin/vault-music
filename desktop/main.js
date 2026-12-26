/**
 * Vault Music desktop app (Electron): the vault-explorer Music tab, on vault-music's library, with its downloads,
 * requests and MusicBrainz tools. The same renderer is the web app (/app, src/routes/web-app.js) on phones and tablets.
 *
 * The service (VaultMusic scheduled task, port 8733) does the work; this window is a client of it, plus:
 *   - plays and skips in each song's sidecar (`listening`, the shared v2 record: src/sidecar-record.js, a copy of
 *     vault-explorer's), so vault-explorer and this app count the same plays;
 *   - settings (columns, playlist covers, server URL) in userData\settings.json.
 */

const { app, BrowserWindow, ipcMain, shell, dialog, globalShortcut, nativeImage, screen } = require('electron');
const fs = require('fs');
const path = require('path');
const { loadLibrary, localize } = require('./src/library');
const { bump, setPlayback, songInfo } = require('./src/song-store');
const { createSharedSettings } = require('./src/shared-settings');

// settings stay where the unpackaged app kept them: productName "Vault Music" (the installer's) would otherwise move
// userData to a new, empty folder
app.setPath('userData', process.env.VAULT_MUSIC_USER_DATA || path.join(app.getPath('appData'), 'vault-music-desktop'));   // env: a test profile

// one window: a second launch (the pinned icon clicked again) brings the first forward
const firstInstance = app.requestSingleInstanceLock();
if (!firstInstance) app.quit();
app.on('second-instance', () => {
    const w = BrowserWindow.getAllWindows()[0];
    if (!w) return;
    if (w.isMinimized()) w.restore();
    w.show();
    w.focus();
});

const DEFAULT_SERVER = process.env.VAULT_MUSIC_URL || 'http://127.0.0.1:8733';
const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');

function readSettings() {
    try {
        return JSON.parse(fs.readFileSync(settingsFile(), 'utf8'));
    } catch (_) {
        return {};
    }
}

function writeSettings(settings) {
    fs.mkdirSync(path.dirname(settingsFile()), { recursive: true });
    fs.writeFileSync(settingsFile(), JSON.stringify(settings || {}, null, 2));
    return true;
}

function serverUrl() {
    return (readSettings().serverUrl || DEFAULT_SERVER).replace(/\/$/, '');
}

// favorites, playlist covers, pinned playlists, search macros…: shared with the web app through the server
const shared = createSharedSettings({ serverUrl });

// ── Plays / skips, Song Info, playback options: src/song-store.js (shared with vault-music's /api/v1/app routes) ──

// ── Listening history (Tue 01 Dec 2026, vault-raggae PLAN-20261201-MUSIC-TASTE step 5) ──
// Every event goes to vault-music (POST /api/v1/history), which hands it to vault-raggae's gateway on this PC.
// history.jsonl is the local queue: an event is written there first and removed once the server has it, so nothing
// is lost while the server is down (sent again every 5 min). Only anonymized fields leave the app: the song's ids,
// times, the kind of list it was played from, shuffle / repeat, a random session id. No paths, names or titles,
// except an "artist|title" key for a song with no id (older queue lines).
const historyFile = () => path.join(app.getPath('userData'), 'history.jsonl');
const SESSION = require('crypto').randomUUID();
// the event as sent: renderer/js/history-event.js (shared with the web app)
const HistoryEvent = require('./renderer/js/history-event');
const toEvent = (e) => HistoryEvent.toEvent(e, { device: 'desktop', session: SESSION });

let flushing = false;
async function flushHistory() {
    if (flushing) return;
    flushing = true;
    try {
        let lines;
        try { lines = fs.readFileSync(historyFile(), 'utf8').split('\n').filter(Boolean); } catch (_) { return; }
        if (!lines.length) return;
        const events = [];
        for (const l of lines) { try { events.push(toEvent(JSON.parse(l))); } catch (_) { /* a torn line: dropped */ } }
        for (let i = 0; i < events.length; i += 1000) {
            const r = await fetch(`${serverUrl()}/api/v1/history`, {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ events: events.slice(i, i + 1000) }), signal: AbortSignal.timeout(20000),
            });
            if (!r.ok) return;                                // kept; sent again later
        }
        // everything sent: keep only what arrived meanwhile
        const now = fs.readFileSync(historyFile(), 'utf8').split('\n').filter(Boolean);
        fs.writeFileSync(historyFile(), now.slice(lines.length).map(l => l + '\n').join(''));
    } catch (_) {
        // server down: the queue stays
    } finally {
        flushing = false;
    }
}

function addHistory(event) {
    if (!event || typeof event !== 'object' || !event.item) return false;
    fs.mkdirSync(path.dirname(historyFile()), { recursive: true });
    fs.appendFileSync(historyFile(), JSON.stringify(toEvent(event)) + '\n');
    flushHistory();
    return true;
}
setInterval(() => flushHistory(), 5 * 60 * 1000).unref();

// ── Player commands from outside the window: global shortcuts and the taskbar thumbnail buttons ──
let mainWindow = null;
let playerPlaying = false;
let playerFavorite = null;      // the playing song is a favorite (true / false), or no song (null)

function sendCommand(cmd) {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('player:command', cmd);
}

/** A 16x16 white icon drawn from a shape test (no image files to ship): (x, y) -> inside? */
function icon(inside) {
    const size = 16;
    const buf = Buffer.alloc(size * size * 4);
    for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
            if (!inside(x + 0.5, y + 0.5)) continue;
            const o = (y * size + x) * 4;
            buf[o] = 255; buf[o + 1] = 255; buf[o + 2] = 255; buf[o + 3] = 255;      // BGRA
        }
    }
    return nativeImage.createFromBitmap(buf, { width: size, height: size });
}
// A triangle pointing right is widest at its left edge (x0) and comes to a point at x1; one pointing left is the
// mirror. (Before Thu 03 Dec 2026 the two were swapped, so play, previous and next all pointed the wrong way.)
const triangleRight = (x0, x1) => (x, y) => x >= x0 && x <= x1 && Math.abs(y - 8) <= (x1 - x) * (6 / (x1 - x0));
const triangleLeft = (x0, x1) => (x, y) => x >= x0 && x <= x1 && Math.abs(y - 8) <= (x - x0) * (6 / (x1 - x0));
const bar = (x0, x1) => (x, y) => x >= x0 && x <= x1 && y >= 2 && y <= 14;
/** A five-pointed star centred in the 16x16 box (outer radius r, inner r * 0.45); hollow when `outline`. */
function star(r, outline) {
    const pts = [];
    for (let k = 0; k < 10; k++) {
        const a = -Math.PI / 2 + k * Math.PI / 5, rr = k % 2 ? r * 0.45 : r;
        pts.push([8 + rr * Math.cos(a), 8.6 + rr * Math.sin(a)]);
    }
    const inPoly = (x, y, poly) => {
        let hit = false;
        for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
            const [xi, yi] = poly[i], [xj, yj] = poly[j];
            if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) hit = !hit;
        }
        return hit;
    };
    if (!outline) return (x, y) => inPoly(x, y, pts);
    const inner = pts.map(([px, py]) => [8 + (px - 8) * 0.62, 8.6 + (py - 8.6) * 0.62]);
    return (x, y) => inPoly(x, y, pts) && !inPoly(x, y, inner);
}
const ICONS = {};
function icons() {
    if (!ICONS.play) {
        ICONS.prev = icon((x, y) => bar(2, 4)(x, y) || triangleLeft(5, 14)(x, y));
        ICONS.next = icon((x, y) => bar(12, 14)(x, y) || triangleRight(2, 11)(x, y));
        ICONS.play = icon(triangleRight(3, 14));
        ICONS.pause = icon((x, y) => bar(3, 6)(x, y) || bar(10, 13)(x, y));
        ICONS.star = icon(star(7.5, false));
        ICONS.starOutline = icon(star(7.5, true));
    }
    return ICONS;
}

function updateThumbar() {
    if (!mainWindow || mainWindow.isDestroyed() || process.platform !== 'win32') return;
    const i = icons();
    mainWindow.setThumbarButtons([
        { tooltip: 'Previous (Alt+A)', icon: i.prev, click: () => sendCommand('prev') },
        { tooltip: playerPlaying ? 'Pause (Alt+S)' : 'Play (Alt+S)', icon: playerPlaying ? i.pause : i.play, click: () => sendCommand('toggle') },
        { tooltip: 'Next (Alt+D)', icon: i.next, click: () => sendCommand('next') },
        {
            tooltip: playerFavorite ? 'Remove from Favorites' : 'Add to Favorites',
            icon: playerFavorite ? i.star : i.starOutline,
            flags: playerFavorite === null ? ['disabled'] : [],
            click: () => sendCommand('favorite'),
        },
    ]);
}

const GLOBAL_KEYS = { 'Alt+A': 'prev', 'Alt+S': 'toggle', 'Alt+D': 'next' };
function registerShortcuts() {
    for (const [accel, cmd] of Object.entries(GLOBAL_KEYS)) {
        if (!globalShortcut.register(accel, () => sendCommand(cmd))) console.warn(`[shortcuts] ${accel} is taken by another app`);
    }
}

/** This install's id, made once; only settings.json has it. */
function deviceId() {
    const s = readSettings();
    if (!s.deviceId) { s.deviceId = `pc-${require('crypto').randomUUID()}`; writeSettings(s); }
    return s.deviceId;
}

/** The Apple Music app's library on this PC, from a copy of its file (the app may be writing it). */
function readAppleLibrary() {
    const rel = path.join('Apple Music', 'Apple Music Library.musiclibrary', 'Library.musicdb');
    const file = [app.getPath('music'), path.join(app.getPath('home'), 'Music')].map(d => path.join(d, rel)).find(f => fs.existsSync(f));
    if (!file) return { error: 'No Apple Music library was found on this PC.' };
    const copy = path.join(app.getPath('temp'), `vault-music-apple-${process.pid}.musicdb`);
    try {
        fs.copyFileSync(file, copy);
        const lib = require('./src/apple-musicdb-parser').readLibrary(copy);
        return lib.songs.length ? lib : { error: 'The Apple Music library on this PC is empty.' };
    } catch (err) {
        return { error: `The Apple Music library could not be read: ${err.message}` };
    } finally {
        try { fs.unlinkSync(copy); } catch (_) { /* never made */ }
    }
}

function registerIpc() {
    ipcMain.on('device:id', (e) => { e.returnValue = deviceId(); });
    ipcMain.handle('apple:read', () => readAppleLibrary());
    ipcMain.handle('history:add', (_e, event) => addHistory(event));
    ipcMain.on('player:state', (_e, state) => {
        const s = state || {};
        let changed = false;
        if ('isPlaying' in s && Boolean(s.isPlaying) !== playerPlaying) { playerPlaying = Boolean(s.isPlaying); changed = true; }
        if ('favorite' in s) {
            const fav = s.favorite === null ? null : Boolean(s.favorite);
            if (fav !== playerFavorite) { playerFavorite = fav; changed = true; }
        }
        if (changed) updateThumbar();
    });
    ipcMain.handle('settings:get', async () => ({ ...(await shared.merge(readSettings())), serverUrl: serverUrl() }));
    ipcMain.on('window:minimize', () => mainWindow && mainWindow.minimize());
    ipcMain.on('window:toggle-maximize', () => { if (mainWindow) mainWindow.isMaximized() ? mainWindow.unmaximize() : mainWindow.maximize(); });
    ipcMain.on('window:close', () => mainWindow && mainWindow.close());
    ipcMain.handle('settings:save', (_e, settings) => {
        writeSettings({ ...settings, deviceId: deviceId() });           // the shared ones too: the copy for when the server is out of reach
        shared.save(settings);             // in the background; a failure is only logged
        return true;
    });
    ipcMain.handle('library:load', async () => {
        try {
            return { success: true, ...(await loadLibrary(serverUrl())) };
        } catch (err) {
            return { success: false, error: err.message, items: [], server: serverUrl() };
        }
    });
    // songs an answer named that are not the user's own: played from this PC's disk when their files are here
    ipcMain.handle('library:localize', (_e, items) => (Array.isArray(items) ? localize(items, serverUrl()) : []));
    ipcMain.handle('music:record-play', (_e, p) => bump(p, 'play'));
    ipcMain.handle('music:record-skip', (_e, p) => bump(p, 'skip'));
    ipcMain.handle('music:info', (_e, p) => songInfo(p));
    // Song Info > Options: start / stop at, skip when shuffling, volume adjust, in the song's sidecar (operator, Tue 01 Dec 2026)
    ipcMain.handle('music:set-playback', (_e, p, playback) => setPlayback(p, playback));
    ipcMain.handle('shell:show', (_e, p) => { if (typeof p === 'string' && fs.existsSync(p)) shell.showItemInFolder(p); });
    // Song Info > Artwork: a picture chosen on this PC, as base64 for PUT /api/v1/tracks/:id/tags
    const imageData = (f) => {
        if (!/\.(jpe?g|png|webp)$/i.test(f) || !fs.existsSync(f)) return { error: 'No such picture' };
        const buf = fs.readFileSync(f);
        if (buf.length > 12 * 1024 * 1024) return { error: 'The picture is over 12 MB' };
        const mime = /\.png$/i.test(f) ? 'image/png' : /\.webp$/i.test(f) ? 'image/webp' : 'image/jpeg';
        return { data: buf.toString('base64'), mime, name: path.basename(f) };
    };
    ipcMain.handle('dialog:image-data', async () => {
        const r = await dialog.showOpenDialog({ properties: ['openFile'], filters: [{ name: 'Images', extensions: ['jpg', 'jpeg', 'png', 'webp'] }] });
        if (r.canceled || !r.filePaths[0]) return null;
        return imageData(r.filePaths[0]);
    });
    // a playlist cover chosen before Tue 08 Dec 2026 (a path in the settings), copied once into the covers store;
    // only a path that settings value names (the renderer's playlistCovers) is read
    ipcMain.handle('file:image-data', (_e, f) => {
        const covers = Object.values((readSettings() || {}).playlistCovers || {});
        if (typeof f !== 'string' || !covers.includes(f)) return { error: 'Not a playlist cover' };
        return imageData(f);
    });
    ipcMain.handle('dialog:image', async () => {
        const r = await dialog.showOpenDialog({ properties: ['openFile'], filters: [{ name: 'Images', extensions: ['jpg', 'jpeg', 'png', 'webp'] }] });
        return r.canceled ? null : r.filePaths[0];
    });
}

function createWindow() {
    const win = new BrowserWindow({
        width: 1400,
        height: 900,
        minWidth: 960,
        minHeight: 600,
        backgroundColor: '#0e0b16',
        title: 'Vault Music',
        icon: path.join(__dirname, 'assets', 'icon.ico'),   // rounded tile (assets/make_icons.py)
        autoHideMenuBar: true,
        // no title bar: the player at the top is the drag area and carries the window buttons (operator, Tue 01 Dec 2026)
        frame: false,
        webPreferences: {
            preload: path.join(__dirname, 'preload.js'),
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
        },
    });
    win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
    win.webContents.setWindowOpenHandler(({ url }) => {
        if (/^https?:/.test(url)) shell.openExternal(url);
        return { action: 'deny' };
    });
    mainWindow = win;
    // the thumbnail toolbar can only be set once the window is shown (and Windows drops it when Explorer restarts)
    win.once('ready-to-show', updateThumbar);
    win.on('show', updateThumbar);
    win.on('closed', () => { mainWindow = null; });
    const sendMax = () => { if (!win.isDestroyed()) win.webContents.send('window:maximized', win.isMaximized()); };
    win.on('maximize', sendMax);
    win.on('unmaximize', sendMax);
    // The player bar is the window's drag region, and a drag region gets no mouse events, so :hover never fires
    // there (only on its buttons). The cursor is checked here instead, and the page told when it enters or leaves
    // the bar (operator, Thu 03 Dec 2026: the visualizer's hover look anywhere over the top container).
    const TOPBAR_H = 64;
    let overBar = false;
    const hoverTimer = setInterval(() => {
        if (win.isDestroyed()) return;
        let over = false;
        if (win.isVisible() && !win.isMinimized()) {
            const p = screen.getCursorScreenPoint();
            const b = win.getContentBounds();
            over = p.x >= b.x && p.x < b.x + b.width && p.y >= b.y && p.y < b.y + TOPBAR_H;
        }
        if (over !== overBar) {
            overBar = over;
            win.webContents.send('topbar:hover', over);
        }
    }, 100);
    win.on('closed', () => clearInterval(hoverTimer));
}

// one taskbar identity for the installed app and its pinned shortcut (electron-builder's appId); without it a pin
// launches Electron's own icon and name
app.setAppUserModelId('ca.vaultwares.music');

app.whenReady().then(() => {
    if (!firstInstance) return;
    registerIpc();
    createWindow();
    registerShortcuts();
    flushHistory();                       // whatever was queued while the server was down
    app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('will-quit', () => globalShortcut.unregisterAll());
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
