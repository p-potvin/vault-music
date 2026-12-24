/**
 * Songs linked to the recording their length fits, second copies, and recordings looked up on musicbrainz.org
 * (docs/PLAN-20261206-SONG-VERSIONS.md steps 2-4, to-dos 4 and 7; Thu 24 Dec 2026).
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { TagCheckService, norm } = require('../src/services/tag-check-service');
const { VersionFixes, isLive, sameSong } = require('../src/services/version-fixes');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vm-versions-'));
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const RECS = {};            // mbid -> { name, length, artist }
const TAGS = {};            // path -> tags
let bytes = 1000;
function album(dir, group, songs) {
    const at = path.join(root, dir);
    fs.mkdirSync(at, { recursive: true });
    for (const s of songs) {
        fs.writeFileSync(path.join(at, s.file), Buffer.alloc(s.size || (bytes += 1)));
        TAGS[path.join(at, s.file)] = { title: s.title, artist: 'Band', albumArtist: 'Band', duration: s.duration };
        RECS[s.mbid] = RECS[s.mbid] || { name: s.rec || s.title, length: s.recMs, artist: 'Band' };
    }
    fs.writeFileSync(path.join(at, 'album.json'), JSON.stringify({ album: dir, artist: 'Band', musicbrainz: { releaseMbid: id(900), releaseGroupMbid: group },
        tracks: songs.map(s => ({ file: s.file, title: s.title, recordingMbid: s.mbid })) }));
    return at;
}
const song = (n, title, duration, recMs, extra = {}) => ({ file: `${n} ${title}.m4a`, title, duration, recMs, mbid: id(n), ...extra });

const ext = album('Extended', id(800), [song(1, 'One', 300, 200000), song(2, 'Two', 310, 210000), song(3, 'Three', 320, 220000), song(4, 'Four', 330, 230000)]);
album('No Release', id(801), [song(11, 'Aa', 300, 200000), song(12, 'Bb', 300, 200000), song(13, 'Cc', 300, 200000)]);
const one = album('Singles Apart', id(802), [song(21, 'Fine', 200, 200000), song(22, 'Edit', 180, 240000), song(23, 'Clip', 30, 200000), song(24, 'Whole', 1400, 300000),
    song(25, 'Song (Live)', 260, 200000), song(26, 'Other', 215, 200000), song(27, 'Ok', 100, 100000), song(28, 'Ok2', 100, 100000), song(29, 'Ok3', 100, 100000), song(30, 'Ok4', 100, 100000)]);
const dup = album('Twice', id(803), [song(41, 'King', 200, 200000, { size: 5000 }), { ...song(41, 'King', 206, 200000), file: '01. Band - King.m4a', size: 9000 },
    song(42, 'Paper', 150, 150000), { ...song(42, 'Pray', 151, 150000), file: '03 Pray.m4a' }, song(43, 'x1', 90, 90000), song(44, 'x2', 90, 90000)]);

const releases = [{ id: 1, gid: id(900), title: 'Extended', n: 0 }, { id: 2, gid: id(901), title: 'Extended (Deluxe Mixes)', n: 100 }];
const rowsOf = (sql, params) => {
    if (/WHERE rg\.gid = \?/.test(sql)) return params[0] === id(800) ? [{ id: 1 }, { id: 2 }] : [];
    if (/SELECT DISTINCT m\.release_id/.test(sql)) return [];
    if (/WHERE rl\.id IN/.test(sql)) {
        return releases.filter(r => params.includes(r.id)).flatMap(r => ['One', 'Two', 'Three', 'Four'].map((name, i) => ({
            id: r.id, gid: r.gid, title: r.title, grp: id(800), name, recording: id(r.n + i + 1), length: 200000 + i * 10000 + (r.n ? 100000 : 0) })));
    }
    if (/SELECT gid, name, length FROM recordings/.test(sql)) return [{ gid: id(22), name: 'Edit', length: 240000 }, { gid: id(122), name: 'Edit', length: 181000 },
        { gid: id(123), name: 'Edit (instrumental)', length: 180000 }, { gid: id(125), name: 'Song (Live)', length: 260000 }];
    if (/ac\.name LIKE \?/.test(sql)) return params[0] === 'Fine' ? [{ gid: id(221), name: 'Fine', length: 201000 }, { gid: id(222), name: 'Fine', length: 240000 }] : [];
    if (/r\.gid, r\.name, r\.length, ac\.name AS artist/.test(sql)) return params.filter(m => RECS[m]).map(m => ({ gid: m, ...RECS[m] }));
    throw new Error(`unexpected SQL: ${sql}`);
};
const fetchImpl = async (_url, opts) => {
    const { sql, params } = JSON.parse(opts.body);
    const rows = rowsOf(sql, params);
    const columns = Object.keys(rows[0] || {});
    return { ok: true, json: async () => ({ columns, rows: rows.map(r => columns.map(c => r[c])) }) };
};
const service = (more = {}) => new TagCheckService({ roots: [root], exclude: [], raggaeUrl: 'http://gw', fetchImpl, probeImpl: async (f) => TAGS[f], ...more });

(async () => {
    // names from the first dry run on the PC (Thu 24 Dec 2026)
    for (const [title, folder] of [["Fuckin' Problems", 'Long.Live.A$AP (Deluxe Edition)'], ['Long Live A$AP', 'LONG.LIVE.A$AP'], ['Your Heart Is a Muscle', 'Live The Dream'],
        ['Track04', 'Live - Four Songs, Mental Jewelry, Throwing Copper'], ['Live Forever', 'Definitely Maybe'], ['Live From the Gutter', 'What A Time To Be Alive'], ['Alive', 'Ten']]) assert.ok(!isLive(title, folder), `${title} / ${folder}`);
    for (const [title, folder] of [['Wildflower', 'HIT ME HARD AND SOFT_ THE TOUR (LIVE)'], ['Foxy Lady - live', 'Band Of Gypsys'], ['Dédé', 'Les Colocs Live 1993 - 1998'],
        ['Tomboy (Live)', 'x'], ['Alone', 'pb band live 25 at power station'], ['Think', 'Live at the Apollo [Deluxe Edition]'], ['One', 'MTV Unplugged in New York']]) assert.ok(isLive(title, folder), `${title} / ${folder}`);
    const t = (file, title, artist = 'Bones') => ({ path: path.join('x', file), tags: { title, artist, duration: 150 } });
    assert.ok(!sameSong(t('06.LordForgiveMe.m4a', 'Dashboard'), t('01.Dashboard.m4a', 'Dashboard')), 'the same tag on another song');
    assert.ok(!sameSong(t('01-slug-rpm_(clean)-cms.m4a', 'RPM', 'Slug'), t('02-slug-rpm_(intrumental)-cms.m4a', 'RPM', 'Slug')), 'two versions under one tag');
    assert.ok(sameSong(t('09 - Angeles .m4a', 'Angeles', 'Elliott Smith'), t('09. Elliott Smith - Angeles.m4a', 'Angeles', 'Elliott Smith')));
    assert.ok(sameSong(t('01-01-Mac_Miller-Congratulations_feat_Bilal-SMR.m4a', 'Congratulations', 'Mac Miller'), t('01. Congratulations (feat. Bilal).m4a', 'Congratulations', 'Mac Miller')));
    const recycled = [];
    const fixes = new VersionFixes({ tagCheck: service(), recycle: async (f) => { recycled.push(f); fs.unlinkSync(f); }, ownTitles: new Set([`${norm('Band', false)}|${norm('Song')}`]),
        answers: [{ ends: 'Singles Apart/21 Fine.m4a'.replace('/', path.sep), artist: 'Band', title: 'Fine' }, { ends: '27 Ok.m4a', artist: 'Band', title: 'Ok', recording: null }] });
    const before = fs.readFileSync(path.join(ext, 'album.json'), 'utf8');
    const { findings } = await fixes.plan();
    const kind = (k) => findings.filter(f => f.kind === k);

    assert.deepStrictEqual(kind('manual-answer').map(f => [f.file, f.tracks[0].to]), [['21 Fine.m4a', id(221)], ['27 Ok.m4a', null]], 'the operator said what these are');
    const [folder] = kind('folder-release');
    assert.strictEqual(kind('folder-release').length, 1);
    assert.strictEqual(folder.release, id(901));
    assert.deepStrictEqual(folder.tracks.map(t => t.to).sort(), [101, 102, 103, 104].map(id), 'every file on the edition it fits');
    assert.strictEqual(kind('folder-no-release')[0].path, path.join(root, 'No Release'));
    const single = kind('single-recording');
    assert.deepStrictEqual(single.map(f => [f.file, f.tracks[0].to]), [['22 Edit.m4a', id(122)]], 'the same title only, never the instrumental');
    assert.deepStrictEqual(kind('clip').map(f => f.file), ['23 Clip.m4a']);
    assert.deepStrictEqual(kind('whole-album-file').map(f => f.file), ['24 Whole.m4a']);
    assert.deepStrictEqual(kind('live-version').map(f => f.file), ['25 Song (Live).m4a'], 'live stays reported although a live recording fits');
    assert.ok(kind('other-version').some(f => f.file === '26 Other.m4a'));
    assert.deepStrictEqual(kind('live-own').map(f => [f.wanted, f.own]), [['Song', true]]);
    assert.deepStrictEqual(kind('duplicate').map(f => [f.file, path.basename(f.keep)]), [['01. Band - King.m4a', '41 King.m4a']], 'the length that fits is kept, before the bigger file');
    assert.deepStrictEqual(kind('shared-recording').length, 1, 'two different songs on one recording are not copies');
    assert.strictEqual(fs.readFileSync(path.join(ext, 'album.json'), 'utf8'), before, 'a plan changes nothing');
    assert.strictEqual(recycled.length, 0);
    console.log('✓ version fixes: folders on the release that fits, single songs, copies; the rest named and left');

    await fixes.apply(folder);
    const json = JSON.parse(fs.readFileSync(path.join(ext, 'album.json'), 'utf8'));
    assert.strictEqual(json.musicbrainz.releaseMbid, id(901));
    assert.deepStrictEqual(json.tracks.map(t => t.recordingMbid), [101, 102, 103, 104].map(id));
    await assert.rejects(() => fixes.apply(folder), /changed since the plan/);
    await fixes.apply(single[0]);
    assert.strictEqual(JSON.parse(fs.readFileSync(path.join(one, 'album.json'), 'utf8')).tracks[1].recordingMbid, id(122));
    await fixes.apply(kind('manual-answer')[1]);
    assert.ok(!('recordingMbid' in JSON.parse(fs.readFileSync(path.join(one, 'album.json'), 'utf8')).tracks[6]), 'a wrong link taken off');
    await fixes.apply(kind('duplicate')[0]);
    assert.deepStrictEqual(recycled, [path.join(dup, '01. Band - King.m4a')]);
    assert.ok(!JSON.parse(fs.readFileSync(path.join(dup, 'album.json'), 'utf8')).tracks.some(t => t.file === '01. Band - King.m4a'));
    assert.strictEqual(await fixes.apply(kind('clip')[0]), null, 'reported only');
    console.log('✓ version fixes: album.json linked, a copy to the recycle bin, nothing done twice');

    // the gateway closed an idle connection: read again once, and only once
    let broken = 1;
    const flaky = service({ fetchImpl: async (...a) => { if (broken-- > 0) throw new TypeError('fetch failed'); return fetchImpl(...a); } });
    assert.ok((await new VersionFixes({ tagCheck: flaky, answers: [] }).plan()).songs > 0);
    broken = 5;
    await assert.rejects(() => new VersionFixes({ tagCheck: flaky, answers: [] })._sql('SELECT 1', []), /fetch failed/);
    assert.strictEqual(broken, 3);

    // ── to-do 4: musicbrainz.org before "unknown" ──
    const asked = [];
    let clock = 1e12;
    const online = { host: 'musicbrainz.org', _getJson: async (url) => { asked.push(url); return url.includes(id(41)) ? { title: 'King', length: 200000, 'artist-credit': [{ name: 'Band' }] } : null; } };
    for (const m of [101, 102, 103, 104, 122]) RECS[id(m)] = { name: 'x', length: 200000, artist: 'Band' };      // linked above
    const saved = { ...RECS };
    delete RECS[id(41)]; delete RECS[id(21)];
    const check = service({ online, now: () => clock });
    let found = (await check.inspect()).filter(f => f.kind === 'tag-recording-unknown');
    assert.deepStrictEqual(found.map(f => [path.basename(f.path), f.reason]), [['21 Fine.m4a', 'the matched recording is not on musicbrainz.org (removed since)']]);
    assert.strictEqual(asked.length, 2, 'one request a recording');
    await check.inspect();
    assert.strictEqual(asked.length, 2, 'remembered');
    clock += 31 * 24 * 3600 * 1000;
    await check.inspect();
    assert.strictEqual(asked.length, 3, 'only the missing one is asked again, a month later');
    const away = service({ online: { host: 'musicbrainz.org', _getJson: async () => { asked.push('x'); throw new Error('503'); } } });
    found = (await away.inspect()).filter(f => f.kind === 'tag-recording-unknown');
    assert.ok(found.length >= 1 && found.every(f => /not checked/.test(f.reason)));
    assert.strictEqual(asked.length, 4, 'a refusal ends the lookups of the run');
    Object.assign(RECS, saved);
    console.log('✓ unknown recordings: musicbrainz.org asked once each, the answer kept');
    fs.rmSync(root, { recursive: true, force: true });
    console.log('\nALL VERSION FIX TESTS PASSED');
})().catch((err) => { console.error(err); process.exit(1); });
