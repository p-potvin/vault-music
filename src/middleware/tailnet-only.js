/**
 * Lets through only callers on this PC or the tailnet (Tailscale's 100.64.0.0/10, fd7a:115c:a1e0::/48).
 *
 * music.vaultwares.ca is public: greencloud's nginx reaches this server over the tailnet, so its own address is a
 * tailnet one. A request that carries X-Forwarded-For / X-Real-IP came through a proxy and is judged by the client
 * address the proxy reports instead (first hop), so a public visitor is refused even though nginx is on the tailnet.
 */

function normalise(ip) {
    const v = String(ip || '').trim();
    return v.startsWith('::ffff:') ? v.slice(7) : v;
}

function isTrusted(ip) {
    const v = normalise(ip).toLowerCase();
    if (v === '127.0.0.1' || v === '::1' || v === 'localhost') return true;
    const m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(v);
    if (m) {
        const [a, b] = [Number(m[1]), Number(m[2])];
        return a === 127 || (a === 100 && b >= 64 && b <= 127);
    }
    return v.startsWith('fd7a:115c:a1e0:');
}

/** The address a request is judged by: the proxy-reported client when forwarded, else the socket peer. A peer that is not
 *  on the tailnet itself (the home network) is no proxy of ours: what it reports is not believed. */
function callerAddress(req) {
    const peer = normalise(req.socket && req.socket.remoteAddress);
    if (peer && !isTrusted(peer)) return peer;
    const forwarded = req.headers['x-forwarded-for'];
    if (forwarded) return normalise(String(forwarded).split(',')[0]);
    if (req.headers['x-real-ip']) return normalise(req.headers['x-real-ip']);
    return peer;
}

function tailnetOnly(req, res, next) {
    const ip = callerAddress(req);
    if (isTrusted(ip)) return next();
    res.status(403).json({ error: 'Only callers on this PC or the tailnet may use this endpoint', caller: ip });
}

module.exports = { tailnetOnly, isTrusted, callerAddress };
