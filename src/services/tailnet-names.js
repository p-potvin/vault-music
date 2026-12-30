/**
 * The name of a tailnet device by its address, as Tailscale on this PC lists it (`tailscale status --json`). The name is the
 * one in the admin console (MagicDNS), not what the device calls itself: a phone reports "localhost".
 *
 * `know(address)` reads the list when the address is new; `nameOf` answers from what was read, at once. Without Tailscale
 * nothing is known and `nameOf` is null.
 */
const { execFile } = require('child_process');
const config = require('../config');

const KEEP_MS = 5 * 60 * 1000;             // a device renamed in the console is seen after this
const AGAIN_MS = 30 * 1000;                // an address Tailscale does not list, or no answer: not asked at every request

const status = () => new Promise((resolve, reject) => {
    execFile(config.TAILSCALE_PATH, ['status', '--json'], { timeout: 5000, windowsHide: true, maxBuffer: 16 * 1024 * 1024 },
        (err, out) => { if (err) return reject(err); try { return resolve(JSON.parse(out)); } catch (e) { return reject(e); } });
});

class TailnetNames {
    constructor({ read = status, now = Date.now } = {}) {
        Object.assign(this, { read, now, names: new Map(), at: -Infinity, reading: null });
    }

    nameOf(address) { return this.names.get(address) || null; }

    async know(address) {
        const age = this.now() - this.at;
        if (this.names.has(address)) { if (age > KEEP_MS) this._read(); return; }
        if (this.reading || age > AGAIN_MS) await this._read();
    }

    _read() {
        if (!this.reading) {
            this.reading = this.read().then((s) => {
                const names = new Map();
                for (const d of [s.Self, ...Object.values(s.Peer || {})].filter(Boolean)) {
                    const name = String(d.DNSName || '').split('.')[0].toLowerCase();
                    if (name) for (const ip of d.TailscaleIPs || []) names.set(ip, name);
                }
                if (names.size) this.names = names;
            }).catch((err) => { console.warn(`[tailnet] names not read: ${err.message}`); })
                .finally(() => { this.at = this.now(); this.reading = null; });
        }
        return this.reading;
    }
}

module.exports = { TailnetNames };
