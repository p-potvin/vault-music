#!/usr/bin/env node
/**
 * Music Triage, dry run (docs/PLAN-20261203-PIPELINE-TRIAGE.md): what the event-driven path missed in qBittorrent,
 * the request store and the download folders. One line per finding, and a summary in data/triage/<YYYY-MM-DD>.json.
 *
 *   node scripts/triage.js              # dry run: lists what it would do, changes nothing
 *   node scripts/triage.js --quiet      # summary only
 *
 * Reads qBittorrent (8082, the VaultStreaming instance; read-only calls), data/requests.json,
 * data/torrent-finished.log and data/finish-outcomes.jsonl. Actions (finish hook, deletions, recycle bin) are switched on only after the operator has
 * read a week of dry runs (plan step 5); until then --apply is refused.
 */
const fs = require('fs');
const path = require('path');
const config = require('../src/config');
const { QbitClient } = require('../src/services/qbit-client');
const triage = require('../src/services/triage-service');

const args = process.argv.slice(2);
const quiet = args.includes('--quiet');
if (args.includes('--apply')) {
    console.error('Music Triage: actions are not switched on yet (plan step 5: after the operator has read the dry runs).');
    process.exit(2);
}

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
    const findings = [
        ...triage.classifyTorrents({ torrents, requests, audio, finishLog }),
        ...triage.classifyRequests({ requests, torrents, finishLog }),
        ...triage.classifyFiles({ entries, torrents }),
    ];
    const today = localDate(started);
    const { counts, growing } = triage.summarize(findings, history(started));
    const orphanBytes = findings.filter(f => f.part === 2 && f.action !== 'none').reduce((s, f) => s + (f.bytes || 0), 0);

    const report = {
        ranAt: stamp(started),
        dryRun: true,
        inputs: {
            musicTorrents: torrents.filter(t => t.category === 'music').length,
            requests: requests.length,
            finishLogFrom: finishLog.firstLine,
            outcomesRecordedSince: finishLog.recordedSince ? stamp(new Date(finishLog.recordedSince)) : null,
            folders: [INCOMPLETE_DIR, config.DOWNLOADS_DIR],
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
            console.log(`[part ${f.part}] ${f.kind}: ${what}${f.hash ? ` (${f.hash.slice(0, 8)})` : ''} -> would ${f.action}: ${f.reason}`);
        }
    }
    console.log(`Music Triage (dry run) ${report.ranAt}: ${findings.length} finding(s) ${JSON.stringify(counts)}; ${report.recyclableGB} GB recyclable`);
    if (growing.length) console.log(`Growing two days in a row: ${growing.join(', ')}`);
    console.log(`Report: ${out}`);
}

main().catch((err) => {
    console.error(`Music Triage failed: ${err.message}`);
    process.exit(1);
});
