/**
 * Vault Music desktop app (Electron): the vault-explorer Music tab, on vault-music's library, with its downloads,
 * requests and MusicBrainz tools. The web UI (src/public) stays for phones and tablets.
 *
 * The service (VaultMusic scheduled task, port 8733) does the work; this window is a client of it, plus:
 *   - plays and skips in each song's sidecar (`listening`, the shared v2 record: src/sidecar-record.js, a copy of
 *     vault-explorer's), so vault-explorer and this app count the same plays;
 *   - settings (columns, playlist covers, server URL) in userData\settings.json.
 */

const { app, BrowserWindow, ipcMain, shell, dialog, globalShortcut, nativeImage } = require('electron');
const fs = require('fs');
const path = require('path');
const sidecarRecord = require('./src/sidecar-record');
const { loadLibrary } = require('./src/library');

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

// ── Plays / skips (same rules and record as vault-explorer's src/ipc/music.ipc.js) ──
function listeningOf(mediaPath) {
    const rec = sidecarRecord.read(mediaPath).record;
    const l = rec && rec.listening;
    return (l && typeof l === 'object') ? l : null;
}

function bump(mediaPath, kind) {
    if (typeof mediaPath !== 'string' || !fs.existsSync(mediaPath)) return null;
    const now = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
    const cur = listeningOf(mediaPath) || {};
    const next = { ...cur };
    if (kind === 'skip') {
        next.skips = (cur.skips || 0) + 1;
        next.last_skipped = now;
    } else {
        next.plays = (cur.plays || 0) + 1;
        next.last_played = now;
    }
    return sidecarRecord.update(mediaPath, { listening: next }) ? next : null;
}

// ── Listening history (Mon 30 Nov 2026): one JSON line per play / skip, the raw material of a taste profile ──
const historyFile = () => path.join(app.getPath('userData'), 'history.jsonl');
const HISTORY_FIELDS = ['id', 'path', 'title', 'artist', 'album', 'album_artist', 'genre', 'year', 'duration',
    'recording_mbid', 'release_mbid', 'artist_mbid', 'mbid'];

function addHistory(event) {
    if (!event || typeof event !== 'object' || !event.item) return false;
    const rec = { at: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'), kind: String(event.kind || 'play') };
    for (const k of HISTORY_FIELDS) if (event.item[k] != null && event.item[k] !== '') rec[k] = event.item[k];
    if (typeof event.listened === 'number') rec.listened = Math.round(event.listened);
    if (event.context) rec.context = String(event.context).slice(0, 200);
    fs.mkdirSync(path.dirname(historyFile()), { recursive: true });
    fs.appendFileSync(historyFile(), JSON.stringify(rec) + '\n');
    return true;
}

// ── Player commands from outside the window: global shortcuts and the taskbar thumbnail buttons ──
let mainWindow = null;
let playerPlaying = false;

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
const triangleRight = (x0, x1) => (x, y) => x >= x0 && x <= x1 && Math.abs(y - 8) <= (x - x0) * (6 / (x1 - x0));
const triangleLeft = (x0, x1) => (x, y) => x >= x0 && x <= x1 && Math.abs(y - 8) <= (x1 - x) * (6 / (x1 - x0));
const bar = (x0, x1) => (x, y) => x >= x0 && x <= x1 && y >= 2 && y <= 14;
const ICONS = {};
function icons() {
    if (!ICONS.play) {
        ICONS.prev = icon((x, y) => bar(2, 4)(x, y) || triangleLeft(5, 14)(x, y));
        ICONS.next = icon((x, y) => bar(12, 14)(x, y) || triangleRight(2, 11)(x, y));
        ICONS.play = icon(triangleRight(3, 14));
        ICONS.pause = icon((x, y) => bar(3, 6)(x, y) || bar(10, 13)(x, y));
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
    ]);
}

const GLOBAL_KEYS = { 'Alt+A': 'prev', 'Alt+S': 'toggle', 'Alt+D': 'next' };
function registerShortcuts() {
    for (const [accel, cmd] of Object.entries(GLOBAL_KEYS)) {
        if (!globalShortcut.register(accel, () => sendCommand(cmd))) console.warn(`[shortcuts] ${accel} is taken by another app`);
    }
}

function registerIpc() {
    ipcMain.handle('history:add', (_e, event) => addHistory(event));
    ipcMain.on('player:state', (_e, state) => {
        const playing = Boolean(state && state.isPlaying);
        if (playing !== playerPlaying) { playerPlaying = playing; updateThumbar(); }
    });
    ipcMain.handle('settings:get', () => ({ ...readSettings(), serverUrl: serverUrl() }));
    ipcMain.handle('settings:save', (_e, settings) => writeSettings(settings));
    ipcMain.handle('library:load', async () => {
        try {
            return { success: true, ...(await loadLibrary(serverUrl())) };
        } catch (err) {
            return { success: false, error: err.message, items: [], server: serverUrl() };
        }
    });
    ipcMain.handle('music:listening', async (_e, paths) => {
        const out = {};
        let n = 0;
        for (const p of Array.isArray(paths) ? paths : []) {
            if (typeof p !== 'string') continue;
            const l = listeningOf(p);
            if (l) out[p] = l;
            if (++n % 50 === 0) await new Promise(resolve => setImmediate(resolve));
        }
        return out;
    });
    ipcMain.handle('music:record-play', (_e, p) => bump(p, 'play'));
    ipcMain.handle('music:record-skip', (_e, p) => bump(p, 'skip'));
    ipcMain.handle('shell:show', (_e, p) => { if (typeof p === 'string' && fs.existsSync(p)) shell.showItemInFolder(p); });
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
        icon: path.join(__dirname, '..', 'src', 'public', 'icon-512.png'),
        autoHideMenuBar: true,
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
}

app.whenReady().then(() => {
    registerIpc();
    createWindow();
    registerShortcuts();
    app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('will-quit', () => globalShortcut.unregisterAll());
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
