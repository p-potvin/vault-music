#!/usr/bin/env node
/**
 * Music Triage (docs/PLAN-20261203-PIPELINE-TRIAGE.md): what the event-driven path missed. One line per finding, and
 * a summary in data/triage/<YYYY-MM-DD>.json.
 *
 *   node scripts/triage.js              # dry run: lists what it would do, changes nothing
 *   node scripts/triage.js --apply      # does it (src/services/triage-actions.js)
 *   node scripts/triage.js --quiet      # summary only;  --no-covers: skip Part 4 (it probes every library song once)
 *   node scripts/triage.js --no-tags    # skip Part 6 (imported songs against MusicBrainz)
 *
 * Part 1: qBittorrent vs the request store; Part 2: files in .incomplete / .downloads no torrent owns; Part 3: imported
 * torrents' extras not embedded yet and vault-raggae's ingest failures; Part 4: album folders without a cover in their
 * songs or beside them; Part 6: imported songs' tags and duration against their MusicBrainz recording (reported; a
 * title that still holds a video's name is rewritten with --apply; podcasts are left out).
 * Reads qBittorrent (8082), data/requests.json, data/torrent-finished.log,
 * data/finish-outcomes.jsonl, vault-raggae (/v1/songs/embedded, /v1/songs/failures, kept covers only) and the library.
 * The "Music Triage" runnable runs it dry until the operator says go (plan step 5), then with -Apply.
 */
const fs = require('fs');
const path = require('path');
const config = require('../src/config');
const { QbitClient } = require('../src/services/qbit-client');
const triage = require('../src/services/triage-service');
const { FinishService } = require('../src/services/finish-service');
const { RequestService } = require('../src/services/request-service');
const { CoverService } = require('../src/services/cover-service');
const { TriageActions } = require('../src/services/triage-actions');
const { TagCheckService } = require('../src/services/tag-check-service');
const { MusicBrainzClient } = require('../src/musicbrainz/client');
const { TagEditor } = require('../src/services/tag-editor');

const args = process.argv.slice(2);
const quiet = args.includes('--quiet');
const apply = args.includes('--apply');
const withCovers = !args.includes('--no-covers');
const withTags = !args.includes('--no-tags');

const DATA_DIR = path.join(__dirname, '..', 'data');
const REPORT_DIR = path.join(DATA_DIR, 'triage');
const LOG_PATH = path.join(DATA_DIR, 'torrent-finished.log');
const INCOMPLETE_DIR = process.env.INCOMPLETE_DIR || path.join(config.MUSIC_DIR, '.incomplete');

const readJson = (p, fallback) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (_) { return fallback; } };
const gb = (n) => (n / 1024 ** 3).toFixed(2);
const localDate = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const stamp = (d = new Date()) => d.toLocaleString('en-GB', { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }).replace(/,(?= \d{2}:)/, '');

/** Size and newest modification time under a path (files and folders). */
function walk(p) {
    let bytes = 0;
    let newest = 0;
    let files = 0;
    const stack = [p];
    while (stack.length) {
        const cur = stack.pop();
        let st;
        try { st = fs.lstatSync(cur); } catch (_) { continue; }
        newest = Math.max(newest, st.mtimeMs);
        if (st.isDirectory()) {
            let names = [];
            try { names = fs.readdirSync(cur); } catch (_) { }
            for (const n of names) stack.push(path.join(cur, n));
        } else {
            bytes += st.size;
            files += 1;
        }
    }
    return { bytes, newest, files };
}

function listEntries(dir) {
    let names = [];
    try { names = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return []; }
    return names.map((d) => {
        const p = path.join(dir, d.name);
        const w = walk(p);
        return { path: p, name: d.name, isDir: d.isDirectory(), newestMs: w.newest, bytes: w.bytes, empty: d.isDirectory() && w.files === 0 };
    });
}

/**
 * The counts of the reports of the two calendar days before `day`, oldest first (for "grew two days in a row"). A
 * missing day gives a shorter list, so nothing is flagged: reports days apart are not consecutive days.
 */
function history(day) {
    const out = [];
    for (const back of [2, 1]) {
        const d = new Date(day.getFullYear(), day.getMonth(), day.getDate() - back);
        const report = readJson(path.join(REPORT_DIR, `${localDate(d)}.json`), null);
        if (!report) return [];
        out.push(report.counts || {});
    }
    return out;
}

async function main() {
    const started = new Date();
    const qbit = new QbitClient();
    const torrents = await qbit.torrents();
    const requests = (readJson(config.REQUESTS_PATH, {}).requests) || [];
    const read = (p) => (fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : '');
    const finishLog = triage.parseFinishLog(read(LOG_PATH), read(config.FINISH_OUTCOMES_PATH));

    // audio files of the complete music torrents nothing imported (a handful: one read each, in turn)
    const audio = new Map();
    for (const t of torrents.filter(x => x.category === 'music' && !String(x.tags || '').includes(triage.IMPORTED_TAG))) {
        if (!(t.progress >= 1)) continue;
        const files = await qbit.files(t.hash).catch(() => null);
        if (files) audio.set(t.hash, files.filter(f => f.priority !== 0 && f.progress >= 1 && triage.AUDIO.test(f.name)).length);
    }

    const entries = [...listEntries(INCOMPLETE_DIR), ...listEntries(config.DOWNLOADS_DIR)];
    const staged = listEntries(config.MUSIC_STAGING_DIR);

    // Part 3: the extras of imported torrents still seeding, against vault-raggae's song store (one read each, in turn)
    const store = new RequestService({ qbit, autoStart: false });             // read only: splitFiles
    const finish = new FinishService({ qbit, select: (t, files) => store.splitFiles(t, files), songVectors: globalThis.fetch });
    const extras = [];
    for (const t of torrents.filter(x => x.category === 'music' && String(x.tags || '').includes(triage.IMPORTED_TAG))) {
        const list = await finish.extrasOf(t).catch(() => []);
        if (list.length) extras.push({ torrent: t, missing: await finish.missingExtras(list) });
    }
    // Part 3: vault-raggae's backlog for the library (songs not embedded yet, lyrics never looked up): counts only
    const backlog = {};
    try {
        const r = await fetch(`${config.RAGGAE_URL}/v1/songs/backlog`, { signal: AbortSignal.timeout(120000) });
        if (r.ok) {
            const b = await r.json();
            backlog['songs-not-embedded'] = b.not_embedded;
            backlog['lyrics-unchecked'] = b.lyrics_unchecked;
        }
    } catch (_) { /* gateway down: not counted today */ }
    let failures = [];
    try {
        const r = await fetch(`${config.RAGGAE_URL}/v1/songs/failures?limit=500`, { signal: AbortSignal.timeout(30000) });
        if (r.ok) failures = (await r.json()).failures || [];
    } catch (_) { /* gateway down: no failures known */ }

    // Part 4: album folders without a cover (every song probed once, cached by size and mtime)
    const covers = new CoverService({ cachePath: path.join(REPORT_DIR, 'art-cache.json') });
    const coverFindings = withCovers ? await covers.inspect() : [];

    // Part 6: imported songs against the MusicBrainz recording they were matched to (reported; YouTube titles retitled)
    let tagFindings = [];
    let tagCheck = withTags ? 'done' : 'skipped';
    if (withTags) {
        try {
            tagFindings = await new TagCheckService({ cachePath: path.join(REPORT_DIR, 'tag-cache.json'), online: new MusicBrainzClient() }).inspect();
        } catch (err) {
            tagCheck = `not checked: ${err.message.slice(0, 160)}`;      // gateway down: tomorrow
        }
    }

    const findings = [
        ...triage.classifyTorrents({ torrents, requests, audio, finishLog }),
        ...triage.classifyRequests({ requests, torrents, finishLog }),
        ...triage.classifyFiles({ entries, torrents }),
        ...triage.classifyStaging({ entries: staged, torrents }),
        ...triage.extrasFindings(extras),
        ...triage.failureFindings(failures),
        ...coverFindings,
        ...tagFindings,
    ];

    // --apply: one action per finding, in turn; a failure is recorded and the run goes on
    if (apply) {
        const actions = new TriageActions({ qbit, covers, tagEditor: new TagEditor() });
        for (const f of findings) {
            try {
                const done = await actions.apply(f);
                if (done) f.result = done;
            } catch (err) {
                f.error = err.message.slice(0, 300);
            }
        }
    }
    const today = localDate(started);
    const { counts, growing } = triage.summarize(findings, history(started), backlog);
    const orphanBytes = findings.filter(f => f.part === 2 && f.action !== 'none').reduce((s, f) => s + (f.bytes || 0), 0);

    const report = {
        ranAt: stamp(started),
        dryRun: !apply,
        inputs: {
            musicTorrents: torrents.filter(t => t.category === 'music').length,
            requests: requests.length,
            finishLogFrom: finishLog.firstLine,
            outcomesRecordedSince: finishLog.recordedSince ? stamp(new Date(finishLog.recordedSince)) : null,
            folders: [INCOMPLETE_DIR, config.DOWNLOADS_DIR, config.MUSIC_STAGING_DIR],
            tagCheck,
        },
        counts,
        growing,
        recyclableGB: Number(gb(orphanBytes)),
        forOperator: findings.filter(f => /^report|operator/.test(f.action) || f.kind === 'orphan-too-new').length,
        findings,
    };
    fs.mkdirSync(REPORT_DIR, { recursive: true });
    const out = path.join(REPORT_DIR, `${today}.json`);
    fs.writeFileSync(out, JSON.stringify(report, null, 2));

    if (!quiet) {
        for (const f of findings) {
            const what = f.name || f.path;
            const outcome = f.error ? `FAILED (${f.error})` : f.result ? `done: ${f.result}` : `${apply ? '' : 'would '}${f.action}`;
            console.log(`[part ${f.part}] ${f.kind}: ${what}${f.hash ? ` (${f.hash.slice(0, 8)})` : ''} -> ${outcome}: ${f.reason}`);
        }
    }
    const errors = findings.filter(f => f.error).length;
    console.log(`Music Triage (${apply ? `applied, ${findings.filter(f => f.result).length} done, ${errors} failed` : 'dry run'}) ${report.ranAt}: ${findings.length} finding(s) ${JSON.stringify(counts)}; ${report.recyclableGB} GB recyclable`);
    if (growing.length) console.log(`Growing two days in a row: ${growing.join(', ')}`);
    console.log(`Report: ${out}`);
    if (errors) process.exitCode = 3;                 // the runnable shows a failed run; the report says which
}

main().catch((err) => {
    console.error(`Music Triage failed: ${err.message}`);
    process.exit(1);
});
