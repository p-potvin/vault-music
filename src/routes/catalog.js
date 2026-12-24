const express = require('express');
const { tailnetOnly } = require('../middleware/tailnet-only');

/**
 * Catalog Matching (docs/PLAN-20261205-CATALOG-MATCHING.md, phase 1): the desktop app's buttons start a job
 * (services/catalog-jobs.js) and follow it as server-sent events.
 *
 *   GET  /catalog/jobs              the job types, the current (or last) job without its rows, and `imports`: the songs
 *                                   of finished downloads still being matched by themselves (import-queue.js)
 *   POST /catalog/jobs {type, paths?, trackIds?}  start one (409 while another runs)
 *   POST /catalog/jobs/cancel       stop the running job after the song (album) in hand
 *   GET  /catalog/jobs/events       SSE: `rows` (the job's rows so far, once), then `row`, `totals`, `active`, `end`
 */
function createCatalogRouter(jobs, { imports = null } = {}) {
    const router = express.Router();

    router.get('/catalog/jobs', tailnetOnly, (req, res) => {
        const types = Object.fromEntries(Object.entries(jobs.constructor.types).map(([k, v]) => [k, v.label]));
        res.json({ types, job: jobs.summary(), imports: imports ? imports.status() : null });
    });

    router.post('/catalog/jobs', tailnetOnly, (req, res) => {
        const { type, paths, trackIds } = req.body || {};
        try {
            res.json({ job: jobs.start(String(type || ''), {
                paths: Array.isArray(paths) ? paths : [], trackIds: Array.isArray(trackIds) ? trackIds.map(String) : [],
            }) });
        } catch (err) {
            res.status(err.status || 500).json({ error: err.message, job: jobs.summary() });
        }
    });

    router.post('/catalog/jobs/cancel', tailnetOnly, (req, res) => res.json({ cancelled: jobs.cancel(), job: jobs.summary() }));

    router.get('/catalog/jobs/events', tailnetOnly, (req, res) => {
        res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
        res.flushHeaders();
        const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
        send('job', jobs.summary());
        if (jobs.job) send('rows', jobs.job.rows);
        const onRow = (row) => send('row', row);
        const onTotals = (t) => send('totals', t);
        const onEnd = (j) => send('end', j);
        const onActive = (a) => send('active', a);
        jobs.on('active', onActive);
        jobs.on('row', onRow);
        jobs.on('totals', onTotals);
        jobs.on('end', onEnd);
        const ping = setInterval(() => res.write(': ping\n\n'), 20000);
        req.on('close', () => {
            clearInterval(ping);
            jobs.off('row', onRow);
            jobs.off('totals', onTotals);
            jobs.off('end', onEnd);
            jobs.off('active', onActive);
        });
    });

    return router;
}

module.exports = { createCatalogRouter };
