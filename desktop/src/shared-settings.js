/**
 * The settings the desktop app shares with the web app (docs/PLAN-20261206-WEB-REDESIGN.md): favorites, playlist
 * covers, pinned playlists, search macros… live on the server (GET / PUT /api/v1/app/settings, vault-music's
 * data/shared-settings.json); the rest (columns, sidebar, window) stays in this PC's settings.json.
 *
 * settings.json keeps a copy of the shared ones too, so the app starts with them when the server is out of reach.
 * The server's value wins; a shared key the server does not have yet is sent up from this PC (the first run after
 * the update hands the desktop's favorites to the web app).
 */
// src/routes/app.js SHARED_KEYS (tests/shared_settings_test.js checks they agree)
const SHARED_KEYS = ['favorites', 'appleFavoritesImported', 'playlistCovers', 'pinnedPlaylists', 'searchMacros', 'notForMePrompt'];

function sharedOf(settings) {
    const out = {};
    for (const k of SHARED_KEYS) if (settings && settings[k] !== undefined) out[k] = settings[k];
    return out;
}

function createSharedSettings({ serverUrl, fetchFn = fetch, timeout = 4000 }) {
    let known = null;      // the server's shared settings as last seen (null: never reached)
    const url = () => `${serverUrl()}/api/v1/app/settings`;

    async function put(body) {
        const r = await fetchFn(url(), {
            method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeout),
        });
        if (!r.ok) throw new Error(`the server answered ${r.status}`);
        known = await r.json();
        return known;
    }

    /** The local settings with the server's shared ones over them (the local copy as it is when out of reach). */
    async function merge(local) {
        let server;
        try {
            const r = await fetchFn(url(), { signal: AbortSignal.timeout(timeout) });
            if (!r.ok) throw new Error(`the server answered ${r.status}`);
            server = await r.json();
            known = server;
        } catch (err) {
            console.warn('[settings] shared settings out of reach:', err.message);
            return { ...local };
        }
        const missing = {};
        for (const [k, v] of Object.entries(sharedOf(local))) if (!(k in server)) missing[k] = v;
        if (Object.keys(missing).length) {
            try { server = await put(missing); } catch (err) { console.warn('[settings] could not send', Object.keys(missing).join(', '), ':', err.message); }
        }
        return { ...local, ...sharedOf(server) };
    }

    /** Sends the shared keys that changed (null for one removed); false when the server is out of reach. */
    async function save(settings) {
        if (!known) return false;          // never reached: the next merge sends what the server lacks
        const next = sharedOf(settings);
        const body = {};
        for (const k of SHARED_KEYS) {
            if (k in next) { if (JSON.stringify(next[k]) !== JSON.stringify(known[k])) body[k] = next[k]; }
            else if (k in known) body[k] = null;
        }
        if (!Object.keys(body).length) return true;
        try { await put(body); return true; } catch (err) { console.warn('[settings] shared settings not saved:', err.message); return false; }
    }

    return { merge, save };
}

module.exports = { createSharedSettings, sharedOf, SHARED_KEYS };
