const assert = require('assert').strict;
const http = require('http');
const path = require('path');
const fs = require('fs');
// local mode with an empty library: this test indexes its own folder
const fixture = require('./helpers/fixture-library')();
const { app, libraryService } = require('../src/server');

console.log('======================================================================');
console.log(' VAULT MUSIC: PWA & DIRECT DOWNLOAD TEST SUITE                        ');
console.log('======================================================================\n');

async function testPwaAndDownload() {
    const server = http.createServer(app);
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    const port = server.address().port;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
        // 1. The web app's manifest (step 4 of docs/PLAN-20261206-WEB-REDESIGN.md) and the icons it points at
        console.log('[Test 1] Testing the web app manifest...');
        const manifestRes = await new Promise((resolve) => {
            http.get(`${baseUrl}/app/manifest.webmanifest`, (res) => {
                let data = '';
                res.on('data', c => data += c);
                res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, data }));
            });
        });
        assert.equal(manifestRes.status, 200);
        const manifest = JSON.parse(manifestRes.data);
        assert.equal(manifest.display, 'standalone');
        assert.equal(manifest.start_url, '/app/');
        for (const icon of [...manifest.icons.map(i => i.src), '/apple-touch-icon.png', '/favicon.png']) {
            assert.equal((await new Promise((resolve) => {
            http.get(`${baseUrl}${icon}`, (res) => {
                let data = '';
                res.on('data', c => data += c);
                res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, data }));
            });
        })).status, 200, icon);
        }
        console.log('✓ [PASS] PWA manifest and icons validated.\n');

        // 2. Step 5: / and the old web UI's pages go to /app/; /sw.js retires the old service worker
        console.log('[Test 2] Testing / and the retired /sw.js...');
        for (const u of ['/', '/index.html', '/albums']) {
            const r = await new Promise((resolve) => http.get(`${baseUrl}${u}`, (res) => { res.resume(); resolve(res); }));
            assert.equal(r.statusCode, 302, u);
            assert.equal(r.headers.location, '/app/', u);
        }
        const swRes = await new Promise((resolve) => {
            http.get(`${baseUrl}/sw.js`, (res) => {
                let data = '';
                res.on('data', c => data += c);
                res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, data }));
            });
        });
        assert.equal(swRes.status, 200);
        assert.ok(swRes.data.includes('unregister()'), 'the old service worker removes itself');
        const appSw = await new Promise((resolve) => {
            http.get(`${baseUrl}/app/sw.js`, (res) => {
                let data = '';
                res.on('data', c => data += c);
                res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, data }));
            });
        });
        assert.equal(appSw.status, 200);
        assert.equal((await new Promise((resolve) => {
            http.get(`${baseUrl}/health`, (res) => {
                let data = '';
                res.on('data', c => data += c);
                res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, data }));
            });
        })).status, 200, 'the health check is not redirected');
        console.log('✓ [PASS] Old web UI retired.\n');

        // 3. Test Direct Download Endpoint (/api/v1/download/:trackId)
        console.log('[Test 3] Testing direct iOS file download endpoint...');
        // Create mock file
        const testDir = path.join(__dirname, 'temp_pwa_music', 'ArtistZ', 'AlbumZ');
        fs.mkdirSync(testDir, { recursive: true });
        const mockAudioPath = path.join(testDir, '01 - TestTrack.mp3');
        fs.writeFileSync(mockAudioPath, Buffer.alloc(5000, 0xBB));

        libraryService.musicDir = path.join(__dirname, 'temp_pwa_music');
        libraryService.musicDirs = [path.join(__dirname, 'temp_pwa_music')];
        libraryService.scanLibrary();
        const tracks = libraryService.listTracks().tracks;
        assert.ok(tracks.length > 0);
        const testTrack = tracks[0];

        const dlRes = await new Promise((resolve) => {
            http.get(`${baseUrl}/api/v1/download/${testTrack.id}`, (res) => {
                let chunks = [];
                res.on('data', c => chunks.push(c));
                res.on('end', () => resolve({
                    status: res.statusCode,
                    headers: res.headers,
                    size: Buffer.concat(chunks).length
                }));
            });
        });

        console.log('Download result:', dlRes.status, dlRes.headers['content-disposition'], `${dlRes.size} bytes`);
        assert.equal(dlRes.status, 200);
        assert.ok(dlRes.headers['content-disposition'].includes('attachment; filename="'), 'Must have attachment header for iOS Files');
        assert.equal(dlRes.size, 5000);
        console.log('✓ [PASS] Direct download endpoint for iOS Files verified.\n');

        // Clean up
        try { fs.rmSync(path.join(__dirname, 'temp_pwa_music'), { recursive: true, force: true }); } catch (_) {}
        fixture.cleanup();

        console.log('======================================================================');
        console.log(' ALL PWA & DOWNLOAD TESTS PASSED!                                     ');
        console.log('======================================================================');
    } finally {
        server.close();
    }
}

testPwaAndDownload().catch(err => {
    console.error('PWA test failed:', err);
    process.exit(1);
});
