const fs = require('fs');
const path = require('path');
const http = require('http');
const { execFile } = require('child_process');
const config = require('../config');
const { nameKey, primaryArtist, albumArtist, searchQuery } = require('./names');
const { unwantedVersion, isExplicit } = require('./versions');

/** Sort step: a release that says explicit before one that does not (docs/PLAN-20261206-SONG-VERSIONS.md, step 1). */
const explicitFirst = (a, b) => Number(isExplicit(b.title)) - Number(isExplicit(a.title));

class LocalDownloadReconstructor {
    constructor(options = {}) {
        this.jackettUrl = options.jackettUrl || config.JACKETT_URL;
        this.jackettApiKey = options.jackettApiKey || config.JACKETT_API_KEY;
        this.qbitUrl = options.qbitUrl || config.QBITTORRENT_URL;
        this.qbitUser = options.qbitUser || config.QBITTORRENT_USER;
        this.qbitPass = options.qbitPass || config.QBITTORRENT_PASS;
        this.maxLibrarySizeGb = options.maxLibrarySizeGb || config.MAX_LIBRARY_SIZE_GB || 35.0;
        this.jackettConfigDir = options.jackettConfigDir || 'C:\\ProgramData\\Jackett\\Indexers';
        this._tagCache = null;
        this.qbitSid = null;
    }

    /**
     * Compute current total library disk space used in G:\Music
     */
    getLibraryStorageUsage() {
        let totalBytes = 0;
        const targetDir = config.MUSIC_DIR;

        const scanSize = (dir) => {
            if (!fs.existsSync(dir)) return;
            try {
                const entries = fs.readdirSync(dir, { withFileTypes: true });
                for (const entry of entries) {
                    const fullPath = path.join(dir, entry.name);
                    if (entry.isDirectory()) {
                        // Skip Apple Music backup snapshot directory from media calculation
                        if (entry.name.toLowerCase() === 'applemusic_backup') continue;
                        scanSize(fullPath);
                    } else if (entry.isFile()) {
                        const ext = path.extname(entry.name).toLowerCase();
                        if (config.SUPPORTED_AUDIO_EXT.has(ext)) {
                            const stat = fs.statSync(fullPath);
                            totalBytes += stat.size;
                        }
                    }
                }
            } catch (_) {}
        };

        scanSize(targetDir);

        const usedGb = parseFloat((totalBytes / (1024 * 1024 * 1024)).toFixed(2));
        const maxGb = this.maxLibrarySizeGb;
        const remainingGb = parseFloat(Math.max(0, maxGb - usedGb).toFixed(2));
        const percentUsed = Math.min(100, Math.round((usedGb / maxGb) * 100));

        return {
            usedBytes: totalBytes,
            usedGb,
            maxGb,
            remainingGb,
            percentUsed,
            targetDir,
            isCapReached: usedGb >= maxGb
        };
    }

    /**
     * Search Jackett for releases matching a song / album query.
     */
    /**
     * Resolve the indexers carrying a Jackett tag by reading the Jackett
     * indexer configs. Jackett's HTTP API does not expose tags.
     */
    resolveTaggedIndexers(tag) {
        if (!tag) return [];
        if (this._tagCache && this._tagCache.tag === tag && Date.now() - this._tagCache.at < 60000) {
            return this._tagCache.ids;
        }

        const wanted = tag.toLowerCase();
        const ids = [];
        try {
            for (const file of fs.readdirSync(this.jackettConfigDir)) {
                if (!file.toLowerCase().endsWith('.json')) continue;
                try {
                    const entries = JSON.parse(fs.readFileSync(path.join(this.jackettConfigDir, file), 'utf8'));
                    if (!Array.isArray(entries)) continue;
                    const entry = entries.find(item => item && item.id === 'tags');
                    const value = entry && typeof entry.value === 'string' ? entry.value : '';
                    const tags = value.split(',').map(t => t.trim().toLowerCase()).filter(Boolean);
                    if (tags.includes(wanted)) ids.push(file.replace(/\.json$/i, ''));
                } catch (_) {}
            }
        } catch (_) {}

        this._tagCache = { tag, at: Date.now(), ids };
        return ids;
    }

    _searchQbitPlugin(engine, query, { timeout = 6500 } = {}) {
        query = searchQuery(query);          // dashes and curly quotes as indexers read them
        return new Promise((resolve) => {
            const localAppData = process.env.LOCALAPPDATA || 'C:\\Users\\Administrator\\AppData\\Local';
            const novaScript = path.join(localAppData, 'qBittorrent', 'nova3', 'nova2.py');
            if (!fs.existsSync(novaScript)) return resolve([]);

            execFile('python', [novaScript, engine, 'all', query], { timeout, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => {
                if (!stdout) return resolve([]);
                const rawItems = [];
                for (const line of stdout.split(/\r?\n/)) {
                    const parts = line.trim().split('|');
                    if (parts.length < 5) continue;
                    const [link, rawName, sizeStr, seedsStr, leechStr] = parts;
                    rawItems.push({
                        Title: rawName.replace(/%7C/g, '|').trim(),
                        Tracker: engine.charAt(0).toUpperCase() + engine.slice(1),
                        Size: parseInt(sizeStr, 10) > 0 ? parseInt(sizeStr, 10) : 0,
                        Seeders: parseInt(seedsStr, 10) > 0 ? parseInt(seedsStr, 10) : 0,
                        Peers: parseInt(leechStr, 10) > 0 ? parseInt(leechStr, 10) : 0,
                        MagnetUri: link.startsWith('magnet:') ? link : null,
                        Link: !link.startsWith('magnet:') ? link : null
                    });
                }
                resolve(this._processAndRankReleases(rawItems));
            });
        });
    }

    _searchIndexer(indexerId, query, { category = 3000, timeout = 5500 } = {}) {
        query = searchQuery(query);          // dashes and curly quotes as indexers read them
        return new Promise((resolve) => {
            try {
                const encodedQuery = encodeURIComponent(query);
                let endpoint = `${this.jackettUrl}/api/v2.0/indexers/${encodeURIComponent(indexerId)}/results?apikey=${this.jackettApiKey}&Query=${encodedQuery}`;
                if (category) endpoint += `&Category=${encodeURIComponent(category)}`;
                const url = new URL(endpoint);

                const req = http.request({
                    hostname: url.hostname,
                    port: url.port || 9117,
                    path: url.pathname + url.search,
                    method: 'GET',
                    headers: { 'Accept': 'application/json' },
                    timeout
                }, (res) => {
                    let data = '';
                    res.on('data', chunk => { data += chunk; });
                    res.on('end', () => {
                        try {
                            const parsed = JSON.parse(data);
                            resolve(this._processAndRankReleases(Array.isArray(parsed.Results) ? parsed.Results : []));
                        } catch (_) {
                            resolve([]);
                        }
                    });
                });

                req.on('error', () => resolve([]));
                req.on('timeout', () => { req.destroy(); resolve([]); });
                req.end();
            } catch (_) {
                resolve([]);
            }
        });
    }

    /**
     * Search Jackett. When a tag is supplied the query is sent to the indexers
     * carrying that tag. If stopAtSeeders is null, all indexers are queried
     * concurrently for fast response.
     */
    async searchJackett(query, { tag = null, category = 3000, timeout = 10000, stopAtSeeders = null, filter = null } = {}) {
        if (!query) return [];

        const indexers = tag ? this.resolveTaggedIndexers(tag) : [];
        if (tag && indexers.length === 0) {
            return [];
        }
        if (!tag && indexers.length === 0) {
            return this._searchIndexer('all', query, { category, timeout });
        }

        if (stopAtSeeders === null) {
            const resultsByIndexer = await Promise.all(
                indexers.map(indexer => this._searchIndexer(indexer, query, { category, timeout }))
            );
            const merged = new Map();
            for (const releases of resultsByIndexer) {
                for (const release of releases) {
                    if (!merged.has(release.title)) merged.set(release.title, release);
                }
            }
            return [...merged.values()].sort((a, b) => b.score - a.score);
        }

        const merged = new Map();
        for (const indexer of indexers) {
            const releases = await this._searchIndexer(indexer, query, { category, timeout });
            for (const release of releases) {
                if (!merged.has(release.title)) merged.set(release.title, release);
            }
            if (stopAtSeeders !== null) {
                const hasThresholdRelease = [...merged.values()].some(r => (!filter || filter(r)) && (r.seeders || 0) >= stopAtSeeders);
                if (hasThresholdRelease) break;
            }
        }
        return [...merged.values()].sort((a, b) => b.score - a.score);
    }
    /**
     * Quality Classifier:
     * - MP3 128k / 192k ➔ Tier 1 (Preferred Low Quality)
     * - MP3 320k / AAC / VBR ➔ Tier 2 (Standard Lossy)
     * - FLAC / ALAC / Lossless ➔ Tier 3 (Lossless - Needs Confirmation)
     */
    _classifyQuality(title) {
        const t = (title || '').toLowerCase();

        // 1. Check for Lossless
        if (t.includes('flac') || t.includes('alac') || t.includes('lossless') || t.includes('wavpack') || t.includes('ape') || t.includes('24bit') || t.includes('24-bit')) {
            return {
                category: 'lossless',
                label: 'Lossless (FLAC/ALAC)',
                score: 10,
                isLossless: true,
                needsConfirmation: true
            };
        }

        // 2. Check for Preferred Low Quality (128kbps - 192kbps)
        if (t.includes('128') || t.includes('128k') || t.includes('128kbps') || t.includes('160k') || t.includes('192k') || t.includes('192kbps') || t.includes('v2')) {
            return {
                category: 'low-lossy',
                label: 'MP3 128k / 192k (Preferred)',
                score: 100,
                isLossless: false,
                needsConfirmation: false
            };
        }

        // 3. Check for Mid / High Quality Lossy (256k, 320k, V0, AAC)
        if (t.includes('320') || t.includes('320k') || t.includes('320kbps') || t.includes('256k') || t.includes('v0') || t.includes('mp3') || t.includes('aac')) {
            return {
                category: 'high-lossy',
                label: 'MP3 / AAC Lossy',
                score: 80,
                isLossless: false,
                needsConfirmation: false
            };
        }

        // Default standard lossy
        return {
            category: 'standard-lossy',
            label: 'Audio Release',
            score: 50,
            isLossless: false,
            needsConfirmation: false
        };
    }

    _processAndRankReleases(rawResults) {
        const processed = rawResults.map(r => {
            const quality = this._classifyQuality(r.Title);
            const sizeBytes = r.Size || 0;
            const sizeMb = (sizeBytes / (1024 * 1024)).toFixed(1);

            return {
                title: r.Title,
                tracker: r.Tracker || 'Jackett',
                size: sizeBytes,
                formattedSize: `${sizeMb} MB`,
                seeders: r.Seeders || 0,
                leechers: r.Peers || 0,
                magnetUrl: r.MagnetUri,
                downloadUrl: r.Link,
                quality: quality.label,
                qualityCategory: quality.category,
                score: quality.score + (Math.min(50, r.Seeders || 0)),
                isLossless: quality.isLossless,
                needsConfirmation: quality.needsConfirmation
            };
        });

        // Sort by quality score first, then seeders
        processed.sort((a, b) => b.score - a.score);
        return processed;
    }

    _normalizeKey(value) {
        return nameKey(value);   // phase 6: the shared comparison
    }

    /**
     * Clean and split a string into lowercase alphanumeric tokens, stripping accents.
     */
    _cleanTokens(str) {
        if (!str) return [];
        return this._normalizeKey(str)
            .split(' ')
            .filter(t => t.length > 0);
    }

    /**
     * Lexical token-based matching: checks if releaseTitle contains the
     * required targetTitle tokens (song title or album) and artist tokens.
     */
    /**
     * A token is in the release title as a whole word; tokens of 5+ letters may also sit inside a longer word
     * ("peppers" in "pepperss", a glued "ofmice"). Short ones may not: "art" is not in "heart", "red" not in "fred".
     */
    _hasToken(normRelease, token) {
        return normRelease.includes(' ' + token + ' ') || (token.length >= 5 && normRelease.includes(token));
    }

    /**
     * Releases that are someone else playing the music, or a live or clean version (docs/PLAN-20261206-SONG-VERSIONS.md,
     * step 1, versions.js): excluded unless the request itself asks for them.
     */
    _isUnwantedVariant(releaseTitle, artist, targetTitle) {
        const norm = ' ' + this._normalizeKey(releaseTitle) + ' ';
        const wanted = ' ' + this._normalizeKey(`${artist} ${targetTitle}`) + ' ';
        const words = ['karaoke', 'tribute', 'instrumental', 'instrumentals', 'covers', 'covered', 'lullaby', 'lullabies',
            '8 bit', 'made famous', 'originally performed', 'piano versions', 'string quartet', 'backing track'];
        if (words.some(w => norm.includes(` ${w} `) && !wanted.includes(` ${w} `))) return true;
        if (unwantedVersion(releaseTitle, `${artist} ${targetTitle}`)) return true;
        const isVariousWanted = /\b(various|va)\b/.test(this._normalizeKey(artist));
        return !isVariousWanted && (norm.includes(' various artists ') || norm.startsWith(' va '));
    }

    _isExactReleaseMatch(releaseTitle, artist, targetTitle) {
        if (!releaseTitle || !targetTitle) return false;
        const normRelease = ' ' + this._normalizeKey(releaseTitle) + ' ';
        if (this._isUnwantedVariant(releaseTitle, artist, targetTitle)) return false;

        // 1. Target tokens (track title or album title)
        const allTargetTokens = this._cleanTokens(targetTitle);
        if (allTargetTokens.length === 0) return false;

        // Strip scene tag noise words that might be in target title if any
        const filteredTarget = allTargetTokens.filter(t => !['remastered', 'deluxe', 'edition', 'version'].includes(t));
        const tokensToMatch = filteredTarget.length > 0 ? filteredTarget : allTargetTokens;

        // Match tokens against release title
        const matchedCount = tokensToMatch.filter(t => this._hasToken(normRelease, t)).length;
        if (tokensToMatch.length <= 3) {
            if (matchedCount !== tokensToMatch.length) return false;
        } else {
            // For longer titles (4+ words), require at least 75% token containment
            if ((matchedCount / tokensToMatch.length) < 0.75) return false;
        }

        // 2. Artist tokens (if artist is provided): all of a one- or two-word name, else at least half of it
        // (one word was enough before, so "Red" alone passed for Red Hot Chili Peppers)
        if (artist) {
            const allArtistTokens = this._cleanTokens(artist).filter(t => !['the', 'and', 'feat', 'ft', 'vs', 'dj'].includes(t));
            const significantArtist = allArtistTokens.filter(t => t.length > 1);
            const artistTokens = significantArtist.length > 0 ? significantArtist : allArtistTokens;

            if (artistTokens.length > 0) {
                const matchedArtist = artistTokens.filter(t => this._hasToken(normRelease, t)).length;
                const needed = artistTokens.length <= 2 ? artistTokens.length : Math.ceil(artistTokens.length / 2);
                if (matchedArtist < needed) return false;
            }
        }

        return true;
    }

    /**
     * Release selection algorithm:
     * - Hard ceiling: filesize <= (trackCount * 30MB)
     * - Route #1 (> 2 exact title matches):
     *     Tier 1: <= (trackCount * 5MB)  -> top by seeders
     *     Tier 2: <= (trackCount * 10MB) -> top by seeders
     *     Tier 3: <= (trackCount * 30MB) -> top by seeders
     * - Route #2 (<= 2 exact title matches):
     *     Top by seeders under the 30MB/track ceiling
     * - No match found: null
     */
    _selectBestRelease(releases, { artist = '', targetTitle = '', trackCount = 1, seedersFirst = config.COMPRESS_ENABLED } = {}) {
        const count = Math.max(1, parseInt(trackCount, 10) || 1);
        if (seedersFirst) return this._selectBySeeders(releases, { artist, targetTitle, count });
        const maxBytes = count * 30 * 1024 * 1024;
        const tier1Bytes = count * 5 * 1024 * 1024;
        const tier2Bytes = count * 10 * 1024 * 1024;

        if (!Array.isArray(releases) || releases.length === 0) {
            return {
                bestRelease: null,
                route: null,
                tier: null,
                tierLabel: 'No releases found',
                exactMatchesCount: 0,
                candidates: []
            };
        }

        // Filter valid releases with links and seeders >= 1
        const viableReleases = releases.filter(r => (r.magnetUrl || r.downloadUrl) && (r.seeders || 0) >= 1);

        // Find exact lexical title/artist matches
        const exactMatches = viableReleases.filter(r => this._isExactReleaseMatch(r.title, artist, targetTitle));

        // If no exact matches passed lexical check, return null
        if (exactMatches.length === 0) {
            return {
                bestRelease: null,
                route: null,
                tier: null,
                tierLabel: 'No exact title match',
                exactMatchesCount: 0,
                candidates: viableReleases.slice(0, 5)
            };
        }

        // Sort comparator: seeders descending, then explicit first (step 1), score descending, size ascending
        const seederSorter = (a, b) => (b.seeders || 0) - (a.seeders || 0) || explicitFirst(a, b) || (b.score || 0) - (a.score || 0) || (a.size || 0) - (b.size || 0);

        if (exactMatches.length > 2) {
            // ==========================================
            // Route #1: Plenty of results (> 2 matches)
            // ==========================================
            // Tier 1: <= (trackCount * 5MB)
            const tier1 = exactMatches.filter(r => (r.size || 0) <= tier1Bytes).sort(seederSorter);
            if (tier1.length > 0) {
                return {
                    bestRelease: tier1[0],
                    route: 1,
                    tier: 1,
                    tierLabel: `Tier 1 (<= ${count * 5}MB)`,
                    exactMatchesCount: exactMatches.length,
                    candidates: tier1.slice(0, 5)
                };
            }

            // Tier 2: <= (trackCount * 10MB)
            const tier2 = exactMatches.filter(r => (r.size || 0) <= tier2Bytes).sort(seederSorter);
            if (tier2.length > 0) {
                return {
                    bestRelease: tier2[0],
                    route: 1,
                    tier: 2,
                    tierLabel: `Tier 2 (<= ${count * 10}MB)`,
                    exactMatchesCount: exactMatches.length,
                    candidates: tier2.slice(0, 5)
                };
            }

            // Tier 3: <= (trackCount * 30MB)
            const tier3 = exactMatches.filter(r => (r.size || 0) <= maxBytes).sort(seederSorter);
            if (tier3.length > 0) {
                return {
                    bestRelease: tier3[0],
                    route: 1,
                    tier: 3,
                    tierLabel: `Tier 3 (<= ${count * 30}MB)`,
                    exactMatchesCount: exactMatches.length,
                    candidates: tier3.slice(0, 5)
                };
            }

            // All candidates exceeded the 30MB/track hard limit
            return {
                bestRelease: null,
                route: 1,
                tier: null,
                tierLabel: `Exceeded size ceiling (> ${count * 30}MB)`,
                exactMatchesCount: exactMatches.length,
                candidates: exactMatches.slice(0, 5)
            };
        } else {
            // ==========================================
            // Route #2: Few results (<= 2 matches)
            // ==========================================
            const eligible = exactMatches.filter(r => (r.size || 0) <= maxBytes).sort(seederSorter);
            if (eligible.length > 0) {
                return {
                    bestRelease: eligible[0],
                    route: 2,
                    tier: null,
                    tierLabel: `Route 2 (Few results, <= ${count * 30}MB)`,
                    exactMatchesCount: exactMatches.length,
                    candidates: eligible.slice(0, 5)
                };
            }

            // Met match but exceeded maximum size
            return {
                bestRelease: null,
                route: 2,
                tier: null,
                tierLabel: `Exceeded size ceiling (> ${count * 30}MB)`,
                exactMatchesCount: exactMatches.length,
                candidates: exactMatches.slice(0, 5)
            };
        }
    }

    /**
     * Selection when finished downloads are compressed (config.COMPRESS_ENABLED): the exact matches ranked by seeders
     * (then quality score, then smaller size). No size ceiling (operator, Tue 01 Dec 2026: the old 120 MB a track
     * could leave out a hi-res album wanted for one of its songs): a torrent bigger than the request only brings in
     * the requested songs when they can be told apart; the other completed songs are posted to CLaMP 3 (live server
     * only, no retry) and deleted with the torrent at cleanup (finish-service.js).
     */
    _selectBySeeders(releases, { artist, targetTitle }) {
        const viable = (releases || []).filter(r => (r.magnetUrl || r.downloadUrl) && (r.seeders || 0) >= 1);
        const exact = viable.filter(r => this._isExactReleaseMatch(r.title, artist, targetTitle));
        if (exact.length === 0) {
            return { bestRelease: null, route: null, tier: null, tierLabel: 'No exact title match', exactMatchesCount: 0, candidates: viable.slice(0, 5) };
        }
        const sorter = (a, b) => (b.seeders || 0) - (a.seeders || 0) || explicitFirst(a, b) || (b.score || 0) - (a.score || 0) || (a.size || 0) - (b.size || 0);
        const ranked = exact.sort(sorter);
        return {
            bestRelease: ranked[0],
            route: 3,
            tier: null,
            tierLabel: 'Seeders first (compressed after download)',
            exactMatchesCount: exact.length,
            candidates: ranked.slice(0, 5),
        };
    }

    /**
     * Build album-level download suggestions from a playlist, keeping only
     * albums that have at least one track missing from the library.
     */
    buildSuggestions(playlist, libraryTracks = [], { maxAlbums = 10 } = {}) {
        const ownedExactTracks = new Set();
        const ownedAnyTracks = new Set();
        const ownedAlbums = new Set();
        for (const track of libraryTracks) {
            const artistKey = this._normalizeKey(track.artist);
            const titleKey = this._normalizeKey(track.title);
            const albumKey = this._normalizeKey(track.album);
            // a song is owned under its full credit and under its primary artist: the library may tag
            // "Metro Boomin & 21 Savage" where the playlist says "Metro Boomin", or the other way round
            const primaryKey = this._normalizeKey(primaryArtist(track.artist));
            for (const aKey of new Set([artistKey, primaryKey])) {
                if (aKey && titleKey) {
                    ownedAnyTracks.add(`${aKey}|${titleKey}`);
                    if (albumKey) ownedExactTracks.add(`${aKey}|${albumKey}|${titleKey}`);
                }
                if (aKey && albumKey) ownedAlbums.add(`${aKey}|${albumKey}`);
            }
        }

        // one album per (album, primary artist): a playlist credits each track ("Metro Boomin & 21 Savage"), and
        // grouping on those credits split one album into one "album" per featured artist (Wed 09 Dec 2026)
        const albums = new Map();
        for (const track of playlist.tracks || []) {
            if (!track.title && !track.album) continue;
            const artist = track.artist || '';
            const album = track.album || track.title;
            const albumKey = this._normalizeKey(album);
            const key = `${this._normalizeKey(primaryArtist(artist))}|${albumKey}`;
            if (!albums.has(key)) albums.set(key, { album, credits: [], tracks: [] });
            albums.get(key).credits.push(artist);

            const titleKey = this._normalizeKey(track.title);
            const artistKeys = [...new Set([this._normalizeKey(artist), this._normalizeKey(primaryArtist(artist))])].filter(Boolean);
            const isOwned = artistKeys.some(a => ownedExactTracks.has(`${a}|${albumKey}|${titleKey}`)
                || (!track.album && ownedAnyTracks.has(`${a}|${titleKey}`)));

            albums.get(key).tracks.push({
                title: track.title,
                artist,
                album,
                owned: isOwned,
            });
        }

        const suggestions = [];
        for (const entry of albums.values()) {
            const missing = entry.tracks.filter(t => !t.owned);
            if (missing.length === 0) continue;
            entry.artist = albumArtist(entry.credits);
            suggestions.push({
                artist: entry.artist,
                album: entry.album,
                totalTracks: entry.tracks.length,
                missingCount: missing.length,
                ownedCount: entry.tracks.length - missing.length,
                alreadyInLibrary: ownedAlbums.has(`${this._normalizeKey(entry.artist)}|${this._normalizeKey(entry.album)}`),
                tracks: entry.tracks,
            });
        }

        suggestions.sort((a, b) => b.missingCount - a.missingCount || a.artist.localeCompare(b.artist));

        return {
            playlistName: playlist.name,
            totalTracks: (playlist.tracks || []).length,
            missingTracks: suggestions.reduce((n, s) => n + s.missingCount, 0),
            totalAlbums: suggestions.length,
            returnedAlbums: Math.min(suggestions.length, maxAlbums),
            albums: suggestions.slice(0, maxAlbums),
        };
    }

    _pickByThreshold(releases, thresholds) {
        for (const min of thresholds) {
            const eligible = releases.filter(r => (r.seeders || 0) >= min);
            if (eligible.length > 0) {
                return eligible.slice().sort((a, b) => b.score - a.score)[0];
            }
        }
        return null;
    }

    _thresholdFor(seeders, thresholds) {
        const matched = thresholds.find(t => seeders >= t);
        return matched === undefined ? null : matched;
    }

    _looksLikeAlbum(title, album) {
        const haystack = this._normalizeKey(title);
        const needle = this._normalizeKey(album);
        if (!needle) return true;
        if (haystack.includes(needle)) return true;
        const tokens = needle.split(' ').filter(word => word.length > 2);
        if (tokens.length === 0) return true;
        const matched = tokens.filter(token => haystack.includes(token)).length;
        return matched === tokens.length || (tokens.length > 3 && matched / tokens.length >= 0.8);
    }

    /**
     * Find the best release for one album, using clean queries to Jackett,
     * lexical token matching, and tiered relaxation / few-results routing.
     */
    async findReleaseForAlbum(artist, album, { tag = 'music', trackCount = 10, thresholds = [20, 15, 10, 5], maxQueries = 2 } = {}) {
        const primary = [artist, album].filter(Boolean).join(' ').trim();
        const queries = [];
        if (primary) queries.push(primary);
        if (album && this._normalizeKey(album) !== this._normalizeKey(primary)) queries.push(album);

        const seen = new Map();
        let queriesUsed = 0;

        for (const query of queries.slice(0, maxQueries)) {
            queriesUsed++;
            const releases = await this.searchJackett(query, {
                tag,
                timeout: 10000
            });
            for (const release of releases) {
                if (!release.magnetUrl && !release.downloadUrl) continue;
                if (!seen.has(release.title)) seen.set(release.title, release);
            }
            // Check if we have a viable candidate already clearing top threshold
            const currentSelection = this._selectBestRelease([...seen.values()], {
                artist,
                targetTitle: album,
                trackCount
            });
            if (currentSelection.bestRelease && (currentSelection.bestRelease.seeders || 0) >= thresholds[0]) {
                break;
            }
        }

        let allReleases = [...seen.values()];
        let selection = this._selectBestRelease(allReleases, {
            artist,
            targetTitle: album,
            trackCount
        });

        // Fallback to qBittorrent search plugin (snowfl) if Jackett had no exact match
        if (!selection.bestRelease && primary) {
            const pluginReleases = await this._searchQbitPlugin('snowfl', primary, { timeout: 6500 });
            for (const release of pluginReleases) {
                if (!release.magnetUrl && !release.downloadUrl) continue;
                if (!seen.has(release.title)) seen.set(release.title, release);
            }
            allReleases = [...seen.values()];
            selection = this._selectBestRelease(allReleases, {
                artist,
                targetTitle: album,
                trackCount
            });
        }
        const chosen = selection.bestRelease;
        const candidates = selection.candidates.length > 0 ? selection.candidates : allReleases.slice(0, 5);

        return {
            query: primary,
            queriesUsed,
            found: !!chosen,
            threshold: chosen ? this._thresholdFor(chosen.seeders || 0, thresholds) : null,
            route: selection.route,
            tier: selection.tier,
            tierLabel: selection.tierLabel,
            exactMatchesCount: selection.exactMatchesCount,
            bestRelease: chosen,
            candidates,
            allReleases: allReleases.slice(0, 5)
        };
    }

    /**
     * Match a bounded list of albums sequentially, applying the selection algorithm per album.
     */
    async matchAlbums(albums, { maxAlbums = 10, tag = 'music', thresholds } = {}) {
        const limited = (albums || []).slice(0, maxAlbums);
        const results = new Array(limited.length);
        const concurrency = 3;
        let cursor = 0;
        const worker = async () => {
            while (cursor < limited.length) {
                const idx = cursor++;
                const album = limited[idx];
                const trackCount = album.totalTracks || 10;
                const match = await this.findReleaseForAlbum(album.artist, album.album, { tag, thresholds, trackCount });
                results[idx] = { ...album, ...match };
            }
        };
        await Promise.all(Array.from({ length: Math.min(concurrency, limited.length) }, () => worker()));
        const matchedCount = results.filter(r => r.found).length;
        return {
            totalAlbums: limited.length,
            matchedCount,
            unmatchedCount: limited.length - matchedCount,
            queriesUsed: results.reduce((n, r) => n + (r.queriesUsed || 0), 0),
            results,
        };
    }

    _magnetHash(url) {
        const match = /xt=urn:btih:([a-z0-9]+)/i.exec(url || '');
        return match ? match[1].toLowerCase() : null;
    }

    /**
     * Remove a torrent from the isolated qBittorrent instance.
     */
    async cancelDownload(hash, { deleteFiles = false } = {}) {
        if (!hash || typeof hash !== 'string') return { success: false, error: 'Torrent hash is required' };
        const cleanHash = hash.trim().toLowerCase();
        if (!/^[a-f0-9]{40}$/i.test(cleanHash) && !/^[a-z2-7]{32}$/i.test(cleanHash)) {
            return { success: false, error: 'Invalid torrent hash format' };
        }
        await this._ensureQbitAuth();
        const parsedUrl = new URL(this.qbitUrl);
        const body = `hashes=${encodeURIComponent(cleanHash)}&deleteFiles=${deleteFiles ? 'true' : 'false'}`;

        return new Promise((resolve) => {
            const headers = {
                'Content-Type': 'application/x-www-form-urlencoded',
                'Content-Length': Buffer.byteLength(body)
            };
            if (this.qbitSid) headers['Cookie'] = this.qbitSid;

            const req = http.request({
                hostname: parsedUrl.hostname,
                port: parsedUrl.port || 8082,
                path: '/api/v2/torrents/delete',
                method: 'POST',
                headers,
                timeout: 8000
            }, (res) => {
                let data = '';
                res.on('data', c => { data += c; });
                res.on('end', () => resolve({ success: res.statusCode === 200, status: res.statusCode, hash }));
            });
            req.on('error', (err) => resolve({ success: false, error: err.message }));
            req.on('timeout', () => { req.destroy(); resolve({ success: false, error: 'qBittorrent timeout' }); });
            req.write(body);
            req.end();
        });
    }

    /**
     * Match tracks from a selected playlist against Jackett (bounded by maxTracks).
     */
    async matchPlaylistTracks(playlist, { maxTracks = 25 } = {}) {
        if (!playlist || !playlist.tracks) {
            return { success: false, error: 'Invalid playlist data' };
        }

        const matches = [];
        const storageUsage = this.getLibraryStorageUsage();
        const limit = Number.isInteger(maxTracks) && maxTracks > 0 ? Math.min(maxTracks, 50) : 25;
        const tracksToMatch = playlist.tracks.slice(0, limit);

        for (const track of tracksToMatch) {
            const query = `${track.artist} ${track.title}`.trim();
            const releases = await this.searchJackett(query, { tag: 'music', timeout: 8000 });

            // Apply new selection algorithm with trackCount = 1
            const selection = this._selectBestRelease(releases, {
                artist: track.artist,
                targetTitle: track.title,
                trackCount: 1
            });
            const bestRelease = selection.bestRelease;

            matches.push({
                track,
                query,
                matchFound: !!bestRelease,
                route: selection.route,
                tier: selection.tier,
                tierLabel: selection.tierLabel,
                exactMatchesCount: selection.exactMatchesCount,
                bestRelease: bestRelease ? {
                    title: bestRelease.title,
                    tracker: bestRelease.tracker,
                    formattedSize: bestRelease.formattedSize,
                    sizeBytes: bestRelease.size,
                    seeders: bestRelease.seeders,
                    quality: bestRelease.quality,
                    isLossless: bestRelease.isLossless,
                    needsConfirmation: bestRelease.needsConfirmation,
                    magnetUrl: bestRelease.magnetUrl,
                    downloadUrl: bestRelease.downloadUrl,
                    route: selection.route,
                    tier: selection.tier,
                    tierLabel: selection.tierLabel
                } : null,
                allReleases: releases.slice(0, 5)
            });
        }

        const totalEstimatedBytes = matches.reduce((acc, m) => acc + (m.bestRelease?.sizeBytes || 0), 0);
        const totalEstimatedMb = (totalEstimatedBytes / (1024 * 1024)).toFixed(1);
        const totalEstimatedGb = (totalEstimatedBytes / (1024 * 1024 * 1024)).toFixed(2);

        const wouldExceedCap = (storageUsage.usedBytes + totalEstimatedBytes) > (storageUsage.maxGb * 1024 * 1024 * 1024);

        return {
            success: true,
            playlistName: playlist.name,
            totalTracks: playlist.tracks.length,
            scannedTracks: tracksToMatch.length,
            matchedCount: matches.filter(m => m.matchFound).length,
            totalEstimatedMb: `${totalEstimatedMb} MB`,
            totalEstimatedGb: `${totalEstimatedGb} GB`,
            storageUsage,
            wouldExceedCap,
            matches
        };
    }

    /**
     * Authenticate against the isolated VaultStreaming qBittorrent WebUI.
     */
    async _ensureQbitAuth() {
        if (!this.qbitUser || !this.qbitPass) return true;
        if (this.qbitSid) return true;

        const parsedUrl = new URL(this.qbitUrl);
        const postData = `username=${encodeURIComponent(this.qbitUser)}&password=${encodeURIComponent(this.qbitPass)}`;

        return new Promise((resolve) => {
            const req = http.request({
                hostname: parsedUrl.hostname,
                port: parsedUrl.port || 80,
                path: '/api/v2/auth/login',
                method: 'POST',
                headers: {
                    'Content-Type': 'application/x-www-form-urlencoded',
                    'Content-Length': Buffer.byteLength(postData)
                },
                timeout: 8000
            }, (res) => {
                let body = '';
                res.on('data', c => { body += c; });
                res.on('end', () => {
                    const cookies = res.headers['set-cookie'] || [];
                    const sid = (Array.isArray(cookies) ? cookies : [cookies]).find(x => x.startsWith('SID='));
                    if (sid) this.qbitSid = sid.split(';')[0];
                    resolve(res.statusCode === 200 && body.includes('Ok.'));
                });
            });
            req.on('error', () => resolve(false));
            req.on('timeout', () => { req.destroy(); resolve(false); });
            req.write(postData);
            req.end();
        });
    }

    /**
     * Send approved releases to the isolated VaultStreaming qBittorrent (category 'music').
     */
    async queueDownload(release, allowLossless = false) {
        if (!release || (!release.magnetUrl && !release.downloadUrl)) {
            return { success: false, error: 'No download URL or magnet link provided' };
        }

        // No storage cap here (operator, Tue 01 Dec 2026): qBittorrent checks the free disk space before downloading.

        // Lossless Confirmation Check
        if (release.isLossless && !allowLossless) {
            return {
                success: false,
                confirmationRequired: true,
                error: `Release is Lossless (${release.quality}). Explicit user confirmation required.`
            };
        }

        const target = release.magnetUrl || release.downloadUrl;
        const result = await this._addToQbittorrent(target);
        return { ...result, hash: this._magnetHash(target) };
    }

    async _addToQbittorrent(torrentUrl) {
        await this._ensureQbitAuth();
        const parsedUrl = new URL(this.qbitUrl);
        return new Promise((resolve) => {
            try {
                const boundary = '----WebKitFormBoundary' + Math.random().toString(36).substring(2);
                const postData = [
                    `--${boundary}`,
                    'Content-Disposition: form-data; name="urls"',
                    '',
                    torrentUrl,
                    `--${boundary}`,
                    'Content-Disposition: form-data; name="category"',
                    '',
                    'music',
                    `--${boundary}`,
                    'Content-Disposition: form-data; name="savepath"',
                    '',
                    config.DOWNLOADS_DIR,
                    `--${boundary}--`
                ].join('\r\n');

                const headers = {
                    'Content-Type': `multipart/form-data; boundary=${boundary}`,
                    'Content-Length': Buffer.byteLength(postData)
                };
                if (this.qbitSid) headers['Cookie'] = this.qbitSid;

                const opts = {
                    hostname: parsedUrl.hostname,
                    port: parsedUrl.port || 8082,
                    path: '/api/v2/torrents/add',
                    method: 'POST',
                    headers,
                    timeout: 8000
                };

                const req = http.request(opts, (res) => {
                    let body = '';
                    res.on('data', c => { body += c; });
                    res.on('end', () => {
                        if (res.statusCode === 200 || res.statusCode === 201) {
                            if (typeof body === 'string' && body.trim() === 'Fails.') {
                                resolve({
                                    success: false,
                                    error: 'qBittorrent rejected torrent: Fails.'
                                });
                                return;
                            }
                            resolve({
                                success: true,
                                message: 'Torrent queued in qBittorrent successfully',
                                category: 'music',
                                destination: config.DOWNLOADS_DIR
                            });
                        } else {
                            resolve({
                                success: false,
                                error: `qBittorrent HTTP ${res.statusCode}: ${body || 'Failed to add torrent'}`
                            });
                        }
                    });
                });

                req.on('error', (err) => resolve({ success: false, error: 'qBittorrent connection error: ' + err.message }));
                req.on('timeout', () => { req.destroy(); resolve({ success: false, error: 'qBittorrent timeout' }); });
                req.write(postData);
                req.end();
            } catch (err) {
                resolve({ success: false, error: err.message });
            }
        });
    }
}

module.exports = { LocalDownloadReconstructor };
