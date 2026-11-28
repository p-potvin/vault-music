#!/usr/bin/env node
/**
 * Compress the library to AAC 128k (src/services/compression-service.js). Dry run unless --apply.
 *
 *   node scripts/compress-library.js                      # what would change under MUSIC_DIR
 *   node scripts/compress-library.js --apply              # replace the files
 *   node scripts/compress-library.js --apply "G:\Music\Some Artist"
 *
 * AppleMusic_Backup is never touched. Run it while nothing is downloading into the folders it covers.
 */
const config = require('../src/config');
const { CompressionService } = require('../src/services/compression-service');

const args = process.argv.slice(2);
const apply = args.includes('--apply');
const roots = args.filter(a => !a.startsWith('--'));
const paths = roots.length ? roots : [config.MUSIC_DIR];

const gb = (n) => (n / 1024 ** 3).toFixed(2);
const service = new CompressionService();
const started = Date.now();
service.compressPaths(paths, {
    dryRun: !apply,
    exclude: [config.APPLE_MUSIC_BACKUP_DIR],
    onResult: (r, done, total) => {
        if (r.action === 'error') console.log(`  ! ${r.file}: ${r.reason}`);
        if (done % 50 === 0 || done === total) process.stdout.write(`  ${done}/${total}\r`);
    },
}).then((s) => {
    console.log('');
    console.log(`${apply ? 'Compressed' : 'Would compress'}: ${apply ? s.compressed : s.planned} of ${s.scanned} file(s); skipped ${s.skipped}; errors ${s.errors.length}`);
    console.log(`Size of those files: ${gb(s.bytesBefore)} GB -> ${gb(s.bytesAfter)} GB (${apply ? '' : 'about '}${gb(s.bytesSaved)} GB saved)`);
    const reasons = {};
    for (const r of s.results.filter(x => x.action === 'skipped')) reasons[r.reason.replace(/\d+ kbps/, 'N kbps')] = (reasons[r.reason.replace(/\d+ kbps/, 'N kbps')] || 0) + 1;
    for (const [k, v] of Object.entries(reasons)) console.log(`  skipped: ${k} x${v}`);
    console.log(`Took ${((Date.now() - started) / 1000).toFixed(0)} s${apply ? '' : ' (dry run: add --apply to replace the files)'}`);
});
