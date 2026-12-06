# Plan: the web app, redesigned for phones and tablets (Sun 06 Dec 2026)

Phase 8 of docs/PLAN-20261205-CATALOG-MATCHING.md. The operator: a straight redesign rather than a catch-up of
`src/public` (2,332 lines of app.js, 2,475 of CSS, built before the desktop app), so phones and tablets can use
everything the desktop does.

## Decisions (operator, Sun 06 Dec 2026)

- **Scope: everything.** Listening (library, search with the full grammar, player, queue, lyrics, playlists, plays),
  discovery (Listen Now, For You, Discover, New Releases), Search & Download, Requests, Downloads, Catalog Matching.
- **Plain JS, no build step**, like the desktop renderer.
- **Offline mode stays**: songs saved on the device, playable without the PC.
- **The desktop's look, laid out for touch.**

## Approach: one renderer for both

The desktop renderer (`desktop/renderer`, ~5,600 lines) already does everything above, already streams songs that
are not on its disk (`item.src`), and talks to vault-music through `api()`. What ties it to Electron is one bridge,
`window.vm` (19 calls in `desktop/preload.js`). Each call is a thin wrapper over something on the PC:

| `window.vm` call | Today (Electron main process) | In the browser |
|---|---|---|
| `loadLibrary` | `/api/v1/tracks` + vault-raggae metadata, merged | `GET /api/v1/library` (the same merge, server-side; covers as URLs) |
| `listening`, `recordPlay`, `recordSkip` | song sidecars | `POST /api/v1/library/listening`, `POST /api/v1/library/plays` |
| `songInfo`, `setPlayback` | file stat + sidecar | `GET /api/v1/library/info`, `PUT /api/v1/library/playback` |
| `getSettings`, `saveSettings` | settings file on that machine | per-device prefs in localStorage; shared ones on the server (below) |
| `addHistory` | history store | `POST /api/v1/history` (exists) |
| `pickImage(Data)` | file dialog | `<input type="file">` |
| `showInFolder`, window controls, thumbar, global keys | Electron | hidden; the Media Session API (lock screen, headset buttons) instead |

So the redesign is: **move those calls into server routes, add a browser shim (`vm-web.js`) that implements
`window.vm` over them, serve `desktop/renderer` from vault-music, and give it a touch layout.** The old `src/public`
goes away at the end instead of being accommodated. Every feature then exists once, and the desktop and the phone
cannot drift apart again.

Proposed (to confirm): **favorites, playlists and search macros move to the server** (`GET/PUT
/api/v1/settings/shared`), so a song starred on the phone is starred on every desktop too. Layout prefs, volume and
the like stay per device.

## Layout

- **Phone (< 768 px):** bottom tab bar (Listen, Library, Search, Requests, More); a mini player above it; Now Playing
  full screen (swipe down to close), its queue and lyrics as swipe-up sheets; the sidebar's other views under More.
- **Tablet (768–1100 px):** the desktop layout with a collapsible sidebar and the right panel as an overlay.
- **Touch:** 44 px targets, long press opens the menus that right click opens, no hover-only controls, safe-area
  insets, the song tables become two-line rows (title / artist · album) with the columns as a sort menu.
- Management views (Requests, Downloads, Catalog Matching): tables become cards; the live job log keeps its
  server-sent events.

## Steps (one PR each)

1. **Server routes** for the bridge (table above) with tests; the desktop keeps its own bridge for now.
2. **The shim and serving the renderer:** `vm-web.js`, vault-music serves `desktop/renderer` at `/app` (the old app
   stays at `/` until step 5); Electron-only controls hidden; Media Session.
3. **Phone and tablet layout:** the breakpoints, bottom tabs, mini player, Now Playing, sheets, long press, list rows.
4. **PWA and offline:** manifest, service worker (shell cache), `offline-db.js` carried over (songs saved as blobs in
   IndexedDB), the Offline view, playing offline songs when the PC is unreachable.
5. **Switch over:** `/` serves the new app, `src/public`'s old app is removed, docs updated.

## Status

- **Step 1 (Sun 06 Dec 2026, vault-music 1.24.0, desktop 0.19.1):** `/api/v1/app/*` (src/routes/app.js) with tests.
  The desktop's plays / Song Info / playback code moved to desktop/src/song-store.js and its library merge to
  `mergeLibrary`, both shared with the routes. Shared settings as proposed (operator: "sounds great").
- **Step 2 (Sun 06 Dec 2026, vault-music 1.25.0, desktop 0.20.0):** /app/ serves the renderer with js/vm-web.js; the
  history event shared (js/history-event.js); items carry `sidecar`. Checked in a browser on a test server: the
  library loads, favorites go to the server and columns stay in the browser, plays reach the sidecar, history is sent
  anonymized, "Show in Explorer" is gone. The desktop app reads the shared settings since desktop 0.21.0 (below).
- **Step 3 (Sun 06 Dec 2026, vault-music 1.26.0):** touch.css + js/touch.js (the web app only). Checked in the browser
  pane at 375x812 and 768x1024 on a test server: tabs, drawer, mini player, Now Playing, queue sheet closed by a tap
  outside it, two-line songs, a tap plays, a long press opens the song menu, the tablet's icon sidebar. Not checked on
  a real phone yet. Left for later: the management views (Requests, Downloads, Catalog Matching) as cards; their
  tables scroll sideways on a phone for now.
- **Step 4 (Sun 06 Dec 2026, vault-music 1.27.0):** manifest, service worker (js/sw-app.js), saving songs from the song
  and playlist menus, "On this device". Checked in the browser pane on a test server: the worker installs and keeps
  the app's 23 files; three songs saved; a saved song answers byte ranges (206, 416 past the end); with the server
  stopped, the app loads, lists the library with only the saved songs playable, and plays one. Not checked on a real
  iPhone yet (Safari keeps saved songs reliably only for an app added to the home screen).
- **Cards and albums (Sun 06 Dec 2026, vault-music 1.28.0):** the management tables (Requests, Downloads, Catalog
  Matching, Search & Download) show as cards on a phone, each value under its column's name; albums, artists and a
  selection of songs can be saved on the device from their menus. Checked in the browser pane at 375x812: three
  requests as cards with their Cancel button, an album's 14 songs saved from its card's menu.
- **Shared settings in the desktop app (desktop 0.21.0):** desktop/src/shared-settings.js; the server's value wins, a
  key it lacks is sent up from the PC, settings.json keeps a copy for when the server is out of reach. Tested against
  the real route (tests/shared_settings_test.js); the desktop app itself is not rebuilt or tried yet.
- Found on the way (PR #56, 1.23.1): offline saving never worked in the old web app (`window.VaultOfflineDB` was never
  set, the service worker never registered). Step 4 keeps that store; Safari keeps saved songs reliably only when the
  app is on the home screen.

- **Step 5 (Sun 06 Dec 2026, vault-music 1.29.0, desktop 0.21.0):** the switch-over. `/` and any other page outside
  the API, /docs and /app send to `/app/` (302); src/public keeps only the icons (favicons, apple-touch-icon,
  icon-192/512); `/sw.js` is now a worker that deletes the old UI's `vault-music-shell-*` cache, unregisters itself and
  reloads its pages onto /app/ (the web app's caches and the songs saved in IndexedDB stay). The search grammar lives
  only in desktop/renderer/js/search-query.js now. The page's `<!-- vX -->` is the server's version. Checked in the
  browser pane: `/` opens the app; an old-style worker registered at `/` removed itself and its cache, the 14 saved
  songs stayed.

Steps 1 and 2 bring no visible change on a phone yet (the desktop layout in a browser); step 3 is where it becomes
usable there.
