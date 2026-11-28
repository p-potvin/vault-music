/**
 * Vault Music desktop app (Electron): the vault-explorer Music tab, on vault-music's library, with its downloads,
 * requests and MusicBrainz tools. The web UI (src/public) stays for phones and tablets.
 *
 * The service (VaultMusic scheduled task, port 8733) does the work; this window is a client of it, plus:
 *   - plays and skips in each song's sidecar (`listening`, the shared v2 record: src/sidecar-record.js, a copy of
 *     vault-explorer's), so vault-explorer and this app count the same plays;
 *   - settings (columns, playlist covers, server URL) in userData\settings.json.
 */

const { app, BrowserWindow, ipcMain, shell, dialog } = require('electron');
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

function registerIpc() {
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
}

app.whenReady().then(() => {
    registerIpc();
    createWindow();
    app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
