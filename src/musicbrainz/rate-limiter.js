/**
 * Rate Limiter for MusicBrainz & Cover Art Archive APIs.
 * Enforces max requests-per-second with token-bucket algorithm and
 * automatic backoff on 429/503 HTTP responses.
 */

const BUSY_TRIES = 10;

class RateLimiter {
    constructor(requestsPerSecond = 1) {
        this.rps = Math.max(0.1, requestsPerSecond);
        this.intervalMs = Math.max(20, Math.floor(1000 / this.rps));
        this.queue = [];
        this.running = false;
        this.lastRequestTime = 0;
        this.backoffUntil = 0;
    }

    async schedule(fn) {
        return new Promise((resolve, reject) => {
            this.queue.push({ fn, resolve, reject, attempts: 0 });
            this._processNext();
        });
    }

    async _processNext() {
        if (this.running || this.queue.length === 0) return;
        this.running = true;

        while (this.queue.length > 0) {
            const now = Date.now();
            if (now < this.backoffUntil) {
                const sleepMs = this.backoffUntil - now;
                await new Promise(r => setTimeout(r, sleepMs));
            }

            const elapsed = Date.now() - this.lastRequestTime;
            if (elapsed < this.intervalMs) {
                await new Promise(r => setTimeout(r, this.intervalMs - elapsed));
            }

            const task = this.queue.shift();
            if (!task) break;

            this.lastRequestTime = Date.now();
            try {
                const result = await task.fn();
                task.resolve(result);
            } catch (err) {
                const status = err.status || (err.response && err.response.status);
                // MusicBrainz public API strict 1 req/s throttling (503 Service Unavailable or 429)
                // "global" and "search": its servers are busy for everybody, not our pace (Wed, 30 Dec 2026: two
                // requests in three). It takes one again after the second or so it names, so that is the wait, a little
                // longer after every third refusal; our own excess waits longer from the start.
                const busy = ['global', 'search'].includes(String(err.headers?.['x-ratelimit-zone'] || '').toLowerCase());
                if ((status === 503 || status === 429) && task.attempts < (busy ? BUSY_TRIES : 5)) {
                    task.attempts++;
                    const named = parseInt(err.headers?.['retry-after'], 10);
                    const retryAfterSec = busy ? Math.max(1.1, named || 0) * (1 + Math.floor((task.attempts - 1) / 3)) : Math.max(2.5, named || (2 * task.attempts));
                    this.intervalMs = Math.max(this.intervalMs, 1100);
                    this.backoffUntil = Date.now() + (retryAfterSec * 1000);
                    this.queue.unshift(task); // Re-queue at head
                } else {
                    task.reject(err);
                }
            }
        }

        this.running = false;
    }
}

module.exports = { RateLimiter };
