#!/usr/bin/env node

const { execFileSync } = require('child_process');
const path = require('path');

const testSuites = [
    { name: 'Audio Streaming & Range Requests', script: 'tests/streaming_test.js' },
    { name: 'PWA & Direct iOS Downloads', script: 'tests/pwa_download_test.js' },
    { name: 'Profiles & View Duplication', script: 'tests/profiles_test.js' },
    { name: 'Swagger & OpenAPI Documentation', script: 'tests/swagger_docs_test.js' },
    { name: 'Metadata & MusicBrainz Engine', script: 'tests/metadata_test.js' },
    { name: 'FLAC Vorbis Tag Extraction', script: 'tests/flac_tag_test.js' },
    { name: 'MusicBrainz via vault-raggae & Tag Formats', script: 'tests/musicbrainz_raggae_test.js' },
    { name: 'Library, Artists, Albums & Search', script: 'tests/library_search_test.js' },
    { name: 'Lidarr Integration & OVH Media Stack', script: 'tests/lidarr_test.js' },
    { name: 'Apple Music Reconstructor & Jackett Pipeline', script: 'tests/apple_music_reconstructor_test.js' },
    { name: 'Requests, Tailnet Guard & Compression', script: 'tests/requests_compression_test.js' },
    { name: 'Listening History Relay', script: 'tests/history_relay_test.js' },
    { name: 'Remote Library (another tailnet device)', script: 'tests/remote_library_test.js' },
    { name: 'Taste Profile Relay', script: 'tests/taste_relay_test.js' },
    { name: 'Library Delete', script: 'tests/library_delete_test.js' },
    { name: 'Finish: Staging and No Seeding', script: 'tests/finish_staging_test.js' },
    { name: 'Finish: Seed After Import, Sweep Leftovers', script: 'tests/finish_seed_test.js' },
    { name: 'Search Relay', script: 'tests/search_relay_test.js' },
    { name: 'Ask Bar and Radio', script: 'tests/ask_radio_test.js' },
    { name: 'Shared Taste on New Releases', script: 'tests/group_taste_test.js' },
    { name: 'Song Version Fixes', script: 'tests/version_fixes_test.js' },
    { name: 'Manual Reviews', script: 'tests/reviews_test.js' },
    { name: 'Web App Routes', script: 'tests/app_routes_test.js' },
    { name: 'The User\'s Own Songs', script: 'tests/app_library_test.js' },
    { name: 'Installer Versions & Clean-up', script: 'tests/installer_test.js' },
    { name: 'Playlist Covers', script: 'tests/playlist_cover_test.js' },
    { name: 'Shared Settings (desktop)', script: 'tests/shared_settings_test.js' },
    { name: 'Song Info Tag Edits', script: 'tests/tag_editor_test.js' },
    { name: 'Apple Music Plays & Favorites', script: 'tests/apple_musicdb_stats_test.js' },
    { name: 'Tagging Skips Linked Songs', script: 'tests/metadata_linked_test.js' },
    { name: 'Finished Downloads Get MusicBrainz Data', script: 'tests/post_download_nfo_test.js' },
    { name: 'Music Triage (dry run)', script: 'tests/triage_test.js' },
    { name: 'Catalog Matching Jobs', script: 'tests/catalog_jobs_test.js' },
    { name: 'Imports Matched By Themselves', script: 'tests/import_queue_test.js' },
    { name: 'Torrent Clean-up and Requests', script: 'tests/torrent_cleanup_test.js' },
    { name: 'Artist Names As Shown', script: 'tests/artist_names_test.js' },
    { name: 'Artist Page From The Catalog', script: 'tests/artist_catalog_test.js' },
    { name: 'Generated Cover Colours', script: 'tests/cover_colours_test.js' },
    { name: 'Albums Opened Whole', script: 'tests/album_tracks_test.js' },
    { name: 'Album Editions and Copies', script: 'tests/album_editions_test.js' },
    { name: 'Find Duplicates', script: 'tests/duplicates_test.js' },
    { name: 'Lyrics Files', script: 'tests/lyrics_import_test.js' },
    { name: 'Damaged Songs Replaced', script: 'tests/song_replace_test.js' },
    { name: 'Tag Trial', script: 'tests/tag_trial_test.js' },
    { name: 'People and Apple Music Import', script: 'tests/people_test.js' },
    { name: 'Request Origins', script: 'tests/request_origins_test.js' },
    { name: 'Instrumentals', script: 'tests/instrumentals_test.js' },
    { name: 'Names (case-insensitive)', script: 'tests/names_test.js' },
    { name: 'Album artist and torrent queries', script: 'tests/album_artist_search_query_test.js' },
    { name: 'Cut Album Folders', script: 'tests/cut_album_folders_test.js' },
    { name: 'Tag Byte Order', script: 'tests/tag_byte_order_test.js' },
    { name: 'Import Duration Check', script: 'tests/duration_check_test.js' },
    { name: 'Song Credits', script: 'tests/credits_test.js' },
    { name: 'Lyrics Line Ends', script: 'tests/lyrics_line_ends_test.js' },
    { name: 'Follow Renames', script: 'tests/follow_renames_test.js' },
    { name: 'Rescans Without Holding the Server', script: 'tests/rescan_test.js' },
    { name: 'iOS App Texts (English and French)', script: 'tests/ios_strings_test.js' },
    { name: 'Search Query Language', script: 'tests/search_query_test.js' },
    { name: 'Song Versions (live, clean, YouTube, podcasts)', script: 'tests/song_versions_test.js' }
];

console.log('===============================================================');
console.log('       VAULT MUSIC - MASTER TEST RUNNER SUITE                  ');
console.log('===============================================================\n');

const startTime = Date.now();
let passed = 0;

for (let i = 0; i < testSuites.length; i++) {
    const suite = testSuites[i];
    console.log(`[${i + 1}/${testSuites.length}] Running: ${suite.name} (${suite.script})...`);
    try {
        const out = execFileSync('node', [path.resolve(__dirname, '..', suite.script)], {
            cwd: path.resolve(__dirname, '..'),
            encoding: 'utf8',
            timeout: 60000,
            // the suites test the local library unless they ask otherwise (a laptop would pick 'remote')
            env: { ...process.env, MUSIC_LIBRARY: process.env.MUSIC_LIBRARY || 'local' }
        });
        console.log(out.trim());
        console.log(`✓ [PASS] ${suite.name}\n`);
        passed++;
    } catch (err) {
        console.error(`\n❌ [FAIL] ${suite.name}`);
        if (err.stdout) console.error(err.stdout);
        if (err.stderr) console.error(err.stderr);
        process.exit(1);
    }
}

const elapsedSec = ((Date.now() - startTime) / 1000).toFixed(2);
console.log('===============================================================');
console.log(` ALL TEST SUITES PASSED! (${passed}/${testSuites.length} in ${elapsedSec}s)`);
console.log('===============================================================');
