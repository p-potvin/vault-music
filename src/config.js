const path = require('path');
require('dotenv').config();

const primaryMusicDir = process.env.MUSIC_DIR || 'G:\\Music';
const secondaryMusicDir = process.env.SECONDARY_MUSIC_DIR || 'I:\\Music';

module.exports = {
    PORT: parseInt(process.env.PORT, 10) || 8733,
    HOST: process.env.HOST || '0.0.0.0',
    MUSIC_DIR: primaryMusicDir,
    MUSIC_DIRS: [primaryMusicDir, secondaryMusicDir].filter(Boolean),
    // qBittorrent's save folder: a dot folder, so the library scan leaves it out (finished torrents seed from it)
    DOWNLOADS_DIR: process.env.DOWNLOADS_DIR || path.join(primaryMusicDir, '.downloads'),
    APPLE_MUSIC_SOURCE_DIR: process.env.APPLE_MUSIC_SOURCE_DIR || path.join(process.env.USERPROFILE || 'C:\\Users\\Administrator', 'Music', 'Apple Music'),
    APPLE_MUSIC_BACKUP_DIR: process.env.APPLE_MUSIC_BACKUP_DIR || path.join(primaryMusicDir, 'AppleMusic_Backup'),
    MAX_LIBRARY_SIZE_GB: parseFloat(process.env.MAX_LIBRARY_SIZE_GB) || 35.0,

    // vault-raggae's gateway: the MusicBrainz dump and the music catalog (src/musicbrainz/local-db.js).
    RAGGAE_URL: process.env.RAGGAE_URL || 'http://127.0.0.1:8750',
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
    FFMPEG_PATH: process.env.FFMPEG_PATH || 'ffmpeg',
    FFPROBE_PATH: process.env.FFPROBE_PATH || 'ffprobe',

    // Download requests from other apps (POST /api/v1/requests); loopback and tailnet callers only.
    DURATIONS_PATH: process.env.DURATIONS_PATH || path.join(__dirname, '..', 'data', 'durations.json'),
    REQUESTS_PATH: process.env.REQUESTS_PATH || path.join(__dirname, '..', 'data', 'requests.json'),
    REQUESTS_MAX_ARTIST_ALBUMS: parseInt(process.env.REQUESTS_MAX_ARTIST_ALBUMS, 10) || 15,

    SUPPORTED_AUDIO_EXT: new Set(['.mp3', '.flac', '.m4a', '.wav', '.ogg', '.aac', '.opus', '.wma', '.aiff'])
};
