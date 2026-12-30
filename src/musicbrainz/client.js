/**
 * MusicBrainz API & Cover Art Archive Client.
 */

const https = require('https');
const http = require('http');
const fs = require('fs');
const path = require('path');
const { RateLimiter } = require('./rate-limiter');
const { cleanVideoTitle } = require('../services/youtube-title');
const { sameTitle, sameArtist, versions, norm, primaryArtist } = require('../services/tag-check-service');

const pkg = require('../../package.json');
const DEFAULT_USER_AGENT = `VaultMusic/${pkg.version || '1.0.0'} ( contact@vaultwares.ca )`;

const NO_ARTIST = /^(unknown artist|various artists|unknown)$/i;
const artistOf = (artist) => { const a = String(artist || '').trim(); return NO_ARTIST.test(a) ? '' : a; };
/** The title without a track number, a video's noise and the artist in front ("01 - The Weeknd Drinks On Us", "02 Bones"). */
function plainTitle(title, artist) {
    const t = cleanVideoTitle(String(title || '').replace(/^\s*(?:\d{1,2}\s*(?:-|\.)\s+|0\d\s+)(?=\S)/, ''), artist ? [artist] : []).title;
    const a = artistOf(artist);
    const rest = a && t.toLowerCase().startsWith(a.toLowerCase()) && /^[\s:–-]/.test(t.slice(a.length)) ? t.slice(a.length).replace(/^\s*[-–:]?\s*/, '') : '';
    return rest || t;
}
const creditOf = (rec) => (rec['artist-credit'] || []).map(c => `${c.name || (c.artist && c.artist.name) || ''}${c.joinphrase || ''}`).join('').trim();
const plusIsAnd = (s) => String(s || '').replace(/\s\+\s/g, ' and ');

/** The search: Lucene, as ws/2 takes it. Null when there is nothing to look for. */
function recordingQuery({ title, artist, album }) {
    const quoted = (s) => `"${String(s).replace(/["\\]/g, ' ').replace(/\s+/g, ' ').trim()}"`;
    const words = (s) => (String(s || '').match(/[\p{L}\p{N}\p{M}'’]+/gu) || []).filter(w => /[\p{L}\p{N}]/u.test(w));
    const all = (field, s) => { const w = words(s); return w.length ? `${field}:(${w.map(x => `"${x}"`).join(' AND ')})` : null; };
    const plain = plainTitle(title, artist);
    const bare = versions(plain.replace(/\s*[([]?\b(?:feat|ft|featuring)\.?\s.*$/i, '')).pop();
    const who = artistOf(artist);
    const must = [all('recording', bare) || (plain ? `recording:${quoted(plain)}` : null)];
    if (!must[0]) return null;
    if (who) {
        const first = primaryArtist(who).replace(/\band\b|&/gi, ' ');      // "Florence And The Machine" is "Florence + the Machine"
        must.push(all('artist', first) || `artist:${quoted(who)}`);
    }
    const nice = [`recording:${quoted(plain)}^3`, who && `artist:${quoted(who)}^2`, album && `release:${quoted(album)}^2`].filter(Boolean);
    return `${must.map(m => `+(${m})`).join(' ')} ${nice.join(' ')}`;
}

/** Whether a recording is the song: same title (or the same bare title and length), same artist when one is known. */
function sameSong({ title, artist, duration }, rec) {
    const plain = plainTitle(title, artist);
    const who = artistOf(artist);
    if (who && !sameArtist(plusIsAnd(who), plusIsAnd(creditOf(rec)))) return false;
    if (sameTitle(title, rec.title) || sameTitle(plain, rec.title)) return true;
    if (!duration || !rec.length || Math.abs(duration - rec.length / 1000) > 5) return false;
    return norm(versions(plain).pop()) !== '' && norm(versions(plain).pop()) === norm(versions(rec.title).pop());
}

/** The exact title first, then one on the file's album, then MusicBrainz's own order; the album's release goes first. */
function bestRecording(found, { title, album }) {
    const al = norm(album);
    const onAlbum = (r) => (al ? (r.releases || []).findIndex(x => norm(x.title) === al) : -1);
    const rank = (r) => (norm(r.title) === norm(title) ? 0 : 2) + (onAlbum(r) >= 0 ? 0 : 1);
    const best = found.map((r, i) => ({ r, k: rank(r), i })).sort((a, b) => a.k - b.k || a.i - b.i)[0].r;
    const at = onAlbum(best);
    return at > 0 ? { ...best, releases: [best.releases[at], ...best.releases.filter((_, i) => i !== at)] } : best;
}

class MusicBrainzClient {
    constructor(options = {}) {
        this.userAgent = options.userAgent || DEFAULT_USER_AGENT;
        this.host = options.host || 'musicbrainz.org';
        const isOfficialMb = this.host === 'musicbrainz.org';
        this.rps = options.rps !== undefined ? options.rps : (isOfficialMb ? 1 : 50);
        this.limiter = new RateLimiter(this.rps);
        this.cache = new Map();
        this.requests = 0;      // requests made to the remote host (Catalog Matching counts its API calls)
    }

    async _getJson(url) {
        this.requests += 1;
        return this.limiter.schedule(() => this._requestJson(url));
    }

    _requestJson(url, redirectsLeft = 5) {
        return new Promise((resolve, reject) => {
            const parsedUrl = new URL(url);
            const protocol = parsedUrl.protocol === 'http:' ? http : https;
            const reqOptions = {
                hostname: parsedUrl.hostname,
                port: parsedUrl.port || (parsedUrl.protocol === 'http:' ? 80 : 443),
                path: parsedUrl.pathname + parsedUrl.search,
                method: 'GET',
                headers: {
                    'User-Agent': this.userAgent,
                    'Accept': 'application/json'
                }
            };

            const req = protocol.request(reqOptions, (res) => {
                if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
                    // Follow redirects inline — re-scheduling through the
                    // limiter would deadlock (the inner task can only run
                    // after this task resolves, and vice versa).
                    res.resume();
                    if (redirectsLeft <= 0) return reject(new Error('Too many redirects'));
                    return resolve(this._requestJson(res.headers.location, redirectsLeft - 1));
                }

                    if (res.statusCode === 404) {
                        return resolve(null);
                    }

                    if (res.statusCode >= 400) {
                        const err = new Error(`MusicBrainz HTTP error ${res.statusCode}`);
                        err.status = res.statusCode;
                        err.headers = res.headers;
                        return reject(err);
                    }

                    let data = '';
                    res.on('data', chunk => { data += chunk; });
                    res.on('end', () => {
                        try {
                            const json = JSON.parse(data);
                            resolve(json);
                        } catch (parseErr) {
                            reject(new Error(`Failed to parse MusicBrainz JSON: ${parseErr.message}`));
                        }
                    });
                });

                req.on('error', reject);
                req.setTimeout(15000, () => {
                    req.destroy(new Error('MusicBrainz request timeout'));
                });
                req.end();
            });
    }

    async downloadImage(imageUrl, targetPath) {
        this.requests += 1;
        return this.limiter.schedule(() => this._requestImage(imageUrl, targetPath));
    }

    _requestImage(imageUrl, targetPath, redirectsLeft = 5) {
        return new Promise((resolve, reject) => {
            const protocol = imageUrl.startsWith('https') ? https : http;
            const req = protocol.get(imageUrl, {
                headers: { 'User-Agent': this.userAgent }
            }, (res) => {
                if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
                    // Follow redirects inline (see _requestJson).
                    res.resume();
                    if (redirectsLeft <= 0) return reject(new Error('Too many redirects'));
                    return resolve(this._requestImage(res.headers.location, targetPath, redirectsLeft - 1));
                }

                    if (res.statusCode !== 200) {
                        return resolve({ success: false, status: res.statusCode });
                    }

                    const dir = path.dirname(targetPath);
                    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

                    const fileStream = fs.createWriteStream(targetPath);
                    res.pipe(fileStream);

                    fileStream.on('finish', () => {
                        fileStream.close();
                        resolve({ success: true, targetPath });
                    });
                    fileStream.on('error', (err) => {
                        try { fs.unlinkSync(targetPath); } catch (_) {}
                        reject(err);
                    });
                });

                req.on('error', reject);
                req.setTimeout(20000, () => {
                    req.destroy(new Error('Image download timeout'));
                });
            });
    }

    /**
     * The recording of a song, in one request (Wed, 30 Dec 2026: it was up to eight, one a second, and the last ones
     * looked for any word of the title by anybody: of 795 songs matched this way about half had another song's title or
     * artist). Every word of the bare title and of the first artist must be there; the exact title, the exact artist and
     * the album only rank the answers. An answer counts when its title and artist are the song's (`sameSong`).
     * Null when MusicBrainz has no such song; throws when it did not answer, so the song is not taken for unknown.
     */
    async searchRecording({ title, artist, album, duration = null }) {
        const cacheKey = `rec:${title || ''}|${artist || ''}|${album || ''}`;
        if (this.cache.has(cacheKey)) return this.cache.get(cacheKey);
        const query = recordingQuery({ title, artist, album });
        if (!query) return null;

        const url = `https://${this.host}/ws/2/recording/?query=${encodeURIComponent(query)}&limit=25&fmt=json`;
        const res = await this._getJson(url);
        const found = ((res && res.recordings) || []).filter(r => sameSong({ title, artist, duration }, r))
            // without an artist, any title is somebody's song: it counts only on the album the file names
            .filter(r => artistOf(artist) || (album && (r.releases || []).some(x => sameTitle(album, x.title))));
        const metadata = found.length ? this._formatRecordingResult(bestRecording(found, { title, album })) : null;
        this.cache.set(cacheKey, metadata);
        return metadata;
    }

    async searchRelease({ album, artist }) {
        if (!album && !artist) return null;
        const cacheKey = `rel:${album || ''}|${artist || ''}`;
        if (this.cache.has(cacheKey)) return this.cache.get(cacheKey);

        const clean = (s) => (s || '').replace(/["\\]/g, ' ').trim();
        const unquote = (s) => (s || '').replace(/[^\w\s]/g, ' ').replace(/\s+/g, ' ').trim();

        const queries = [];
        if (album && artist) {
            queries.push(`release:"${clean(album)}" AND artist:"${clean(artist)}"`);
            queries.push(`release:(${unquote(album)}) AND artist:(${unquote(artist)})`);
        } else if (album) {
            queries.push(`release:"${clean(album)}"`);
        }

        for (const q of queries) {
            const url = `https://${this.host}/ws/2/release/?query=${encodeURIComponent(q)}&limit=3&fmt=json`;
            try {
                const res = await this._getJson(url);
                if (res && Array.isArray(res.releases) && res.releases.length > 0) {
                    const best = res.releases[0];
                    const fullRelease = await this.getRelease(best.id);
                    this.cache.set(cacheKey, fullRelease);
                    return fullRelease;
                }
            } catch (_) {}
        }
        this.cache.set(cacheKey, null);
        return null;
    }

    async getRelease(releaseMbid) {
        if (!releaseMbid) return null;
        const cacheKey = `rel_mbid:${releaseMbid}`;
        if (this.cache.has(cacheKey)) return this.cache.get(cacheKey);

        const url = `https://${this.host}/ws/2/release/${releaseMbid}?inc=recordings+artist-credits+labels+genres+tags+ratings+media&fmt=json`;
        try {
            const res = await this._getJson(url);
            this.cache.set(cacheKey, res);
            return res;
        } catch (_) {
            return null;
        }
    }

    async getCoverArt(releaseMbid, releaseGroupMbid) {
        if (!releaseMbid && !releaseGroupMbid) return null;

        const cacheKey = `art:${releaseMbid || releaseGroupMbid}`;
        if (this.cache.has(cacheKey)) return this.cache.get(cacheKey);

        if (releaseMbid) {
            try {
                const url = `https://coverartarchive.org/release/${releaseMbid}`;
                const res = await this._getJson(url);
                if (res && Array.isArray(res.images) && res.images.length > 0) {
                    const front = res.images.find(img => img.front) || res.images[0];
                    const art = {
                        image: front.image,
                        thumbnails: front.thumbnails || {},
                        source: 'release'
                    };
                    this.cache.set(cacheKey, art);
                    return art;
                }
            } catch (_) {}
        }

        if (releaseGroupMbid) {
            try {
                const url = `https://coverartarchive.org/release-group/${releaseGroupMbid}`;
                const res = await this._getJson(url);
                if (res && Array.isArray(res.images) && res.images.length > 0) {
                    const front = res.images.find(img => img.front) || res.images[0];
                    const art = {
                        image: front.image,
                        thumbnails: front.thumbnails || {},
                        source: 'release-group'
                    };
                    this.cache.set(cacheKey, art);
                    return art;
                }
            } catch (_) {}
        }

        this.cache.set(cacheKey, null);
        return null;
    }

    _formatRecordingResult(rec) {
        const release = (rec.releases && rec.releases[0]) || null;
        const artistCredit = (rec['artist-credit'] && rec['artist-credit'][0]) || null;
        const artistObj = artistCredit ? (artistCredit.artist || artistCredit) : null;

        const genres = [];
        if (Array.isArray(rec.genres)) rec.genres.forEach(g => genres.push(g.name));
        if (Array.isArray(rec.tags)) rec.tags.forEach(t => genres.push(t.name));
        if (release && Array.isArray(release.tags)) release.tags.forEach(t => genres.push(t.name));

        return {
            recordingMbid: rec.id,
            title: rec.title,
            length: rec.length ? Math.round(rec.length / 1000) : null,
            score: rec.score || 100,
            artist: artistObj ? artistObj.name : (rec['artist-credit'] ? rec['artist-credit'].map(c => c.name || c.artist?.name).join(', ') : ''),
            artistMbid: artistObj ? artistObj.id : null,
            artistSortName: artistObj ? artistObj['sort-name'] : '',
            artistType: artistObj ? artistObj.type : '',
            artistCountry: artistObj ? artistObj.country : '',
            album: release ? release.title : '',
            releaseMbid: release ? release.id : null,
            releaseGroupMbid: release && release['release-group'] ? release['release-group'].id : null,
            releaseDate: release ? release.date : (rec['first-release-date'] || ''),
            releaseYear: release && release.date ? release.date.slice(0, 4) : (rec['first-release-date'] ? rec['first-release-date'].slice(0, 4) : ''),
            trackNumber: (release && release.media && release.media[0] && release.media[0].track && release.media[0].track[0]) ? release.media[0].track[0].number : null,
            country: release ? release.country : '',
            status: release ? release.status : '',
            genres: [...new Set(genres)].slice(0, 5),
        };
    }
}

module.exports = { MusicBrainzClient, DEFAULT_USER_AGENT, recordingQuery, sameSong };
