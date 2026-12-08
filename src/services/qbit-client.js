/**
 * qBittorrent WebUI client for the dedicated VaultStreaming instance (port 8082, qBittorrent 5.x).
 * Never point this at 8081: that is the user's own qBittorrent.
 *
 * Used by the request queue (request-service.js) and the "torrent finished" hook: add a torrent stopped with a tag,
 * read its files once the metadata is in, keep only some of them, start it, and remove it (files kept) before its
 * files are compressed, since a compressed file no longer matches the torrent's pieces.
 */

const config = require('../config');

/** Paths go to qBittorrent with forward slashes: setLocation drops backslashes ("G:\Music\x" became "G:Musicx"). */
const qbitPath = (p) => String(p || '').replace(/\\/g, '/');

class QbitClient {
    constructor({ url = config.QBITTORRENT_URL, user = config.QBITTORRENT_USER, pass = config.QBITTORRENT_PASS, fetchImpl } = {}) {
        this.url = url.replace(/\/$/, '');
        this.user = user;
        this.pass = pass;
        this.fetch = fetchImpl || globalThis.fetch;
        this.sid = null;
    }

    async _login() {
        if (!this.user || !this.pass) return;
        const res = await this.fetch(`${this.url}/api/v2/auth/login`, {
            method: 'POST',
            headers: { 'content-type': 'application/x-www-form-urlencoded', referer: this.url },
            body: new URLSearchParams({ username: this.user, password: this.pass }),
            signal: AbortSignal.timeout(8000),
        });
        const cookie = (res.headers.get('set-cookie') || '').split(';')[0];
        if (!res.ok) throw new Error(`qBittorrent login failed (HTTP ${res.status})`);
        // 204 without a cookie: the WebUI lets localhost in without one (bypass_local_auth)
        this.sid = cookie.startsWith('SID=') ? cookie : '';
    }

    async _call(path, { form = null, query = null, retry = true } = {}) {
        if (this.sid === null) await this._login();
        const qs = query ? `?${new URLSearchParams(query)}` : '';
        const headers = { referer: this.url };
        if (this.sid) headers.cookie = this.sid;
        const res = await this.fetch(`${this.url}/api/v2/${path}${qs}`, {
            method: form ? 'POST' : 'GET',
            headers,
            body: form || undefined,
            signal: AbortSignal.timeout(15000),
        });
        if (res.status === 403 && retry) {
            this.sid = null;
            return this._call(path, { form, query, retry: false });
        }
        const text = await res.text();
        if (!res.ok) throw new Error(`qBittorrent ${path}: HTTP ${res.status} ${text}`.trim());
        if (text.trim() === 'Fails.') throw new Error(`qBittorrent ${path}: Fails.`);
        try { return JSON.parse(text); } catch (_) { return text; }
    }

    /**
     * Adds a magnet or .torrent URL; `tags` finds it again. `untilMetadata` (for file selection): it runs until its
     * metadata is in, then qBittorrent stops it (stopCondition), before any file is downloaded. A torrent added
     * stopped never fetches its metadata (Wed 02 Dec 2026: magnets sat in stoppedDL with no size). `stopped`: added
     * stopped, as is.
     */
    async add(urlOrMagnet, { savePath = config.DOWNLOADS_DIR, category = 'music', tags = [], stopped = false, untilMetadata = false } = {}) {
        const form = new FormData();
        form.append('urls', urlOrMagnet);
        form.append('category', category);
        form.append('savepath', qbitPath(savePath));
        if (tags.length) form.append('tags', tags.join(','));
        if (stopped) form.append('stopped', 'true');
        else if (untilMetadata) form.append('stopCondition', 'MetadataReceived');
        return this._call('torrents/add', { form });
    }

    async torrents(query = {}) {
        const list = await this._call('torrents/info', { query });
        return Array.isArray(list) ? list : [];
    }

    async files(hash) {
        const list = await this._call('torrents/files', { query: { hash } });
        return Array.isArray(list) ? list : [];
    }

    async setFilePriority(hash, ids, priority) {
        if (!ids.length) return;
        const form = new FormData();
        form.append('hash', hash);
        form.append('id', ids.join('|'));
        form.append('priority', String(priority));
        await this._call('torrents/filePrio', { form });
    }

    async start(hashes) {
        const form = new FormData();
        form.append('hashes', [].concat(hashes).join('|'));
        await this._call('torrents/start', { form });
    }

    async stop(hashes) {
        const form = new FormData();
        form.append('hashes', [].concat(hashes).join('|'));
        await this._call('torrents/stop', { form });
    }

    async addTags(hashes, tags) {
        const form = new FormData();
        form.append('hashes', [].concat(hashes).join('|'));
        form.append('tags', tags.join(','));
        await this._call('torrents/addTags', { form });
    }

    /** Gives torrents a category (it must exist, as `music` does); in manual mode their files stay where they are. */
    async setCategory(hashes, category) {
        const form = new FormData();
        form.append('hashes', [].concat(hashes).join('|'));
        form.append('category', category);
        await this._call('torrents/setCategory', { form });
    }

    /** Points a torrent at another folder (its files already there) and rechecks it. */
    async setLocation(hashes, location) {
        const form = new FormData();
        form.append('hashes', [].concat(hashes).join('|'));
        form.append('location', qbitPath(location));
        await this._call('torrents/setLocation', { form });
        const dl = new FormData();       // an incomplete torrent is checked at its download path, not its save path
        dl.append('id', [].concat(hashes).join('|'));
        dl.append('path', qbitPath(location));
        await this._call('torrents/setDownloadPath', { form: dl });
        const recheck = new FormData();
        recheck.append('hashes', [].concat(hashes).join('|'));
        await this._call('torrents/recheck', { form: recheck });
    }

    /** Removes torrents from the client; their files stay on disk unless `deleteFiles`. */
    async remove(hashes, { deleteFiles = false } = {}) {
        const form = new FormData();
        form.append('hashes', [].concat(hashes).join('|'));
        form.append('deleteFiles', deleteFiles ? 'true' : 'false');
        await this._call('torrents/delete', { form });
    }
}

/** qBittorrent states of a torrent whose wanted files are all on disk. */
const DONE_STATES = new Set(['uploading', 'stalledUP', 'pausedUP', 'stoppedUP', 'queuedUP', 'forcedUP', 'checkingUP']);

function isComplete(torrent) {
    return Boolean(torrent) && (torrent.progress >= 1 || DONE_STATES.has(torrent.state));
}

module.exports = { QbitClient, isComplete, qbitPath };
