const zlib = require('zlib');
const { promisify } = require('util');

/**
 * JSON answers over 16 KB compressed (Sat 26 Dec 2026): nothing did, neither this server nor the proxy in front, and
 * the song list, the Apple Music playlists and plays were 15 MB of plain text at every start of the app. Streams and
 * files are not JSON answers and are left alone.
 */
const MIN = 16 * 1024;
const brotli = promisify(zlib.brotliCompress);
const gzip = promisify(zlib.gzip);

function compactJson(req, res, next) {
    const plain = res.json.bind(res);
    res.json = (body) => {
        // browsers name gzip first; brotli makes the song list a third smaller
        const how = req.acceptsEncodings('br') || req.acceptsEncodings('gzip');
        if (!how || req.method === 'HEAD') return plain(body);
        const text = JSON.stringify(body);
        if (text === undefined || text.length < MIN) return plain(body);
        const raw = Buffer.from(text);
        const run = how === 'br'
            ? brotli(raw, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: raw.length } })
            : gzip(raw);
        run.then((packed) => {
            if (res.headersSent || res.destroyed) return;
            res.set({ 'Content-Type': 'application/json; charset=utf-8', 'Content-Encoding': how });
            res.vary('Accept-Encoding');
            res.send(packed);
        }).catch(() => { if (!res.headersSent && !res.destroyed) plain(body); });
        return res;
    };
    next();
}

module.exports = { compactJson };
