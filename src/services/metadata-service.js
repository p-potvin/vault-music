const fs = require('fs');
const path = require('path');
const config = require('../config');
const { MusicBrainzClient } = require('../musicbrainz/client');
const { LocalMusicBrainzDb } = require('../musicbrainz/local-db');
const { extractAudioFileMetadata } = require('../musicbrainz/tag-reader');
const { generateAlbumNfo, generateArtistNfo } = require('../musicbrainz/nfo-generator');
const pipelineRecord = require('./pipeline-record');
const { isPodcast } = require('./song-kind');
const { sameTitle, sameArtist } = require('./tag-check-service');

/**
 * What an album folder's own info (name, artist, year, release) comes from: the first new match that is on the album the
 * song's tags name; else what the folder had, when it is by the songs' artist; else the first new match. A song is often
 * found on a concert or a compilation, and one song matched again renamed its whole album to it (Wed 30 Dec 2026).
 */
function albumInfo(matches, previous) {
    const fresh = matches.filter(m => !m.existing);
    const named = fresh.find(m => m.fileMeta.effectiveAlbum && m.metadata.album && sameTitle(m.fileMeta.effectiveAlbum, m.metadata.album));
    if (named) return named.metadata;
    const first = fresh[0] || matches[0];
    if (fresh.length && previous && previous.album && sameArtist(first.fileMeta.effectiveArtist, previous.artist)) {
        const mb = previous.musicbrainz || {};
        return { ...first.metadata, album: previous.album, artist: previous.artist, releaseYear: previous.year,
            releaseDate: previous.releaseDate, genres: previous.genres, artistMbid: mb.artistMbid,
            releaseMbid: mb.releaseMbid, releaseGroupMbid: mb.releaseGroupMbid };
    }
    return first.metadata;
}

class MetadataService {
    constructor(options = {}) {
        this.raggaeUrl = options.raggaeUrl || config.RAGGAE_URL;
        this.durationOf = options.durationOf || (() => null);     // a song's length in seconds, when the library knows it
        this.localDb = new LocalMusicBrainzDb(this.raggaeUrl);
        this.client = new MusicBrainzClient({
            host: options.host || config.MUSICBRAINZ_HOST,
            rps: options.rps || config.MUSICBRAINZ_RPS
        });
        this.status = {
            isRunning: false,
            total: 0,
            processed: 0,
            matched: 0,
            unmatched: 0,
            coversDownloaded: 0,
            nfosWritten: 0,
            alreadyLinked: 0,
            startTime: null,
            lastRun: null,
            currentTrack: ''
        };
    }

    getStatus() {
        return {
            ...this.status,
            localDbAvailable: this.localDb.isAvailable,
            localDbPath: this.localDb.dbPath,
            remoteHost: this.client.host
        };
    }

    async matchSingleTrack(filePath) {
        const fileMeta = extractAudioFileMetadata(filePath);
        // a podcast (song-kind.js) is never matched against MusicBrainz: no local query, no musicbrainz.org request
        let stored = null;
        try { stored = pipelineRecord.get(filePath).kind || null; } catch (_) { }
        if (isPodcast({ kind: stored, artist: fileMeta.effectiveArtist, albumArtist: fileMeta.effectiveAlbumArtist })) {
            return { filePath, fileMeta, metadata: null, source: 'none', skipped: 'podcast' };
        }
        const searchParams = {
            title: fileMeta.effectiveTitle,
            artist: fileMeta.effectiveArtist,
            album: fileMeta.effectiveAlbum,
            track: fileMeta.embeddedTrack
        };

        let result = null;
        let source = 'none';
        let error = null;

        if (this.localDb.isAvailable) {
            result = await this.localDb.searchRecording(searchParams);
            if (result) {
                source = 'local_db';
                // A recording with no track in the reference has no date or position: the file's own tags fill them.
                if (!result.releaseYear && fileMeta.embeddedYear) result.releaseYear = fileMeta.embeddedYear;
                if (result.trackNumber == null && fileMeta.embeddedTrack) {
                    const n = parseInt(fileMeta.embeddedTrack, 10);
                    if (n > 0) result.trackNumber = n;
                }
            }
        }

        // A local match without a release (a recording on no track, and no
        // catalog release for the album) cannot resolve cover art: ask the
        // remote API then, so artwork, album, year and track number populate.
        if (!result || (!result.releaseMbid && !result.releaseGroupMbid)) {
            try {
                const remote = await this.client.searchRecording({ ...searchParams, duration: this.durationOf(filePath) });
                if (remote) {
                    result = remote;
                    source = 'musicbrainz_api';
                }
            } catch (err) {
                // no answer is not "not found": the song is asked about again at the next press
                if (!result) error = err.status === 503 || err.status === 429 ? 'MusicBrainz is busy' : err.message;
            }
        }

        return {
            filePath,
            fileMeta,
            metadata: result,
            source,
            error
        };
    }

    /**
     * The entry vault-music's tagger wrote for this file in its folder's album.json, when it links the file to a
     * recording (operator, Thu 03 Dec 2026: tagging relinked the songs already linked on every run).
     */
    linkedEntry(filePath, cache = new Map()) {
        const dir = path.dirname(filePath);
        if (!cache.has(dir)) {
            let data = null;
            try { data = JSON.parse(fs.readFileSync(path.join(dir, 'album.json'), 'utf8')); } catch (_) {}
            cache.set(dir, data);
        }
        const data = cache.get(dir);
        if (!data || !Array.isArray(data.tracks)) return null;
        const name = path.basename(filePath).toLowerCase();
        const t = data.tracks.find(x => String(x.file || '').toLowerCase() === name);
        if (!t || !t.recordingMbid) return null;
        const mb = data.musicbrainz || {};
        return {
            filePath,
            fileMeta: { effectiveAlbum: data.album, effectiveArtist: data.artist },
            metadata: {
                title: t.title, artist: t.artist, trackNumber: t.trackNumber, discNumber: t.discNumber,
                recordingMbid: t.recordingMbid, album: data.album, releaseYear: data.year, releaseDate: data.releaseDate,
                genres: data.genres, artistMbid: mb.artistMbid,
                releaseMbid: t.releaseMbid || mb.releaseMbid, releaseGroupMbid: t.releaseGroupMbid || mb.releaseGroupMbid
            },
            source: 'album_json',
            existing: true
        };
    }

    /**
     * The release's cover, from vault-raggae's kept covers first (it asks the Cover Art Archive once on a miss and
     * keeps the answer); MusicBrainz's cover service only when the gateway cannot be reached or does not have the
     * route yet (a gateway older than vault-raggae 0.45.0). Any other answer from the gateway is final.
     */
    async fetchCover(releaseMbid, releaseGroupMbid, coverPath) {
        if (releaseMbid) {
            try {
                const q = releaseGroupMbid ? `?rg=${encodeURIComponent(releaseGroupMbid)}` : '';
                const res = await fetch(`${this.raggaeUrl}/v1/music/cover/${encodeURIComponent(releaseMbid)}${q}`,
                    { signal: AbortSignal.timeout(60000) });
                if (res.ok) {
                    fs.writeFileSync(coverPath, Buffer.from(await res.arrayBuffer()));
                    return { success: true, url: res.url, source: 'gateway' };
                }
                // The route's own 404 says "no cover"; FastAPI's generic "Not Found" means no such route.
                let detail = '';
                try { detail = (await res.json()).detail || ''; } catch (_) {}
                if (!(res.status === 404 && detail === 'Not Found')) return { success: false, source: 'gateway', status: res.status };
            } catch (_) { /* gateway down: the cover service below */ }
        }
        const art = await this.client.getCoverArt(releaseMbid, releaseGroupMbid);
        if (!art || !art.image) return { success: false };
        const url = art.thumbnails?.['500'] || art.image;
        const dl = await this.client.downloadImage(url, coverPath);
        return { success: !!dl.success, url, source: 'caa' };
    }

    /**
     * Writes an album folder's cover (when missing), album.nfo / artist.nfo and album.json from its matched songs.
     * `cover`: what the cover step did ({ ok, source, error }), null when it did not run (a cover is there, or no
     * release). Used by populateLibrary and the Catalog Matching jobs (catalog-jobs.js).
     */
    async writeAlbum(albumDir, albumMatches, { downloadArt = true, writeNfo = true, writeJson = true } = {}) {
        const out = { cover: null, coverDownloaded: false, nfoWritten: false };
        if (albumMatches.length === 0) return out;
        // A folder whose songs were all linked before: only a missing cover is fetched.
        const unchanged = albumMatches.every(m => m.existing);
        let previousAlbum = null;
        try { previousAlbum = JSON.parse(fs.readFileSync(path.join(albumDir, 'album.json'), 'utf8')); } catch (_) {}
        const primary = albumInfo(albumMatches, previousAlbum);
        const albumTitle = primary.album || albumMatches[0].fileMeta.effectiveAlbum || path.basename(albumDir);
        const artistName = primary.artist || albumMatches[0].fileMeta.effectiveArtist || path.basename(path.dirname(albumDir));
        let coverUrl = '';

        // another album's picture is worse than none: the release has to be the one the songs' tags name (or they name none)
        const tagged = albumMatches.map(m => m.fileMeta.effectiveAlbum).filter(Boolean);
        const itsOwn = !tagged.length || tagged.some(t => sameTitle(t, primary.album));
        if (downloadArt && itsOwn && (primary.releaseMbid || primary.releaseGroupMbid)) {
            const coverPath = path.join(albumDir, 'cover.jpg');
            if (!fs.existsSync(coverPath)) {
                try {
                    const got = await this.fetchCover(primary.releaseMbid, primary.releaseGroupMbid, coverPath);
                    out.cover = { ok: !!got.success, source: got.source || null, error: got.success ? null : `no cover (${got.status || 'none'})` };
                    if (got.success) {
                        coverUrl = got.url || '';
                        out.coverDownloaded = true;
                    }
                } catch (err) {
                    out.cover = { ok: false, source: null, error: err.message };
                }
            }
        }
        if (unchanged) return out;

        if (writeNfo) {
            const albumNfoPath = path.join(albumDir, 'album.nfo');
            const nfoXml = generateAlbumNfo({
                album: albumTitle,
                artist: artistName,
                year: primary.releaseYear,
                releaseDate: primary.releaseDate,
                genres: primary.genres,
                releaseMbid: primary.releaseMbid,
                artistMbid: primary.artistMbid,
                coverUrl
            });
            fs.writeFileSync(albumNfoPath, nfoXml, 'utf8');
            out.nfoWritten = true;

            const artistDir = path.dirname(albumDir);
            const artistNfoPath = path.join(artistDir, 'artist.nfo');
            if (!fs.existsSync(artistNfoPath)) {
                const artistXml = generateArtistNfo({
                    artist: artistName,
                    artistSortName: primary.artistSortName,
                    artistMbid: primary.artistMbid,
                    artistCountry: primary.artistCountry,
                    genres: primary.genres
                });
                fs.writeFileSync(artistNfoPath, artistXml, 'utf8');
            }
        }

        if (writeJson) {
            const albumJsonPath = path.join(albumDir, 'album.json');
            // Entries for files this run did not process (a limited run, files outside the scan) stay.
            let previous = [];
            try { previous = JSON.parse(fs.readFileSync(albumJsonPath, 'utf8')).tracks || []; } catch (_) {}
            const processed = new Set(albumMatches.map(m => path.basename(m.filePath).toLowerCase()));
            const kept = previous.filter(t => !processed.has(String(t.file || '').toLowerCase()));
            const albumData = {
                album: albumTitle,
                artist: artistName,
                year: primary.releaseYear,
                releaseDate: primary.releaseDate,
                genres: primary.genres,
                musicbrainz: {
                    releaseMbid: primary.releaseMbid,
                    releaseGroupMbid: primary.releaseGroupMbid,
                    artistMbid: primary.artistMbid
                },
                tracks: kept.concat(albumMatches.map(m => ({
                    file: path.basename(m.filePath),
                    title: m.metadata.title,
                    artist: m.metadata.artist,
                    trackNumber: m.metadata.trackNumber,
                    discNumber: m.metadata.discNumber || null,
                    recordingMbid: m.metadata.recordingMbid,
                    releaseMbid: m.metadata.releaseMbid || null,
                    releaseGroupMbid: m.metadata.releaseGroupMbid || null
                })))
            };
            fs.writeFileSync(albumJsonPath, JSON.stringify(albumData, null, 2), 'utf8');
        }
        return out;
    }

    async populateLibrary(tracks, { downloadArt = true, writeNfo = true, writeJson = true, force = false } = {}) {
        if (this.status.isRunning) return { error: 'Population job is already running' };

        this.status = {
            isRunning: true,
            total: tracks.length,
            processed: 0,
            matched: 0,
            unmatched: 0,
            coversDownloaded: 0,
            nfosWritten: 0,
            alreadyLinked: 0,
            startTime: Date.now(),
            lastRun: null,
            currentTrack: ''
        };

        const results = [];
        const albumTracksMap = new Map();
        const sidecars = new Map();

        // Run processing asynchronously (`running`: awaited by post-download-processor)
        this.running = (async () => {
            try {
                for (const track of tracks) {
                    this.status.currentTrack = `${track.artist} - ${track.title}`;
                    const linked = force ? null : this.linkedEntry(track.filePath, sidecars);
                    const match = linked || await this.matchSingleTrack(track.filePath);
                    this.status.processed++;
                    if (linked) this.status.alreadyLinked++;

                    if (match.metadata) {
                        this.status.matched++;
                        results.push(match);

                        const albumDir = path.dirname(track.filePath);
                        if (!albumTracksMap.has(albumDir)) {
                            albumTracksMap.set(albumDir, []);
                        }
                        albumTracksMap.get(albumDir).push(match);
                    } else {
                        this.status.unmatched++;
                    }
                }

                // Process Album Art & NFOs
                for (const [albumDir, albumMatches] of albumTracksMap.entries()) {
                    const out = await this.writeAlbum(albumDir, albumMatches, { downloadArt, writeNfo, writeJson });
                    if (out.coverDownloaded) this.status.coversDownloaded++;
                    if (out.nfoWritten) this.status.nfosWritten++;
                }
            } finally {
                this.status.isRunning = false;
                this.status.lastRun = new Date().toISOString();
                this.status.currentTrack = '';
            }
        })();

        return { started: true, total: tracks.length };
    }
}

module.exports = { MetadataService, albumInfo };
