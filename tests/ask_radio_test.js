/**
 * The Ask bar's question parser and lyrics half, the radio's ranking, and what was turned down leaving it
 * (Thu 24 Dec 2026).
 */
const assert = require('assert');
const express = require('express');
const { parse } = require('../desktop/renderer/js/ask-query');
const { createSearchRouter } = require('../src/routes/search');
const { createRadioRouter } = require('../src/routes/radio');
const { createHistoryRouter } = require('../src/routes/history');
const { Radio, rank, fromPath, PER_ARTIST } = require('../src/services/radio');
const { TasteMarks } = require('../src/services/taste-marks');

async function serve(...routers) {
    const app = express();
    app.use(express.json());
    routers.forEach(r => app.use('/api/v1', r));
    return new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
}
const ok = (body) => ({ ok: true, status: 200, json: async () => body });

(async () => {
    // ── what is asked ──
    for (const [q, intent, words] of [
        ['the song that goes hello from the other side', 'lyrics', 'hello from the other side'],
        ['The song that goes like "is this the real life"', 'lyrics', 'is this the real life'],
        ["what's the song where she sings about a thousand miles", 'lyrics', 'about a thousand miles'],
        ['song with the lyrics: I walk alone…', 'lyrics', 'I walk alone'],
        ['lyrics: under the bridge', 'lyrics', 'under the bridge'],
        ['“hello darkness my old friend”', 'lyrics', 'hello darkness my old friend'],
        ['a song about losing your home', 'about', 'losing your home'],
        ['songs about rain', 'about', 'rain'],
        ['sad piano with rain', 'sound', 'sad piano with rain'],
        ['song with a long guitar solo', 'sound', 'song with a long guitar solo'],
        ['the song that goes', 'sound', 'the song that goes'],
    ]) assert.deepStrictEqual(parse(q), { intent, words }, q);
    assert.strictEqual(parse('  ').intent, null);
    console.log('✓ ask: lyrics, about and sound told apart, the words left');

    // ── the lyrics half ──
    const gw = (over = {}) => async (url) => {
        const u = new URL(url);
        if (over[u.pathname]) return over[u.pathname](u);
        if (u.pathname === '/v1/music/lyrics/find') {
            return ok({ hits: u.searchParams.get('exact') === 'true' ? [{ vw_id: 'A', line: 'I walk alone' }] : [{ vw_id: 'A', line: 'x' }, { vw_id: 'B', line: 'alone I walk' }] });
        }
        return ok({ hits: [{ title: 'T', artist: 'X', score: 0.9, lines: ['one', 'two'], line: 1, recordings: [{ mb_recording_gid: 'g' }] }] });
    };
    let s = await serve(createSearchRouter({ fetchImpl: gw(), raggaeUrl: 'http://gw' }));
    let base = `http://127.0.0.1:${s.address().port}/api/v1`;
    let d = await (await fetch(`${base}/search/goes?q=I%20walk%20alone`)).json();
    assert.deepStrictEqual(d.library, [{ vw_id: 'A', line: 'I walk alone', exact: true }], 'the line itself: nothing weaker beside it');
    assert.strictEqual(d.catalog[0].line, 'two');
    assert.strictEqual(d.catalog[0].recording_mbid, 'g');
    assert.strictEqual((await fetch(`${base}/search/goes?q=`)).status, 400);
    s.close();
    s = await serve(createSearchRouter({ fetchImpl: gw({ '/v1/lyrics/search': () => ({ ok: false, status: 503, json: async () => ({}) }),
        '/v1/music/lyrics/find': (u) => ok({ hits: u.searchParams.get('exact') === 'true' ? [] : [{ vw_id: 'A', line: 'x' }, { vw_id: 'B', line: 'y' }] }) }), raggaeUrl: 'http://gw' }));
    base = `http://127.0.0.1:${s.address().port}/api/v1`;
    let r = await fetch(`${base}/search/goes?q=I%20walk%20alone`);
    d = await r.json();
    assert.strictEqual(r.status, 200, 'one part failing leaves the other');
    assert.deepStrictEqual(d.library.map(h => [h.vw_id, h.exact]), [['A', false], ['B', false]], 'no such line: every word');
    assert.ok(d.errors.catalog);
    s.close();
    s = await serve(createSearchRouter({ fetchImpl: async () => { throw new Error('ECONNREFUSED'); }, raggaeUrl: 'http://gw' }));
    base = `http://127.0.0.1:${s.address().port}/api/v1`;
    assert.strictEqual((await fetch(`${base}/search/goes?q=alone`)).status, 503, 'gateway down: 503');
    s.close();
    console.log('✓ ask: the line itself, else every word, and the reference; each part on its own');

    // ── ranking ──
    assert.deepStrictEqual(fromPath('G:\\Music\\Moby\\Play\\03 Porcelain.m4a'), { title: 'Porcelain', artist: 'Moby' });
    const hit = (id, artist, title, score) => ({ vw_id: id, path: `G:\\Music\\${artist}\\Al\\01 ${title}.m4a`, score });
    let out = rank({ hits: [hit('1', 'A', 'a1', 0.7), hit('2', 'A', 'a2', 0.69), hit('3', 'A', 'a3', 0.68), hit('4', 'A', 'a4', 0.67), hit('5', 'B', 'b1', 0.6),
        hit('6', 'B', 'b1', 0.59), hit('7', 'Alan Watts', 'talk', 0.9), hit('8', 'C', 'c1', 0.5), hit('9', 'D', 'd1', 0.65)], skipped: new Set(['9']) });
    assert.deepStrictEqual(out.tracks.map(t => t.vw_id), ['1', '5', '2', '8', '3'], 'no artist twice in a row while another is left');
    assert.deepStrictEqual(out.left_out, { not_for_me: 0, skipped: 1, podcast: 1, copies: 1, artist: 1 });
    assert.strictEqual(PER_ARTIST, 3);
    out = rank({ hits: [hit('1', 'A', 'a', 0.6), hit('2', 'B', 'b', 0.58)], taste: new Map([['1', -0.4], ['2', 0.3]]) });
    assert.deepStrictEqual(out.tracks.map(t => t.vw_id), ['2', '1'], 'the taste profile nudges');
    out = rank({ hits: [hit('1', 'A', 'a', 0.7), hit('2', 'B', 'b', 0.4)], taste: new Map([['1', -0.4], ['2', 0.3]]) });
    assert.deepStrictEqual(out.tracks.map(t => t.vw_id), ['1', '2'], 'the sound leads');
    console.log('✓ radio: sound first, taste nudges, copies / podcasts / skips / a fourth song by an artist left out');

    // ── what was turned down ──
    let clock = 1e12;
    let marked = { song: [{ key: 'S1' }], album: [{ key: 'artist b|second' }, { key: 'rg-1' }], artist: [{ key: 'nope' }] };
    const asked = [];
    const hist = async (url, opts = {}) => {
        asked.push([new URL(url).pathname, opts.body && JSON.parse(opts.body)]);
        const p = new URL(url).pathname;
        if (p === '/v1/history/not-for-me') return ok({ marks: marked, library_hidden: { S1: ['song'] } });
        if (p === '/v1/sql/history') return ok({ columns: ['vw_id'], rows: [['S2']] });
        if (p === '/v1/history/events') return ok({ stored: 1 });
        if (p === '/v1/songs/SEED00000/similar') return ok({ hits: ['S1', 'S2', 'S3', 'S4'].map((id, i) => hit(id, `Art ${id}`, `t${id}`, 0.7 - i / 100)) });
        if (p === '/v1/songs/NOVECTOR0/similar') return { ok: false, status: 404, json: async () => ({ detail: 'song not embedded' }) };
        if (p === '/v1/taste/default/score') return { ok: false, status: 500, json: async () => ({}) };
        throw new Error(`unexpected ${p}`);
    };
    const marks = new TasteMarks({ fetchImpl: hist, raggaeUrl: 'http://gw', now: () => clock });
    await marks.get();
    const sql = asked.find(a => a[0] === '/v1/sql/history')[1];
    assert.strictEqual(sql.op, 'read');
    assert.ok(/^\d{4}-\d\d-\d\dT\d\d:\d\dZ$/.test(sql.params[0]), 'minutes, as the store writes them');
    assert.ok(marks.hides({ vw_id: 'S1' }));
    assert.ok(marks.hides({ artist: 'Artist B feat. C', title: 'x', album: 'Second!' }), 'an album by its names');
    assert.ok(marks.hides({ kind: 'release', artist: 'Artist B', title: 'Second' }));
    assert.ok(marks.hides({ kind: 'release', artist: 'Z', title: 'Q', rg_mbid: 'rg-1' }));
    assert.ok(marks.hides({ artist: 'Nope', title: 'any' }), 'an artist');
    assert.ok(!marks.hides({ artist: 'Artist B', title: 'Second', album: 'First' }), 'a song named like the album is not the album');
    // a taste page drawn from a build older than the marks
    const page = marks.page({ page: 'for_you', sections: [
        { title: 'Mix', items: [{ kind: 'playlist', id: 'p', count: 3, songs: [{ vw_id: 'S1' }, { vw_id: 'S2' }, { vw_id: 'S9', artist: 'Q', title: 'q' }] }, { kind: 'playlist', id: 'e', songs: [{ vw_id: 'S1' }] }] },
        { title: 'Albums', items: [{ kind: 'release', artist: 'Z', title: 'Q', rg_mbid: 'rg-1' }, { kind: 'release', artist: 'Z', title: 'R' }] },
        { title: 'Gone', items: [{ kind: 'album', artist: 'Nope', title: 'Any' }] }] });
    assert.deepStrictEqual(page.sections.map(x => x.title), ['Mix', 'Albums'], 'a row left empty goes');
    assert.deepStrictEqual(page.sections[0].items.map(x => [x.id, x.count, x.songs.map(y => y.vw_id)]), [['p', 1, ['S9']]]);
    assert.deepStrictEqual(page.sections[1].items.map(x => x.title), ['R']);
    const n = asked.length;
    await marks.get();
    assert.strictEqual(asked.length, n, 'kept for a while');

    s = await serve(createRadioRouter({ radio: new Radio({ fetchImpl: hist, raggaeUrl: 'http://gw', marks }) }),
        createHistoryRouter({ fetchImpl: hist, raggaeUrl: 'http://gw', remote: false, marks }));
    base = `http://127.0.0.1:${s.address().port}/api/v1`;
    d = await (await fetch(`${base}/radio/SEED00000`)).json();
    assert.deepStrictEqual(d.tracks.map(t => t.vw_id), ['S3', 'S4'], 'marked and skipped songs stay out; no profile: sound alone');
    assert.strictEqual(d.taste, false);
    marked = { ...marked, song: [{ key: 'S1' }, { key: 'S3' }] };
    await fetch(`${base}/history`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ events: [{ kind: 'not_for_me', target: 'song', vw_id: 'S3', source: 'vault-music-desktop' }] }) });
    d = await (await fetch(`${base}/radio/SEED00000`)).json();
    assert.deepStrictEqual(d.tracks.map(t => t.vw_id), ['S4'], 'a mark counts in the very next radio');
    assert.strictEqual((await fetch(`${base}/radio/NOVECTOR0`)).status, 404);
    assert.strictEqual((await fetch(`${base}/radio/..%2Fx`)).status, 400);
    s.close();

    marks.note([{ kind: 'not_for_me', target: 'album', release_mbid: 'rg-2' }]);
    assert.ok(marks.hides({ kind: 'release', artist: 'Z', title: 'New', rg_mbid: 'rg-2' }), 'a New Releases card, by its MBID alone, at once');

    const down = new TasteMarks({ fetchImpl: async () => { throw new Error('down'); }, raggaeUrl: 'http://gw' });
    assert.strictEqual((await down.get()).hidden.size, 0, 'out of reach: nothing marked, no failure');
    const other = new TasteMarks({ fetchImpl: async () => { throw new Error('asked'); }, raggaeUrl: 'http://gw', remote: true });
    await other.get();
    other.note([{ kind: 'not_for_me', vw_id: 'S1' }]);
    assert.ok(!other.hides({ vw_id: 'S1' }), 'another device keeps its own');
    console.log('✓ turned down: marks and skips read from the history, a new mark at once, out of reach leaves the radio working');
    console.log('\nALL ASK AND RADIO TESTS PASSED');
})().catch((err) => { console.error(err); process.exit(1); });
