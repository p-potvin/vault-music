#!/usr/bin/env node
/**
 * The right version of each song (docs/PLAN-20261206-SONG-VERSIONS.md): live and clean releases kept out of new
 * requests and explicit first (step 1), YouTube titles (step 5, any separator, looser duration), the song's kind
 * (podcast left out of matching and Part 6), and the artist check that accepts a composer's performer or the matched
 * album's artist (to-do 3). No network; ffmpeg makes the one real file.
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const { unwantedVersion, isExplicit, preferWantedFiles } = require('../src/services/versions');
const { LocalDownloadReconstructor } = require('../src/services/local-download-reconstructor');
const { RequestService } = require('../src/services/request-service');
const { cleanVideoTitle, isVideoDownload, youtubeSlack } = require('../src/services/youtube-title');
const { kindOf, isPodcastArtist } = require('../src/services/song-kind');
const { TagCheckService, compareTrack } = require('../src/services/tag-check-service');
const { TriageActions } = require('../src/services/triage-actions');
const { CatalogJobs } = require('../src/services/catalog-jobs');
const { MetadataService } = require('../src/services/metadata-service');
const record = require('../src/services/pipeline-record');

const release = (title, seeders = 10, extra = {}) => ({ title, seeders, size: 50 * 1024 * 1024, score: 100, magnetUrl: `magnet:?${title}`, ...extra });

async function main() {
    // ── step 1: release names ──
    assert.strictEqual(unwantedVersion('Adele - 25 (Live at the Royal Albert Hall) [2016]', 'Adele Hello'), 'live');
    assert.strictEqual(unwantedVersion('Nirvana - MTV Unplugged in New York', 'Nirvana About a Girl'), 'live');
    assert.strictEqual(unwantedVersion('Artist - Album (Clean Version) [320]', 'Artist Album'), 'clean');
    assert.strictEqual(unwantedVersion('Artist - Song (Radio Edit)', 'Artist Song'), 'clean');
    assert.strictEqual(unwantedVersion('Billie Eilish - Happier Than Ever (Explicit)', 'Billie Eilish Happier Than Ever'), null);
    assert.strictEqual(unwantedVersion('t.A.T.u - All the Things She Said (Uncensored)', 'tATu All the Things She Said'), null, 'uncensored is not censored');
    assert.strictEqual(unwantedVersion('Alice in Chains - Dirt (Alive)', 'Alice in Chains Dirt'), null, 'Alive is not live');
    assert.strictEqual(unwantedVersion('Clean Bandit - Rather Be', 'Clean Bandit Rather Be'), null, 'the artist says it');
    assert.strictEqual(unwantedVersion('Oasis - Live Forever (Remastered)', 'Oasis Live Forever'), null, 'the title says it');
    assert.strictEqual(unwantedVersion('Counting Crows - Live at Town Hall', 'Counting Crows Live at Town Hall'), null, 'a live album asked by name');
    assert.strictEqual(unwantedVersion('Mozart - Piano Concerto No 21', 'Mozart Piano Concerto No 21'), null, 'concerto is not concert');
    assert.strictEqual(isExplicit('The Weeknd - After Hours (Explicit) [FLAC]'), true);
    assert.strictEqual(isExplicit('Artist - Song (Dirty Version)'), true);
    assert.strictEqual(isExplicit('Dirty South Anthems'), false, 'dirty alone names too much');
    assert.deepStrictEqual(preferWantedFiles(['Song (Clean).mp3', 'Song (Explicit).mp3'], 'Artist Song'), ['Song (Explicit).mp3']);
    assert.deepStrictEqual(preferWantedFiles(['Song (Live).mp3'], 'Artist Song'), ['Song (Live).mp3'], 'the only file is kept');
    console.log('✓ versions: live and clean names, unless the request says it; explicit; whole words only');

    // ── step 1: selection ──
    const recon = new LocalDownloadReconstructor({});
    for (const seedersFirst of [false, true]) {
        const pick = recon._selectBestRelease([
            release('Adele - 25 (Live at the Royal Albert Hall)', 900),
            release('Adele - 25 (Clean)', 500),
            release('Adele - 25 [2015] [320]', 12),
        ], { artist: 'Adele', targetTitle: '25', trackCount: 11, seedersFirst });
        assert.strictEqual(pick.bestRelease.title, 'Adele - 25 [2015] [320]', `the studio release, however seeded (seedersFirst ${seedersFirst})`);
        assert.ok(pick.candidates.every(c => !/live|clean/i.test(c.title)), 'no live or clean spare to race');
        const tie = recon._selectBestRelease([
            release('Billie Eilish - Happier Than Ever [320]', 40),
            release('Billie Eilish - Happier Than Ever (Explicit) [320]', 40),
        ], { artist: 'Billie Eilish', targetTitle: 'Happier Than Ever', trackCount: 16, seedersFirst });
        assert.strictEqual(tie.bestRelease.title, 'Billie Eilish - Happier Than Ever (Explicit) [320]', 'explicit first when otherwise equal');
    }
    const live = recon._selectBestRelease([release('Counting Crows - Live at Town Hall [FLAC]', 5)],
        { artist: 'Counting Crows', targetTitle: 'Live at Town Hall', trackCount: 10 });
    assert.ok(live.bestRelease, 'a live album asked by name is found');
    console.log('✓ selection: a request never takes a live or clean release; explicit breaks a tie');

    // ── step 1: a track request's files ──
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vm-versions-'));
    const svc = new RequestService({ qbit: {}, reconstructor: recon, storePath: path.join(root, 'requests.json'), autoStart: false });
    const req = svc.add({ kind: 'track', artist: 'Olivia Rodrigo', title: 'drivers license' }).request;
    const D = path.join(root, 'SOUR');
    const files = ['01 brutal (Explicit).m4a', '03 drivers license (Clean).m4a', '03 drivers license (Explicit).m4a'].map(n => path.join(D, n));
    const t = { hash: 'e'.repeat(40), tags: `vault-music, vmreq-${req.id}`, content_path: D };
    assert.deepStrictEqual(svc.splitFiles(t, files), { keep: [files[2]], extras: [files[0], files[1]] }, 'the clean track is an extra');
    let priorities = null;
    svc.qbit = { setFilePriority: async (_h, idx, p) => { priorities = { idx, p }; } };
    const kept = await svc._keepOnly('e'.repeat(40), 'drivers license', files.map((f, index) => ({ name: path.basename(f), index })), 'Olivia Rodrigo drivers license');
    assert.strictEqual(kept, '1 of 3 file(s) kept');
    assert.deepStrictEqual(priorities, { idx: [0, 1], p: 0 }, 'the clean file is never downloaded');
    console.log('✓ files: a "(Clean)" track is not kept beside the explicit one');

    // ── step 5: YouTube titles ──
    const yt = (title, artists) => cleanVideoTitle(title, artists).title;
    assert.strictEqual(yt('Daft Punk - One More Time (Official Video)', ['Daft Punk']), 'One More Time');
    assert.strictEqual(yt('Angèle - Balance ton quoi [version officielle]', ['Angele']), 'Balance ton quoi');
    assert.strictEqual(yt('Stromae | Papaoutai (Clip Officiel) [HD]', ['Stromae']), 'Papaoutai');
    assert.strictEqual(yt('Lil_Wayne_A_Milli', ['Lil Wayne']), 'A Milli', 'underscores stood for spaces');
    assert.strictEqual(yt('Disturbed _ The Vengeful One [OUT NOW] (1)', ['Disturbed']), 'The Vengeful One');
    assert.strictEqual(yt('JAY-Z - Empire State Of Mind ft. Alicia Keys (Official Video)', ['JAY-Z feat. Alicia Keys']), 'Empire State Of Mind ft. Alicia Keys');
    assert.strictEqual(yt('Cool (Jayda G Remix) [Official Video]', ['Dua Lipa']), 'Cool (Jayda G Remix)', 'a remix group stays');
    assert.strictEqual(yt('Song [Remastered 2011] (Official Audio)', ['X']), 'Song [Remastered 2011]', 'a remaster group stays');
    assert.strictEqual(yt('Song (Official Remix Video)', ['X']), 'Song (Official Remix Video)', 'a group that also says remix stays whole');
    assert.strictEqual(yt('Other Band - Song', ['Artist']), 'Other Band - Song', 'another name is part of the title');
    assert.strictEqual(cleanVideoTitle('Teardrop', ['Massive Attack']).changed, false);
    assert.strictEqual(isVideoDownload({ title: 'Song', file: 'Song [dQw4w9WgXcQ].m4a' }), true, 'a video id in the file name');
    assert.strictEqual(youtubeSlack(180), 20);
    assert.strictEqual(youtubeSlack(400), 40);
    const rec = { name: 'One More Time', length: 320000, artist: 'Daft Punk' };
    assert.deepStrictEqual(compareTrack({ title: 'Daft Punk - One More Time (Official Video)', artist: 'Daft Punk', duration: 335 }, rec), [],
        'the video name and its 15 s intro are no mismatch');
    assert.deepStrictEqual(compareTrack({ title: 'One More Time', artist: 'Daft Punk', duration: 335 }, rec), ['duration 5:35 vs 5:20'],
        'a song that is not a YouTube download keeps the 5 s check');
    assert.deepStrictEqual(compareTrack({ title: 'Daft Punk - One More Time (Official Video)', artist: 'Daft Punk', duration: 380 }, rec), ['duration 6:20 vs 5:20']);
    console.log('✓ YouTube titles: any separator, video words out, versions kept; looser duration for downloads');

    // ── to-do 3: the artist check ──
    const piece = { name: 'Written on the Sky', length: 100000, artist: 'Jeroen van Veen' };
    const richter = { title: 'Written on the Sky', artist: 'Max Richter', duration: 101 };
    assert.deepStrictEqual(compareTrack(richter, piece), ['artist "Max Richter" vs "Jeroen van Veen"'], 'without the composers');
    assert.deepStrictEqual(compareTrack(richter, { ...piece, composers: ['Max Richter'] }), [], "the composer's performer");
    assert.deepStrictEqual(compareTrack({ ...richter, artist: 'Someone', albumArtist: 'Max Richter' }, { ...piece, composers: ['Max Richter'] }), [], 'or the album artist');
    const grass = { name: 'touch grass', length: 150000, artist: 'BABY GRAVY' };
    assert.deepStrictEqual(compareTrack({ title: 'touch grass', artist: 'bbno$', duration: 150 }, { ...grass, albumArtists: ['bbno$'] }), [], "the matched album's artist");
    assert.deepStrictEqual(compareTrack({ title: 'touch grass', artist: 'bbno$', duration: 150 }, { ...grass, albumArtists: ['Yung Gravy'] }).length, 1);
    console.log('✓ artist check: composer of the work, or the artist of the album the recording is on');

    // ── kind ──
    assert.strictEqual(kindOf({ artist: 'Alan Watts' }), 'podcast');
    assert.strictEqual(kindOf({ artist: 'ALAN WATTS feat. Someone' }), 'podcast', 'case and featured credits aside');
    assert.strictEqual(kindOf({ artist: 'Someone', albumArtist: 'Alan Watts' }), 'podcast');
    assert.strictEqual(kindOf({ artist: 'Alan Watts', kind: 'music' }), 'music', 'a stored kind wins');
    assert.strictEqual(kindOf({ artist: 'Daft Punk' }), 'music');
    assert.strictEqual(isPodcastArtist('Lex Fridman', ['Lex Fridman']), true, 'the list comes from the config');

    // catalog jobs: a podcast is not matched, not given lyrics or a cover; compress still takes it
    const mk = (rel) => { const p = path.join(root, 'lib', rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, 'audio'); return p; };
    const talk = mk('Alan Watts/Lectures/01 Talk.m4a');
    const songFile = mk('Daft Punk/Discovery/01 One More Time.m4a');
    const library = { tracks: [{ filePath: talk, artist: 'Alan Watts', kind: 'podcast' }, { filePath: songFile, artist: 'Daft Punk', kind: 'music' }] };
    const matched = [];
    const metadata = { client: { requests: 0 }, linkedEntry: () => null, async matchSingleTrack(f) { matched.push(f); return { filePath: f, metadata: null, source: 'none' }; }, async writeAlbum() { return { cover: null }; } };
    const lyricsFetch = async (_u, init) => ({ ok: true, json: async () => ({ results: JSON.parse(init.body).songs.map(s => ({ path: s.path, status: 'missing', source: 'api' })) }) });
    const jobs = new CatalogJobs({ libraryService: library, metadataService: metadata, raggaeUrl: 'http://raggae', fetchImpl: lyricsFetch });
    const done = new Promise((resolve) => jobs.once('end', resolve));
    const s1 = jobs.start('tag-new');
    assert.strictEqual(s1.totals.todo, 1);
    assert.strictEqual(s1.totals.skipped, 1, 'the podcast is skipped');
    await done;
    assert.deepStrictEqual(matched, [songFile]);
    const jobs2 = new CatalogJobs({ libraryService: library, metadataService: metadata, compression: null, raggaeUrl: 'http://raggae', fetchImpl: lyricsFetch });
    jobs2._run = async () => {};
    assert.strictEqual(jobs2.start('compress').totals.todo, 2, 'compress takes every song');

    // MetadataService: a podcast file is never looked up
    const wav = path.join(root, 'talk.m4a');
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=mono', '-t', '1', '-c:a', 'aac',
        '-metadata', 'artist=Alan Watts', '-metadata', 'title=The Dream of Life', '-y', wav]);
    const meta = new MetadataService({});
    let asked = 0;
    meta.localDb = { isAvailable: true, searchRecording: async () => { asked += 1; return null; } };
    meta.client = { searchRecording: async () => { asked += 1; return null; } };
    const m = await meta.matchSingleTrack(wav);
    assert.strictEqual(m.skipped, 'podcast');
    assert.strictEqual(asked, 0, 'neither the local store nor musicbrainz.org asked');
    record.set(wav, 'matched', {});                       // a sidecar to hold the stored kind
    const sidecar = require('../desktop/src/sidecar-record');
    sidecar.update(wav, { pipeline: { ...record.get(wav), kind: 'music' } });
    await meta.matchSingleTrack(wav);
    assert.strictEqual(asked, 2, 'kind: music stored by hand: matched like any song');
    console.log('✓ kind: podcasts by artist or stored kind; not matched, no lyrics or cover; compressed as any song');

    // ── Part 6: podcasts out, YouTube titles retitled, composers looked up ──
    const tlib = path.join(root, 'tags');
    const M = (c) => `${c.repeat(8)}-${c.repeat(4)}-${c.repeat(4)}-${c.repeat(4)}-${c.repeat(12)}`;
    const album = (dir, data) => {
        const d = path.join(tlib, dir);
        fs.mkdirSync(d, { recursive: true });
        for (const tr of data.tracks) fs.writeFileSync(path.join(d, tr.file), 'audio');
        fs.writeFileSync(path.join(d, 'album.json'), JSON.stringify(data));
    };
    album('Alan Watts/Lectures', { artist: 'Alan Watts', tracks: [{ file: '01.m4a', recordingMbid: M('a') }] });
    album('Daft Punk/Discovery', { artist: 'Daft Punk', tracks: [{ file: '01.m4a', title: 'Daft Punk - One More Time (Official Video)', recordingMbid: M('b') }] });
    album('Max Richter/Solo Piano', { artist: 'Max Richter', musicbrainz: { releaseMbid: M('9') }, tracks: [{ file: '01.m4a', recordingMbid: M('c') }] });
    album('bbno$/bag or die', { artist: 'bbno$', musicbrainz: { releaseMbid: M('8'), releaseGroupMbid: M('7') }, tracks: [{ file: '01.m4a', recordingMbid: M('d') }] });
    const probes = {
        [path.join('Alan Watts', 'Lectures', '01.m4a')]: { title: 'The Dream of Life', artist: 'Alan Watts', duration: 3600 },
        [path.join('Daft Punk', 'Discovery', '01.m4a')]: { title: 'Daft Punk - One More Time (Official Video)', artist: 'Daft Punk', duration: 335 },
        [path.join('Max Richter', 'Solo Piano', '01.m4a')]: { title: 'Written on the Sky', artist: 'Max Richter', duration: 101 },
        [path.join('bbno$', 'bag or die', '01.m4a')]: { title: 'touch grass', artist: 'bbno$', duration: 150 },
    };
    const sql = [];
    const fetchImpl = async (_u, init) => {
        const { sql: q, params } = JSON.parse(init.body);
        sql.push(q.includes('l_recording_work') ? 'composers' : q.includes('JOIN tracks') ? 'releases' : 'recordings');
        const answer = (columns, rows) => ({ ok: true, json: async () => ({ columns, rows }) });
        if (q.includes('l_recording_work')) return answer(['gid', 'name'], [[M('c'), 'Max Richter']].filter(r => params.includes(r[0])));
        if (q.includes('JOIN tracks')) return answer(['gid', 'release', 'grp', 'artist'], [[M('d'), M('6'), M('7'), 'bbno$'], [M('c'), M('9'), M('5'), 'Jeroen van Veen']].filter(r => params.includes(r[0])));
        const recs = {
            [M('a')]: [M('a'), 'Something Else', 1000, 'Unknown'],
            [M('b')]: [M('b'), 'One More Time', 320000, 'Daft Punk'],
            [M('c')]: [M('c'), 'Written on the Sky', 100000, 'Jeroen van Veen'],
            [M('d')]: [M('d'), 'touch grass', 150000, 'BABY GRAVY'],
        };
        return answer(['gid', 'name', 'length', 'artist'], params.filter(p => recs[p]).map(p => recs[p]));
    };
    const tc = new TagCheckService({ roots: [tlib], exclude: [], fetchImpl, raggaeUrl: 'http://raggae', cachePath: path.join(root, 'tag-cache.json'),
        probeImpl: async (f) => probes[path.relative(tlib, f)] });
    const found = await tc.inspect();
    assert.deepStrictEqual(found.map(f => [path.relative(tlib, f.path), f.kind, f.action]), [
        [path.join('Daft Punk', 'Discovery', '01.m4a'), 'tag-youtube-title', 'retitle'],
    ], 'the podcast left out; composer and album artist accepted; the video title is the only finding');
    assert.strictEqual(found[0].title, 'One More Time');
    assert.deepStrictEqual(sql.sort(), ['composers', 'recordings', 'releases'], 'credits asked once, for the two artist differences');

    // --apply: the title tag and album.json rewritten, the file name kept
    const written = [];
    const actions = new TriageActions({ tagEditor: { write: async (file, changes) => { written.push([file, changes]); } } });
    const out = await actions.apply(found[0]);
    assert.deepStrictEqual(written, [[found[0].path, { tags: { title: 'One More Time' } }]]);
    assert.ok(/album\.json/.test(out));
    const after = JSON.parse(fs.readFileSync(path.join(tlib, 'Daft Punk', 'Discovery', 'album.json'), 'utf8'));
    assert.strictEqual(after.tracks[0].title, 'One More Time');
    assert.strictEqual(after.tracks[0].file, '01.m4a');
    assert.strictEqual(await new TriageActions({}).apply(found[0]), null, 'no tag editor: nothing done');
    console.log('✓ part 6: podcasts left out, YouTube titles retitled with --apply, composers and album artists accepted');

    fs.rmSync(root, { recursive: true, force: true });
    console.log('ALL SONG VERSION TESTS PASSED');
}

main().catch((err) => {
    console.error(err);
    process.exit(1);
});
