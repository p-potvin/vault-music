/**
 * Vault Music desktop app (Electron): the vault-explorer Music tab, on vault-music's library, with its downloads,
 * requests and MusicBrainz tools. The web UI (src/public) stays for phones and tablets.
 *
 * The service (VaultMusic scheduled task, port 8733) does the work; this window is a client of it, plus:
 *   - plays and skips in each song's sidecar (`listening`, the shared v2 record: src/sidecar-record.js, a copy of
 *     vault-explorer's), so vault-explorer and this app count the same plays;
 *   - settings (columns, playlist covers, server URL) in userData\settings.json.
 */

const { app, BrowserWindow, ipcMain, shell, dialog, globalShortcut, nativeImage, screen } = require('electron');
const fs = require('fs');
const path = require('path');
const sidecarRecord = require('./src/sidecar-record');
const { loadLibrary } = require('./src/library');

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

// ── Song Info (operator, Tue 01 Dec 2026): what is on disk about a song ──
// The file itself, its sidecar (the shared v2 record) and what the MusicBrainz match wrote next to it: album.json /
// album.nfo in the album folder, artist.nfo in the artist folder (src/services/metadata-service.js).
function nfoFields(file) {
    try {
        const xml = fs.readFileSync(file, 'utf8');
        const out = {};
        for (const m of xml.matchAll(/<([a-z_]+)>([^<]*)<\/\1>/g)) {
            const v = m[2].replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
            if (out[m[1]] === undefined) out[m[1]] = v;
            else out[m[1]] = [].concat(out[m[1]], v);
        }
        return out;
    } catch (_) {
        return null;
    }
}

function songInfo(mediaPath) {
    if (typeof mediaPath !== 'string' || !fs.existsSync(mediaPath)) return { local: false };
    const st = fs.statSync(mediaPath);
    const albumDir = path.dirname(mediaPath);
    const artistDir = path.dirname(albumDir);
    let albumJson = null;
    try { albumJson = JSON.parse(fs.readFileSync(path.join(albumDir, 'album.json'), 'utf8')); } catch (_) {}
    const { record, file: sidecarFile } = sidecarRecord.read(mediaPath);
    return {
        local: true,
        file: { size: st.size, created: st.birthtime.toISOString(), modified: st.mtime.toISOString() },
        sidecar: record && Object.keys(record).length ? { file: sidecarFile || null, vw: record.vw || null, listening: record.listening || null, master: record.master || null } : null,
        albumJson,
        albumNfo: nfoFields(path.join(albumDir, 'album.nfo')),
        artistNfo: nfoFields(path.join(artistDir, 'artist.nfo')),
    };
}

// ── Listening history (Tue 01 Dec 2026, vault-raggae PLAN-20261201-MUSIC-TASTE step 5) ──
// Every event goes to vault-music (POST /api/v1/history), which hands it to vault-raggae's gateway on this PC.
// history.jsonl is the local queue: an event is written there first and removed once the server has it, so nothing
// is lost while the server is down (sent again every 5 min). Only anonymized fields leave the app: the song's ids,
// times, the kind of list it was played from, shuffle / repeat, a random session id. No paths, names or titles,
// except an "artist|title" key for a song with no id (older queue lines).
const historyFile = () => path.join(app.getPath('userData'), 'history.jsonl');
const SESSION = require('crypto').randomUUID();
const norm = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

function contextOf(key) {
    const k = String(key || '');
    if (k.startsWith('pl:') || k.startsWith('apple:')) return 'playlist';
    if (k.startsWith('album:')) return 'album';
    if (k.startsWith('artist:')) return 'artist';
    if (k === 'all' || k === 'songs') return 'library';
    if (k === 'favorites') return 'playlist';
    if (['search', 'for_you', 'discover', 'new_releases', 'generated'].includes(k)) return k;
    if (k.startsWith('gen:')) return 'generated';             // a playlist we made (vault-raggae counts its skips)
    return k ? 'other' : null;
}

/** The event as sent: from the player's {kind, item, listened, context, shuffle, repeat}, or an older queue line. */
function toEvent(e) {
    if (e.source) return e;                                   // already in the sent format
    const item = e.item || e;                                 // older lines: the song's fields at the top level
    const out = {
        at: e.at || new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
        kind: String(e.kind || 'play'),
        vw_id: item.vw_id || null,
        recording_mbid: item.recording_mbid || null,
        release_mbid: item.release_mbid || null,
        artist_mbid: item.artist_mbid || null,
        listened_s: typeof e.listened === 'number' ? e.listened : null,
        length_s: typeof item.duration === 'number' ? item.duration : null,
        context: contextOf(e.context),
        shuffle: typeof e.shuffle === 'boolean' ? e.shuffle : null,
        repeat: e.repeat || null,
        device: 'desktop',
        session: e.session || SESSION,
        source: 'vault-music-desktop',
    };
    // Not for me (song / album / artist): the album or artist is the one of the song sent, or the release / artist
    // MBID alone (a New Releases card). No names leave the app.
    if (['song', 'album', 'artist'].includes(e.target)) out.target = e.target;
    const byMbid = (out.target === 'album' && out.release_mbid) || (out.target === 'artist' && out.artist_mbid);
    if (!out.vw_id && !byMbid && (item.artist || item.title)) out.title_key = `${norm(item.artist)}|${norm(item.title)}`;
    return out;
}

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

function registerIpc() {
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
    ipcMain.handle('settings:get', () => ({ ...readSettings(), serverUrl: serverUrl() }));
    ipcMain.on('window:minimize', () => mainWindow && mainWindow.minimize());
    ipcMain.on('window:toggle-maximize', () => { if (mainWindow) mainWindow.isMaximized() ? mainWindow.unmaximize() : mainWindow.maximize(); });
    ipcMain.on('window:close', () => mainWindow && mainWindow.close());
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
            const rec = sidecarRecord.read(p).record || {};
            const l = (rec.listening && typeof rec.listening === 'object') ? rec.listening : null;
            const pb = (rec.playback && typeof rec.playback === 'object') ? rec.playback : null;
            if (l || pb) out[p] = { ...(l || {}), ...(pb ? { playback: pb } : {}) };
            if (++n % 50 === 0) await new Promise(resolve => setImmediate(resolve));
        }
        return out;
    });
    ipcMain.handle('music:record-play', (_e, p) => bump(p, 'play'));
    ipcMain.handle('music:record-skip', (_e, p) => bump(p, 'skip'));
    ipcMain.handle('music:info', (_e, p) => songInfo(p));
    // Song Info > Options: start / stop at, skip when shuffling, volume adjust, in the song's sidecar (operator, Tue 01 Dec 2026)
    ipcMain.handle('music:set-playback', (_e, p, playback) => {
        if (typeof p !== 'string' || !fs.existsSync(p) || !playback || typeof playback !== 'object') return null;
        const clean = {};
        for (const k of ['startAt', 'stopAt']) if (Number(playback[k]) > 0) clean[k] = Math.round(Number(playback[k]) * 1000) / 1000;
        if (playback.skipShuffle) clean.skipShuffle = true;
        const v = Number(playback.volumeAdjust);
        if (v && Math.abs(v) <= 1) clean.volumeAdjust = Math.round(v * 100) / 100;
        return sidecarRecord.update(p, { playback: Object.keys(clean).length ? clean : undefined }) ? clean : null;   // nothing set: the key goes
    });
    ipcMain.handle('shell:show', (_e, p) => { if (typeof p === 'string' && fs.existsSync(p)) shell.showItemInFolder(p); });
    // Song Info > Artwork: a picture chosen on this PC, as base64 for PUT /api/v1/tracks/:id/tags
    ipcMain.handle('dialog:image-data', async () => {
        const r = await dialog.showOpenDialog({ properties: ['openFile'], filters: [{ name: 'Images', extensions: ['jpg', 'jpeg', 'png'] }] });
        if (r.canceled || !r.filePaths[0]) return null;
        const f = r.filePaths[0];
        const buf = fs.readFileSync(f);
        if (buf.length > 12 * 1024 * 1024) return { error: 'The picture is over 12 MB' };
        return { data: buf.toString('base64'), mime: /.png$/i.test(f) ? 'image/png' : 'image/jpeg', name: path.basename(f) };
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
