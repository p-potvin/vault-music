const express = require('express');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const config = require('./config');

const { LibraryService } = require('./services/library-service');
const { MetadataService } = require('./services/metadata-service');
const { DownloadService } = require('./services/download-service');
const { ProfileService } = require('./services/profile-service');

const { createLibraryRouter } = require('./routes/library');
const { createStreamRouter } = require('./routes/stream');
const { createMetadataRouter } = require('./routes/metadata');
const { createDownloadsRouter } = require('./routes/downloads');
const { createProfilesRouter } = require('./routes/profiles');
const { setupSwagger } = require('./docs/swagger');

const app = express();
// behind the proxy, `req.ip` is the device's own address: each has its own request limit (express-rate-limit), not one for all
app.set('trust proxy', config.TRUSTED_PROXIES);

// Middleware
app.use(cors({
    origin: '*',
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Range', 'Authorization', 'x-vw-token', 'x-device-id']
}));
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));

const { AppleMusicLocalService } = require('./services/apple-music-local-service');
const { LocalDownloadReconstructor } = require('./services/local-download-reconstructor');
const { PostDownloadProcessor } = require('./services/post-download-processor');
const { QbitClient } = require('./services/qbit-client');
const { CompressionService } = require('./services/compression-service');
const { SongReplacer } = require('./services/song-replace');
const { recycle } = require('./services/triage-actions');
const { FinishService } = require('./services/finish-service');
const { TorrentCleanup } = require('./services/torrent-cleanup');
const { RequestService } = require('./services/request-service');
const { createRequestsRouter } = require('./routes/requests');
const { People } = require('./services/people');
const { TailnetNames } = require('./services/tailnet-names');
const { callerAddress } = require('./middleware/tailnet-only');
const { createAppleImportRouter } = require('./routes/apple-import');
const { createHistoryRouter } = require('./routes/history');
const { createTasteRouter } = require('./routes/taste');
const { createTagsRouter } = require('./routes/tags');
const { CreditsService } = require('./services/credits-service');
const { createSearchRouter } = require('./routes/search');
const { createRadioRouter } = require('./routes/radio');
const { TasteMarks } = require('./services/taste-marks');
const { Reviews } = require('./services/reviews');
const { ReviewDetails } = require('./services/review-details');
const { createTagTrialRouter } = require('./routes/tag-trial');
const { createReviewsRouter } = require('./routes/reviews');
const { GroupTaste } = require('./services/group-taste');
const { Radio } = require('./services/radio');
const { createAppRouter } = require('./routes/app');
const { AppLibrary } = require('./services/app-library');
const { compactJson } = require('./middleware/compact-json');
const { createWebAppRouter } = require('./routes/web-app');
const { createCatalogRouter } = require('./routes/catalog');
const { CatalogJobs } = require('./services/catalog-jobs');
const { AlbumTracks } = require('./services/album-tracks');
const { ArtistCatalog } = require('./services/artist-catalog');
const { createAlbumsRouter } = require('./routes/albums');
const { ArtistNames } = require('./services/artist-names');
const { ImportQueue } = require('./services/import-queue');
const { CoverService } = require('./services/cover-service');
const { TagEditor } = require('./services/tag-editor');

// Services Initialization
const libraryService = new LibraryService(config.MUSIC_DIR, config.MUSIC_DIRS, { probeDurations: require.main === module });
const profileService = new ProfileService();
const metadataService = new MetadataService({
    durationOf: (file) => { const d = libraryService.durations.get(String(file).toLowerCase()); return d ? d.duration : null; },
    raggaeUrl: config.RAGGAE_URL,
    host: config.MUSICBRAINZ_HOST,
    rps: config.MUSICBRAINZ_RPS
});
const downloadService = new DownloadService({
    jackettUrl: config.JACKETT_URL,
    jackettApiKey: config.JACKETT_API_KEY,
    qbittorrentUrl: config.QBITTORRENT_URL,
    qbittorrentUser: config.QBITTORRENT_USER,
    qbittorrentPass: config.QBITTORRENT_PASS,
    downloadsDir: config.DOWNLOADS_DIR
});
const appleMusicLocalService = new AppleMusicLocalService({
    sourceDir: config.APPLE_MUSIC_SOURCE_DIR,
    backupDir: config.APPLE_MUSIC_BACKUP_DIR
});
const localReconstructor = new LocalDownloadReconstructor({
    jackettUrl: config.JACKETT_URL,
    jackettApiKey: config.JACKETT_API_KEY,
    qbitUrl: config.QBITTORRENT_URL,
    qbitUser: config.QBITTORRENT_USER,
    qbitPass: config.QBITTORRENT_PASS,
    maxLibrarySizeGb: config.MAX_LIBRARY_SIZE_GB
});
const postDownloadProcessor = new PostDownloadProcessor({
    downloadsDir: config.DOWNLOADS_DIR,
    libraryService: libraryService,
    metadataService                        // one client, so one request a second to musicbrainz.org in all
});
const qbit = new QbitClient();
const compression = new CompressionService();
const finishService = new FinishService({ qbit, compression, postDownloadProcessor, libraryService, autoCleanup: require.main === module,
    // operator, Wed 09 Dec 2026: albums published whole from a staging folder, torrents removed once imported (live server only)
    stagingRoot: require.main === module ? config.MUSIC_STAGING_DIR : null, removeAfterImport: require.main === module && config.REMOVE_AFTER_IMPORT, songVectors: require.main === module ? globalThis.fetch : null, outcomesPath: require.main === module ? config.FINISH_OUTCOMES_PATH : null });
const requestService = new RequestService({
    reconstructor: localReconstructor,
    qbit,
    localMbDb: postDownloadProcessor.localMbDb,
    onTorrentFinished: (hash) => finishService.finish(hash),
    autoStart: require.main === module,
});
finishService.claim = (torrent) => requestService.claimFinished(torrent);
finishService.select = (torrent, files) => requestService.splitFiles(torrent, files);
finishService.origin = (torrent) => requestService.originFor(torrent);
// damaged songs fetched again (song-replace.js); vault-raggae reads the new files' tags before their lyrics are looked up
finishService.replacer = new SongReplacer({ compression, recycle, afterwards: (paths) => fetch(`${config.RAGGAE_URL}/v1/music/tracks/refresh`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Raggae-Project': 'vault-music' }, body: JSON.stringify({ paths }), signal: AbortSignal.timeout(60000) }) });
finishService.replaceFor = (torrent) => requestService.replaceFor(torrent);
finishService.onReplace = (torrent, result) => requestService.replaced(torrent, result);

// Setup Swagger UI & OpenAPI Specification at /docs & /openapi.json
setupSwagger(app);

// Mount API Routes
const apiRouter = express.Router();
apiRouter.use(compactJson);
// people beside the owner: their import, favourites and listening never mix into the owner's
const tailnetNames = new TailnetNames();
const people = new People({ libraryService, names: tailnetNames });
apiRouter.use((req, res, next) => {        // whose device it is, before any route asks (people.js)
    const address = callerAddress(req);
    if (address === '127.0.0.1' || address === '::1') return next();
    return tailnetNames.know(address).then(() => next(), next);
});
const artistNames = new ArtistNames({ read: metadataService.localDb.read.bind(metadataService.localDb), file: path.join(__dirname, '..', 'data', 'artist-names.json') });
// which songs are the asker's own; the others an answer names come with it, marked as here (app-library.js)
const reviews = new Reviews({ reportDir: path.join(__dirname, '..', 'data', 'triage'), marksPath: config.REVIEWS_PATH,
    details: new ReviewDetails({ read: metadataService.localDb.read.bind(metadataService.localDb) }) });
const appLibrary = new AppLibrary({ libraryService, people, reviews, profileService, appleMusic: appleMusicLocalService, artistNames, settingsPath: config.SHARED_SETTINGS_PATH });
if (require.main === module) libraryService.onScanned(() => { appLibrary.warm(); });
// Tue 08 Dec 2026: the first scan runs without holding the server (rescan), so until it ends the song lists wait for
// it a minute at most, then answer 503: never an empty library a client would keep (the web app keeps its last one).
apiRouter.use(['/tracks', '/app/library', '/library/duplicates', '/album-tracks', '/artist-catalog', '/reviews'], async (req, res, next) => {
    if (libraryService.remote || libraryService.lastScanTime || !libraryService.scanPromise) return next();
    await Promise.race([libraryService.scanPromise.catch(() => {}), new Promise(r => setTimeout(r, 60000))]);
    if (libraryService.lastScanTime) return next();
    res.set('Retry-After', '30').status(503).json({ error: 'indexing the music library, try again shortly', indexing: true });
});
apiRouter.use(['/taste/pages', '/search/songs', '/search/lyrics', '/search/similar', '/search/goes', '/radio', '/album-tracks', '/artist-catalog', '/library/duplicates', '/reviews', '/tag-trial'], appLibrary.middleware());
apiRouter.use('/search/catalog', appLibrary.middleware({ releases: true }));
// Clean up torrents (docs/PLAN-20261205-CATALOG-MATCHING.md, phase 2): the Downloads tab's button
const torrentCleanup = new TorrentCleanup({ qbit, finishService, requestService, compression, downloadsDir: config.DOWNLOADS_DIR, stagingDir: config.MUSIC_STAGING_DIR });
apiRouter.use('/', createRequestsRouter({ requestService, finishService, compression, cleanup: torrentCleanup, libraryService, qbit, people }));
// Catalog Matching (docs/PLAN-20261205-CATALOG-MATCHING.md): the desktop app's matching and file-processing buttons
const catalogJobs = new CatalogJobs({ libraryService, metadataService, compression, covers: new CoverService() });
// songs of finished imports, matched and embedded by themselves (the live server only)
let importQueue = null;
if (require.main === module && config.LIBRARY_MODE !== 'remote') {
    importQueue = new ImportQueue({ worker: new CatalogJobs({ libraryService, metadataService, compression, covers: new CoverService() }),
        busy: () => catalogJobs.running || !libraryService.lastScanTime, libraryService, file: config.IMPORT_QUEUE_PATH,
        gpuBusy: () => { try { return Date.now() - fs.statSync(config.GPU_LOCK_DIR).mtimeMs < 24 * 3600 * 1000; } catch (_) { return false; } } });
    finishService.onImported = (files, how) => importQueue.add(files, how);
    setTimeout(() => importQueue.kick(), 60 * 1000).unref();          // what a restart left
}
apiRouter.use('/', createCatalogRouter(catalogJobs, { imports: importQueue }));
// what was turned down (Not for me, skips in generated content), read from vault-raggae's history: radio leaves it out
if (require.main === module) { setTimeout(() => people.sync(), 2 * 60 * 1000).unref(); setInterval(() => people.sync(), 6 * 3600 * 1000).unref(); }
const tasteMarks = new TasteMarks({ raggaeUrl: config.RAGGAE_URL, remote: config.LIBRARY_MODE === 'remote' });
if (require.main === module) tasteMarks.get().catch(() => {});       // ready before the first page asks
apiRouter.use('/', createHistoryRouter({ marks: tasteMarks, people }));
apiRouter.use('/', createAppleImportRouter({ people }));
apiRouter.use('/', createTasteRouter({ people, marks: tasteMarks, groupTaste: new GroupTaste({ raggaeUrl: config.RAGGAE_URL }) }));
apiRouter.use('/', createReviewsRouter({ appLibrary, reviews }));
apiRouter.use('/', createTagTrialRouter());
apiRouter.use('/', createSearchRouter());
apiRouter.use('/', createRadioRouter({ radio: new Radio({ raggaeUrl: config.RAGGAE_URL, marks: tasteMarks, libraryService, remote: config.LIBRARY_MODE === 'remote' }) }));
// the web app's stand-in for the desktop's main process (docs/PLAN-20261206-WEB-REDESIGN.md)
apiRouter.use('/', createAppRouter({ libraryService, people, artistNames, appLibrary }));
const tagEditor = new TagEditor();
const credits = new CreditsService({ client: metadataService.client, localDb: metadataService.localDb, tagEditor, cachePath: config.CREDITS_CACHE_PATH });
apiRouter.use('/', createTagsRouter({ libraryService, tagEditor, credits }));
apiRouter.use('/', createAlbumsRouter({ albumTracks: new AlbumTracks({ read: metadataService.localDb.read.bind(metadataService.localDb), client: metadataService.client,
    library: libraryService, file: path.join(__dirname, '..', 'data', 'album-tracks.json') }),
    artistCatalog: new ArtistCatalog({ read: metadataService.localDb.read.bind(metadataService.localDb), library: libraryService }) }));
apiRouter.use('/', createLibraryRouter(libraryService, { profileService }));
apiRouter.use('/', createStreamRouter(libraryService));
apiRouter.use('/profiles', createProfilesRouter(profileService, libraryService, { people }));
apiRouter.use('/metadata', createMetadataRouter(metadataService, libraryService));
apiRouter.use('/downloads', createDownloadsRouter(downloadService, {
    appleMusicLocalService,
    localReconstructor,
    postDownloadProcessor,
    libraryService
}));

app.use('/api/v1', apiRouter);

// Health Check
app.get('/health', (req, res) => {
    res.json({
        status: 'healthy',
        service: 'vault-music',
        uptime: process.uptime(),
        timestamp: new Date().toISOString(),
        library: {
            tracks: libraryService.tracks.length,
            albums: libraryService.albums.size,
            artists: libraryService.artists.size,
            lastScan: libraryService.lastScanTime,
            mode: config.LIBRARY_MODE,
            remoteError: libraryService.remoteError
        },
        metadata: {
            localDbAvailable: metadataService.localDb.isAvailable,
            localDbPath: metadataService.localDb.dbPath,
            remoteHost: metadataService.client.host
        }
    });
});

// The new web app: the desktop renderer at /app (docs/PLAN-20261206-WEB-REDESIGN.md, step 2)
app.use(createWebAppRouter());

// the home-screen icons and favicons the web app's manifest and pages point at (the old web UI is gone: step 5)
app.use(express.static(path.join(__dirname, 'public')));

// any other page (the old web UI's links, bookmarks): the web app
app.get('/{*splat}', (req, res, next) => {   // Express 5 wildcard syntax
    if (req.path.startsWith('/api') || req.path.startsWith('/docs') || req.path.startsWith('/openapi.json')) {
        return next();
    }
    res.redirect(302, '/app/');
});

// Start Server
if (require.main === module) {
    const server = app.listen(config.PORT, config.HOST, () => {
        console.log('======================================================================');
        console.log(` 🎵 VAULT MUSIC SERVER STARTED                                         `);
        console.log('======================================================================');
        console.log(` Port / Host      : http://${config.HOST}:${config.PORT}`);
        console.log(` Tailnet Gateway  : https://music.vaultwares.ca`);
        console.log(` OpenAPI / Docs   : http://${config.HOST}:${config.PORT}/docs`);
        console.log(` Music Library    : ${config.LIBRARY_MODE === 'remote' ? `remote (${config.RAGGAE_URL})` : config.MUSIC_DIR}`);
        console.log(` Local MB DB      : ${metadataService.localDb.isAvailable ? '✓ Available' : '✗ Offline'} (vault-raggae ${config.RAGGAE_URL})`);
        console.log('======================================================================\n');

        // Initial scan in background
        if (libraryService.remote) {
            console.log(`Remote library: Clopeux-Desktop's songs through vault-raggae (${config.RAGGAE_URL}); playlists, history and taste stay on this device.`);
            libraryService.scanRemote().then(r => console.log(r.error
                ? `✗ Remote library unavailable: ${r.error}\n`
                : `✓ ${libraryService.tracks.length} track(s) across ${libraryService.albums.size} album(s) from Clopeux-Desktop.\n`));
        } else {
            console.log('Indexing music library in background...');
            libraryService.rescan().then(() => console.log(`✓ Indexed ${libraryService.tracks.length} track(s) across ${libraryService.albums.size} album(s).\n`))
                .catch(err => console.error(`✗ Indexing failed: ${err.message}`));
        }
    });

    process.on('SIGINT', () => {
        server.close(() => {
            console.log('Vault Music server shut down.');
            process.exit(0);
        });
    });
}

module.exports = { app, libraryService, metadataService, downloadService, profileService };
