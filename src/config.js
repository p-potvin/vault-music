const fs = require('fs');
const path = require('path');
require('dotenv').config();

const primaryMusicDir = process.env.MUSIC_DIR || 'G:\\Music';
const secondaryMusicDir = process.env.SECONDARY_MUSIC_DIR || 'I:\\Music';
const raggaeUrl = process.env.RAGGAE_URL || 'http://127.0.0.1:8750';

/**
 * Where the songs come from. 'local': the music folders on this machine (Clopeux-Desktop). 'remote': another tailnet
 * device (the laptop) plays Clopeux-Desktop's library through vault-raggae (/v1/music/tracks, /v1/music/stream) and
 * keeps its own playlists, history and taste: nothing it does is written to the PC's profile. MUSIC_LIBRARY=local|remote
 * overrides; otherwise remote when none of the music folders exist here and vault-raggae is on another machine.
 */
function libraryMode(dirs, url) {
    const forced = (process.env.MUSIC_LIBRARY || '').toLowerCase();
    if (forced === 'local' || forced === 'remote') return forced;
    let host = '';
    try { host = new URL(url).hostname; } catch (_) { }
    const loopback = ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(host);
    return !loopback && !dirs.some(d => hasSong(d)) ? 'remote' : 'local';
}

/** Whether a folder holds a song (stops at the first one): an empty C:\Music (AppleMusic_Backup only) is no library. */
function hasSong(dir, depth = 4) {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return false; }
    if (entries.some(e => e.isFile() && /\.(mp3|flac|m4a|aac|ogg|opus|wav|wma|alac|aiff?)$/i.test(e.name))) return true;
    return depth > 0 && entries.some(e => e.isDirectory() && !e.name.startsWith('.') && hasSong(path.join(dir, e.name), depth - 1));
}

module.exports = {
    PORT: parseInt(process.env.PORT, 10) || 8733,
    HOST: process.env.HOST || '0.0.0.0',
    MUSIC_DIR: primaryMusicDir,
    MUSIC_DIRS: [primaryMusicDir, secondaryMusicDir].filter(Boolean),
    // qBittorrent's save folder: a dot folder, so the library scan leaves it out (finished torrents seed from it)
    DOWNLOADS_DIR: process.env.DOWNLOADS_DIR || path.join(primaryMusicDir, '.downloads'),
    APPLE_MUSIC_SOURCE_DIR: process.env.APPLE_MUSIC_SOURCE_DIR || path.join(process.env.USERPROFILE || 'C:\\Users\\Administrator', 'Music', 'Apple Music'),
    APPLE_MUSIC_BACKUP_DIR: process.env.APPLE_MUSIC_BACKUP_DIR || path.join(primaryMusicDir, 'AppleMusic_Backup'),
    // artists whose songs are podcasts (song-kind.js; docs/PLAN-20261206-SONG-VERSIONS.md): never matched against
    // MusicBrainz, no lyrics, no Cover Art Archive covers, left out of the triage's Part 6. Comma separated.
    PODCAST_ARTISTS: (process.env.PODCAST_ARTISTS || 'Alan Watts').split(',').map(s => s.trim()).filter(Boolean),
    MAX_LIBRARY_SIZE_GB: parseFloat(process.env.MAX_LIBRARY_SIZE_GB) || 35.0,

    // vault-raggae's gateway: the MusicBrainz dump and the music catalog (src/musicbrainz/local-db.js).
    RAGGAE_URL: raggaeUrl,
    LIBRARY_MODE: libraryMode([primaryMusicDir, secondaryMusicDir].filter(Boolean), raggaeUrl),
    // remote library: this device's own listening history (one JSON event a line), never sent to the PC
    LOCAL_HISTORY_PATH: process.env.LOCAL_HISTORY_PATH || path.join(__dirname, '..', 'data', 'history-local.jsonl'),
    MUSICBRAINZ_HOST: process.env.MUSICBRAINZ_HOST || 'musicbrainz.org',
    MUSICBRAINZ_RPS: parseFloat(process.env.MUSICBRAINZ_RPS) || 1,

    // Lidarr Music Manager Integration (vps-ovhcloud / media stack)
    LIDARR_URL: process.env.LIDARR_URL || 'http://100.67.25.118:8686',
    LIDARR_API_KEY: process.env.LIDARR_API_KEY || '',

    // Local PC Services Integration (100.71.101.21 / localhost)
    JACKETT_URL: process.env.JACKETT_URL || 'http://127.0.0.1:9117',
    JACKETT_API_KEY: process.env.JACKETT_API_KEY || '',
    QBITTORRENT_URL: process.env.QBITTORRENT_URL || 'http://127.0.0.1:8082',
    QBITTORRENT_USER: process.env.QBITTORRENT_USER || 'vault-music',
    QBITTORRENT_PASS: process.env.QBITTORRENT_PASS || '',

    // AAC compression of finished downloads (compression-service.js). With it on, the release picker ranks by
    // seeders under a generous size ceiling instead of preferring small releases, and lossless is grabbed freely.
    COMPRESS_ENABLED: (process.env.COMPRESS_ENABLED || 'true').toLowerCase() !== 'false',
    COMPRESS_BITRATE_KBPS: parseInt(process.env.COMPRESS_BITRATE_KBPS, 10) || 128,
    COMPRESS_SKIP_KBPS: parseInt(process.env.COMPRESS_SKIP_KBPS, 10) || 170,
    // A finished music torrent keeps seeding; its compressed copy goes to the library. Once it reaches its share
    // limits it is deleted with its files (finish-service.js cleanup).
    DELETE_AFTER_SEEDING: (process.env.DELETE_AFTER_SEEDING || 'true').toLowerCase() !== 'false',
    // Operator, Wed 09 Dec 2026: no seeding. Once a torrent's songs are in the library it is removed with its files at
    // once (a seeding torrent holds its files open); cleanup() then takes any imported torrent, limits or not.
    REMOVE_AFTER_IMPORT: (process.env.REMOVE_AFTER_IMPORT || 'false').toLowerCase() === 'true',   // operator, Wed 16 Dec 2026: off, imported torrents keep seeding
    // a torrent's songs are processed here (a dot folder: not the library), then its album folders move into the
    // library together once every song is done (same drive: renames)
    MUSIC_STAGING_DIR: process.env.MUSIC_STAGING_DIR || path.join(primaryMusicDir, '.staging'),
    FFMPEG_PATH: process.env.FFMPEG_PATH || 'ffmpeg',
    FFPROBE_PATH: process.env.FFPROBE_PATH || 'ffprobe',

    // Download requests from other apps (POST /api/v1/requests); loopback and tailnet callers only.
    DURATIONS_PATH: process.env.DURATIONS_PATH || path.join(__dirname, '..', 'data', 'durations.json'),
    // one JSON line per finished import (finish-service.js), poll and hook alike; read by scripts/triage.js
    CREDITS_CACHE_PATH: process.env.CREDITS_CACHE_PATH || path.join(__dirname, '..', 'data', 'credits-cache.json'),
    // held by a batch job that has the GPU to itself: songs wait with their CLaMP 3 vectors meanwhile
    GPU_LOCK_DIR: process.env.GPU_LOCK_DIR || 'F:\\VaultWares\\rush-locks\\gpu',
    // the proxies whose X-Forwarded-For is believed when requests are counted: this PC, and greencloud's nginx (music.vaultwares.ca)
    TRUSTED_PROXIES: (process.env.TRUSTED_PROXIES || 'loopback,100.73.93.84').split(','),
    // people beside the owner: their imports, settings and listening (services/people.js)
    // the owner's devices by their tailnet name; any other device is someone else's
    OWNER_DEVICES: process.env.OWNER_DEVICES || '^clopeux-',
    TAILSCALE_PATH: process.env.TAILSCALE_PATH || (process.platform === 'win32' ? 'C:\\Program Files\\Tailscale\\tailscale.exe' : 'tailscale'),
    PEOPLE_DIR: process.env.PEOPLE_DIR || path.join(__dirname, '..', 'data', 'people'),
    IMPORT_QUEUE_PATH: process.env.IMPORT_QUEUE_PATH || path.join(__dirname, '..', 'data', 'import-queue.json'),
    FINISH_OUTCOMES_PATH: process.env.FINISH_OUTCOMES_PATH || path.join(__dirname, '..', 'data', 'finish-outcomes.jsonl'),
    // the settings every device shares (favorites, playlist covers, search macros): src/routes/app.js
    SHARED_SETTINGS_PATH: process.env.SHARED_SETTINGS_PATH || path.join(__dirname, '..', 'data', 'shared-settings.json'),
    REVIEWS_PATH: process.env.REVIEWS_PATH || path.join(__dirname, '..', 'data', 'reviews.json'),   // Manual Reviews' answers
    REQUESTS_PATH: process.env.REQUESTS_PATH || path.join(__dirname, '..', 'data', 'requests.json'),
    REQUESTS_MAX_ARTIST_ALBUMS: parseInt(process.env.REQUESTS_MAX_ARTIST_ALBUMS, 10) || 15,

    SUPPORTED_AUDIO_EXT: new Set(['.mp3', '.flac', '.m4a', '.wav', '.ogg', '.aac', '.opus', '.wma', '.aiff'])
};
