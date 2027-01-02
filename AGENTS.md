# vault-music — agent notes

Local music server: Express API + static frontend on port 8733, fronted by
greencloud nginx at `https://music.vaultwares.ca` and the tailnet at
`100.71.101.21:8733`.

## Commands

- Run tests: `npm test` (runs `tests/run_tests.js`, all suites).
- Single suite: `node tests/<suite>_test.js`.
- Tests need ffmpeg / ffprobe on PATH and nothing else (no G:\Music, no gateway). The Apple Music suite reads the
  machine's own Apple Music library (`APPLE_MUSIC_SOURCE_DIR`) for its snapshot, playlist and gap tests and skips
  them when there is none. A suite that loads the whole server and indexes its own files calls
  `require('./helpers/fixture-library')(files)` first (the call sets local mode and its own folder; requiring it
  alone does nothing); a router or service built in a test passes `remote: false` when it is about the local / relay path. Without that,
  a machine with no local library puts the server in remote mode and the test indexes nothing.
- Start/stop the service: the **VaultMusic runnable** (id 35) in vault-runnables (Runnables window, Ctrl+Alt+L,
  or the runner API on `127.0.0.1:8760`). Since Sun 29 Nov 2026 every VaultWares server and job on Clopeux-Desktop
  runs as a runnable; the old Windows tasks were imported and left disabled on purpose. `service/start.ps1`,
  `stop.ps1`, `restart.ps1` (after a pull) and `status.ps1` drive the runnable by its id, never its name (names can be
  edited); another id with `-Id` or `$env:VAULT_MUSIC_RUNNABLE_ID` (1.36.1). The scripts that
  registered the old Windows tasks are gone (1.43.0): don't re-enable or re-register the tasks.

## Service layout

- `VaultMusic` runnable → `service/start-service.ps1`, which also launches the dedicated qBittorrent instance
  before starting the API.
- `VaultStreaming-qBittorrent` (runnable 37) → isolated qBittorrent profile
  `%LOCALAPPDATA%\qBittorrent_VaultStreaming` (the one holding the music torrents), WebUI on **8082**;
  `service/start-qbittorrent.ps1` starts the same profile when it is not running. A stale profile under
  `%APPDATA%\qBittorrent_VaultStreaming` was started from there until Wed 02 Dec 2026: started first at login, it
  took 8082 and the real instance's WebUI failed to bind. The user's own qBittorrent runs separately on **8081** —
  never target 8081 from app code.
- `VaultMusic-AppleMusicRefresh` (imported as a runnable with the other old tasks) →
  `service/refresh-apple-music-snapshot.ps1`, daily at 11:00 with a 30 minute cap.

## Integrations

- **Jackett** on `127.0.0.1:9117`. The `music` tag (set per indexer in
  `C:\ProgramData\Jackett\Indexers\*.json`, `tags` config entry) selects the
  music indexers. Jackett's HTTP API does **not** expose tags, so the tag is
  resolved by reading those config files.
- Querying `/api/v2.0/indexers/all/results` is slow (tens of seconds) because it
  sweeps every configured indexer. Query the tagged indexers individually
  instead — they answer in milliseconds.
- **Lidarr** on the OVH media stack (`100.67.25.118:8686`).

## Requests, finished downloads, compression

- `POST /api/v1/requests` (`kind` album / track / artist) is grabbed without review, one at a time
  (`src/services/request-service.js`); loopback and tailnet callers only (`src/middleware/tailnet-only.js`).
  Torrents are tagged `vmreq-<id>` (and `vmreq-<id>-<n>` each); queue in `data/requests.json`. The two best releases
  race: the first to finish is imported, the other deleted with its files. One without metadata after 15 min is
  replaced by the next ranked release while spares are left; spares live in memory only (a restart loses them), and
  with none left the request waits and fails 6 h after its releases were added. No size cap (qBittorrent checks free
  space). When every release failed to be added (qBittorrent unreachable), the request is `waiting`; the poll
  searches it again once qBittorrent answers, and fails it after 3 tries.
- A track request's torrent is added running with `stopCondition=MetadataReceived` (never added stopped: a stopped
  magnet never fetches its metadata), trimmed to the files named after the title, then started; a file list that
  takes longer than 20 s is trimmed by the poll (`entry.trim`). The poll also adopts a track torrent never trimmed
  (no `kept`: added stopped by an older version, or a restart cut the wait): started if stopped without metadata,
  then trimmed.
- What is imported: a track request's files named after the title (the others were set to "do not download", so
  they never reach the disk), an album request's folder when the torrent holds several (a discography), else the
  whole torrent (no file / folder matches, one folder, artist requests, torrents no request added). The completed
  songs not imported are posted as `extras` to vault-raggae's `/v1/songs/ingest` (CLaMP 3, `songs_extra`) by the live
  server only (song vectors are off when `server.js` is not the main module). They leave with the torrent at cleanup,
  which first waits for them to be embedded (vault-raggae `POST /v1/songs/embedded`), posts the missing ones again
  once a day, and gives up 4 days after completion (the daily song backfill reads library files only).
- Track lengths come from the files (ffprobe), cached in `data/durations.json`; a finished probe pass bumps
  `/health`'s `library.lastScan`, which the desktop app polls (45 s) to reload.
- The 8082 qBittorrent saves to `G:\Music\.downloads` (temp `.incomplete`); dot folders are not part of the
  library. When a torrent finishes it runs `service/on-torrent-finished.ps1` (set by `service/enable-finish-hook.ps1`).
  Only category `music` is touched: the instance is shared with vault-streaming. The torrent keeps seeding; its audio
  is imported into `G:\Music\<album artist>\<album>\` (AAC 128k when that saves space, copied otherwise; the source
  is only read), tagged, rescanned, and the torrent is tagged `vm-imported`. Once it reaches its share limits
  (ratio 2 / 24 h) it is deleted with its files (`DELETE_AFTER_SEEDING`, checked every 10 min).
- Library-wide: `node scripts/compress-library.js` (dry run) / `--apply`.
- The service runs from this checkout, so switching branches changes what the live service runs on restart.
- Every finished import (poll and hook alike) is one JSON line in `data/finish-outcomes.jsonl` (live server only). The
  hook's own log (`data/torrent-finished.log`) misses the poll's imports: the hook's call then says "already being
  handled". The record is best-effort: a failed append is dropped (it never fails the import), so a missing line is
  a strong hint, not proof, that a winner was never imported.

## Music Triage (docs/PLAN-20261203-PIPELINE-TRIAGE.md, Sat 05 Dec 2026)

- `node scripts/triage.js` (dry run) / `--apply` (does it) / `--quiet` / `--no-covers` (skip Part 4). The "Music
  Triage" runnable (vault-runnables 76, daily 07:45) runs `service/run-triage.ps1`, **dry** until the operator says go;
  then add `-Apply` to the runnable's arguments. A run with a failed action exits 3 (the runnable shows it failed).
- Writes `data/triage/<YYYY-MM-DD>.json`: counts per kind, kinds grown two days in a row (needs the reports of both
  previous calendar days; a gap flags nothing), recyclable GB, findings with their action (`result` / `error` after
  `--apply`). Part 4's ffprobe answers are cached in `data/triage/art-cache.json` (by size and mtime): the first run
  probes every library song (~4 min for 5,000), later runs only changed files.
- Classification: `src/services/triage-service.js` (pure), covers: `src/services/cover-service.js`, actions:
  `src/services/triage-actions.js` (tests: `tests/triage_test.js`).
- Part 1: `lost-race` (deleted with files), `unclaimed` / `winner-not-imported` / `hand-added` (finish hook again;
  operator: torrents added by other means are picked up), `no-audio` (request: release deleted, kept out of the next
  search via `r.excluded`, request queued again; no request: reported), `stalled-request` (48 h, nothing moving:
  failed), `winner-gone` (queued again; only once `finish-outcomes.jsonl` covers it, best-effort: check the library),
  `winner-gone-unknown` / `fresh` (reported). Request changes go through `POST /api/v1/requests/:id/triage`
  `{action: fail|requeue|reject, reason, hash}`, never by writing `requests.json` (the server owns it).
- Part 2: `orphan` / `orphan-parts` (recycle bin, operator), `empty-folder` (removed), `orphan-too-new` (reported).
  Ownership counts every category's torrents (the instance is shared with vault-streaming).
- Part 3: `extras-not-embedded` (posted again to `/v1/songs/ingest`), `extras-unknown`, `ingest-failure` (vault-raggae
  `GET /v1/songs/failures`, reported), and counts `songs-not-embedded` / `lyrics-unchecked` from `GET /v1/songs/backlog`
  (library files only; flagged when growing two days in a row). `cleanup()` itself keeps an imported torrent until its extras are embedded
  (`POST /v1/songs/embedded`), posts the missing ones again once a day, and deletes it anyway 4 days after completion.
- Part 4 (operator: embedded **and** `cover.jpg`): `cover-not-embedded` (folder picture embedded, audio copied),
  `cover-kept` (vault-raggae's kept cover, `?fetch=false`, written as `cover.jpg`, embedded), `cover-file-missing`
  (embedded picture written out as `cover.jpg`), `cover-miss` (no kept cover: Music Drop's covers step asks CAA),
  `cover-no-release`, `cover-mixed-folder` ("Unknown Album": several albums, one picture would be wrong) reported.
  Ogg / Opus / WAV never get one.
- Part 6 (operator, Sat 05 Dec 2026: imported songs checked against MusicBrainz; `--no-tags` skips it):
  `src/services/tag-check-service.js` compares each album.json track's file (ffprobe title / artist tags, duration)
  with its `recordingMbid` in vault-raggae's MusicBrainz store (`POST /v1/sql/musicbrainz`, 200 MBIDs a read).
  `tag-mismatch` (titles differ once folded, unless one only adds a version suffix such as "(Remastered 2011)"; neither
  artist credit holds the other's first name; duration more than 5 s apart) and `tag-recording-unknown` (MBID
  merged or removed) are reported only. Cached in `data/triage/tag-cache.json` (files by size and mtime, recordings by
  MBID); when a MusicBrainz read the run needs fails, `inputs.tagCheck` says "not checked" and the run goes on (all
  recordings cached: no read, checked as usual). First run on the PC (Sat 05 Dec
  2026): 4,906 songs in 3.5 min (1 s cached), 735 mismatches (406 duration only), 18 unknown recordings.

## Remote library (another tailnet device, Fri 04 Dec 2026)

- `config.LIBRARY_MODE`: `remote` when no music folder here holds a song and `RAGGAE_URL` is not loopback (the
  laptop: `RAGGAE_URL=http://100.71.101.21:8750`); `MUSIC_LIBRARY=local|remote` overrides. The tests run with
  `local` (`tests/run_tests.js`).
- Remote: the library is Clopeux-Desktop's songs from vault-raggae `GET /v1/music/tracks` (id = `vw_id`, dot folders
  left out); `/api/v1/stream/:id`, `/download/:id` and `/art/:albumId` relay vault-raggae's `/v1/music/stream/{vw_id}`
  (byte ranges) and `/v1/music/art/{vw_id}`. Only reads reach the PC: history is kept here
  (`data/history-local.jsonl`), taste pages and Not for me are empty, tag edits and matching answer 409. Playlists
  and profiles were already per device. vault-raggae refuses history / taste / tags-refresh writes from off the PC.

## Desktop app (desktop/)

- Frameless window: the player is at the top and is the title bar (window buttons through IPC `window:*`); the
  visualizer draws behind it. Fonts Manrope / SUSE Mono and the vaultsqware icons (`desktop/renderer/js/icons.js`, generated
  from vaultwares-themes' `vaultsqware/icons/build.py` sprite) are packaged locally.
- Song Info (`desktop/renderer/js/songinfo.js`): Details edits are written into the file's tags by `PUT /api/v1/tracks/:id/tags`
  (`src/services/tag-editor.js`, ffmpeg stream copy, mtime kept), then vault-raggae re-reads them
  (`/v1/music/tracks/refresh`). Options (start / stop at, skip when shuffling, volume adjust) live in the song's sidecar
  under `playback` (desktop `music:set-playback`), applied by the player.
- The queue (Play Next / Play Later) is the player's (`Player`), shown by `desktop/renderer/js/queue.js`.
- Lyrics panel (`desktop/renderer/js/lyrics.js`, the player's lyrics button; one right sidebar at a time with the queue):
  vault-raggae's synced LRCLIB lyrics by `vw_id` (`/api/v1/lyrics/:vwId`), else the file's lyrics (LRC stamps
  honoured), else plain; the sung line is lit and followed, a click seeks.
- Track lists: a fixed `meter` column between # and the cover holds the playing row's level meter (five strips, the
  player's analyser read in dB, `tracks.js`).

## Catalog Matching (docs/PLAN-20261205-CATALOG-MATCHING.md, phase 1, Sun 06 Dec 2026)

- The desktop app's **Catalog Matching** tab (was MusicBrainz; Tools) starts jobs on the server
  (`src/services/catalog-jobs.js`, routes `src/routes/catalog.js`, tailnet only): `POST /api/v1/catalog/jobs {type,
  paths?, trackIds?}`, `POST /api/v1/catalog/jobs/cancel`, `GET /api/v1/catalog/jobs` (types, current job),
  `GET /api/v1/catalog/jobs/events` (server-sent events: `job`, `rows` once, then `row`, `totals`, `end`). One job at a
  time, over every library song on this PC (the library scan's scope).
- Jobs: `tag-new` (Tag New Songs: no `pipeline.matched` or a failed one; entry, cover, lyrics), `retag` (every song,
  album.json links ignored, confirmed in the UI), `tag` (songs given: the song menu's "Match with MusicBrainz"),
  `lyrics` (none yet, or missing / plain / untagged / failed and older than 30 days; synced and instrumental stay),
  `covers` (album folders whose cover is not ok), `compress` (Compress Songs, moved from Downloads; confirmed),
  `embed` (Embed Songs: `/v1/songs/embedded`, the missing ones posted to `/v1/songs/ingest`, recorded `queued` until
  a later press finds them embedded).
- Each step's result is the song sidecar's `pipeline` block (`src/services/pipeline-record.js`; the key is owned in
  `desktop/src/sidecar-record.js`): `matched {source: linked | local | api, mbid, error}`, `cover {ok, source: local |
  embedded | gateway | caa, error}`, `lyrics {status, source: local | api | none | kept, error}` (vault-raggae 0.53.0
  `POST /v1/music/lyrics/check`), `compressed {action, codec, kbps, reason, before, after, error}`, `embedded {model,
  queued, error}`. API calls counted: MusicBrainz requests (`MusicBrainzClient.requests`), LRCLIB answers, Cover Art
  Archive fetches.
- Folders are worked on 3 at a time (`FOLDERS_AT_ONCE`): a song the local MusicBrainz copy cannot settle asks
  musicbrainz.org at one request a second (3.5-5 s a song, measured Sun 06 Dec 2026; local lookups 0.1-0.3 s), and a
  folder's rows come once its cover and lyrics are known, so one such folder (SlipKnot *Vol. 3*: 22 songs, ~90 s) held
  the log back. The `active` event says what each folder in hand waits on ("Working on:" in the tab).
- A row's `issues` (`not found`, `no cover`, `no lyrics`) are counted apart from failures (`notFound`, `noCover`,
  `noLyrics`); "problems only" shows failures and issues. API calls are split: `musicbrainz` (musicbrainz.org
  requests), `lrclib` (lookups LRCLIB answered), `covers` (cover downloads, through vault-raggae's kept covers).
- The installer: `npm run desktop:dist` (root) or `npm run dist` in `desktop/`; it is written to
  `desktop/dist/Vault-Music-Setup-<version>.exe`, signed as "VaultWares". Each build takes the next third number
  (`desktop/package.json` is not rewritten) and removes the installers before it: `desktop/scripts/build-installer.cjs`,
  the same file in every VaultWares Electron app.
- The album folder writing (cover, album.nfo / artist.nfo, album.json) is `MetadataService.writeAlbum`, shared with
  `populateLibrary` (`POST /api/v1/metadata/populate`, kept for the web UI and the post-download tagging).

- **Imports are matched by themselves** (1.45.0, Thu 24 Dec 2026; `src/services/import-queue.js`): the finish hook hands
  every import's songs (extras and loose ones too) to a queue in `data/import-queue.json`: catalog entry and cover,
  lyrics, CLaMP 3, one folder at a time, behind any job of the tab. An import no longer waits for musicbrainz.org, and
  one client asks it for everything (1 request a second in all). A song vault-raggae's media index has not seen yet is
  asked about again after 5 min, 15 min, 1 h, 4 h, 12 h, 24 h. Only imports: songs from before stay the buttons'.
  `GET /api/v1/catalog/jobs` says what waits (`imports`).
- A gateway request that gets no answer is sent again (2, 8, 30 s). Embed Songs then splits its 200 songs down to the one
  that fails; with the gateway gone the job stops and marks nothing failed.
- Searches by meaning run one at a time per model (`src/services/one-at-a-time.js`): the gateway finishes one even when
  its caller has left.

## Clean up torrents and Requests (docs/PLAN-20261205-CATALOG-MATCHING.md, phases 2-3, Sun 06 Dec 2026)

- `POST /api/v1/downloads/cleanup {dryRun}` (tailnet only; `src/services/torrent-cleanup.js`). A dry run (the default)
  only lists; `{dryRun: false}` does it. Category `music` only (qBittorrent is shared with vault-streaming). One run
  at a time (409).
  - **finished:** a music torrent at 100 % is imported through `FinishService.finish` when it lacks `vm-imported`, then
    removed from qBittorrent keeping its files. This includes torrents added by hand (no request): the plan
    removes every finished one, and their files stay. One that lost its race is handed to `claimFinished`, which
    *attempts* to remove it with its files: a removal qBittorrent refuses is not reported, so the next preview
    lists it again. An import with errors stays in qBittorrent.
  - **incomplete:** entries of `G:\Music\.incomplete` no torrent owns, whose audio all reads (ffprobe gives a
    duration), go through `FinishService.importLoose` (the same pipeline, recorded with `loose: true`). An entry already
    in `finish-outcomes.jsonl` without errors is never imported twice. Since 1.30.0, an unclaimed entry untouched for
    an hour is deleted when it is partial (a file that does not read), already imported, or holds no audio (covers
    only), and deleted after a clean import. An entry holding only song sidecars (`<song>.<ext>.json`) whose song is
    gone is also deleted (operator, Sun 06 Dec 2026: the hourly scan writes a new sidecar for a song that has none).
    An entry a torrent claims follows its torrent's state (see 1.30.0 below).
  - `parts` (body, a list) limits a run to some of finished / incomplete / stuck (left out: all three; an empty list
    or one naming no part is refused with 400 and does nothing in `run`, never read as "all"); the Downloads tab has a tick per
    part, stuck unticked by default (the operator waits for the request-origin phase before retrying stuck albums),
    and Apply does exactly the parts the preview showed.
  - **stuck:** stalled (or `metaDL`) for 1 h, or under 100 % 2 h after it was added. Removed with its partial files, and
    its request searched again without that release (`triage reject`). After 2 stuck retries (`stuckRetries`) the
    request fails instead. A request whose other release is downloading normally is left to it. A request that is
    already done or failed: the torrent is removed with its partial files, and the request is left as it is. A *stuck* torrent no request owns (added by hand) is listed only; a finished
    one goes through **finished** above.
  - **folders** (1.38.0, Tue 15 Dec 2026; operator: "cleanup the folders .torrents, .downloaded, .incomplete,
    .finished and .staging, twice a day, just before the builds"): `.downloads` entries as `.incomplete` (an
    unclaimed one, untouched 1 h: deleted when already imported, imported then deleted when whole); `.staging`
    leftovers (untouched 1 h, no import running) published into the library (`publishStaged`, a library copy never
    overwritten) then rescanned; `.torrents` / `.finished` (qBittorrent's copies of the .torrent files) deleted when
    qBittorrent no longer holds that info hash, any category (`torrentHashes`: SHA-1 / SHA-256 of the raw info dict).
    The **Download Folders Clean-up** runnable (vault-runnables 92, `service/run-cleanup.ps1`, daily 05:30 and 17:30,
    before vault-raggae's Taste Pages Build) runs every part, applied; `-DryRun` lists. First dry run (Tue 15 Dec
    2026): 135 imported `.downloads` folders (~6.5 GB), 2,087 stale .torrent copies.
- The Downloads tab: "Preview clean-up", then "Apply" (asks first). The qBittorrent list is folded with its count. The
  finished imports are listed at the bottom of Catalog Matching.
- `GET /api/v1/requests?limit=50&offset=0`: newest first, with `total`. The Requests tab loads 50 more as it scrolls.
  The table has fixed column widths, so long names wrap instead of overflowing.
- `POST /api/v1/requests/:id/retry {kind, artist, album?, title?}`: a `not-found`, `failed` or `cancelled` request,
  edited in the Retry dialog, is searched again under the same id. Its earlier attempt is kept in `history`.

## Search syntax (docs/PLAN-20261205-CATALOG-MATCHING.md, phase 7, Sun 06 Dec 2026)

- One grammar, `desktop/renderer/js/search-query.js` (UMD: the desktop and web app load it, the server's tests require
  it). Until 1.29.0 the old web UI had a copy in src/public.
- The desktop sidebar has no toggles any more: where and how are typed (`lib:` `cat:`, `w:` `sem:` `h:`; no `all:`)
  and shown in the pill at the box's right edge, whose menu rewrites those tokens. Tokens are coloured as typed (a
  transparent input over a coloured copy), `key:` opens suggestions (Ctrl+Space too), a bare year offers a
  `y:1999` chip and is never used as a year by itself.
- Default (operator, Sun 06 Dec 2026): words and filters as you type, the meaning half (CLaMP 3) added on Enter and
  fused (RRF). A query with no words (only filters) never asks the sound model.
- Library filters run in the app on the songs it has loaded from the PC (`a: al: t: y: g: d: dur: plays: has: sort:`).
  Songs now carry `lyrics` (the pipeline record's status) and `embedded` for `has:`.
- Catalog: years and one genre go to the gateway (`/api/v1/search/catalog` passes `year_min`, `year_max`, `genre`);
  artist, album, title, `|` and negations are checked on its answers; filters only become a browse (most voted, no
  model). `d: plays: has: dur:` only apply to the library (the result line says so).
- Step 3 (1.23.0, desktop 0.19.0):
  - `l:` / `lyrics:` looks in the songs' stored lyrics: `GET /api/v1/search/lyrics?q&exact` relays vault-raggae's
    `/v1/music/lyrics/find` (the `lyrics` table of vw-music.db, ~0.1 s). The desktop asks once per value, caches the
    answer and fills the term's `hits` (a Set of vw_ids) before matching. A lyrics term with no `hits` (the web app,
    the catalog) is left out of the match, never counted as a miss.
  - `like:@playing` (`Player.current()`) or `like:"a title"` (the best library match with a vw_id) ranks the library
    by sound: `GET /api/v1/search/similar/<vw_id>` relays `/v1/songs/{vw_id}/similar` (stored CLaMP 3 vectors, no
    model start). Several anchors are fused (RRF); the filters still hold; free words are fused in. `-like:` drops
    the 30 songs nearest that anchor. An anchor not found is shown under the box.
  - Macros: a bare `name:` saved in `SETTINGS.searchMacros` (`{ name: text }`) is parsed in place (a macro holds no
    macro; a name that is already a key, scope or mode is refused). Saved and deleted from the pill's menu.

## The web app's routes for the desktop renderer (docs/PLAN-20261206-WEB-REDESIGN.md, step 1, 1.24.0)

- `/api/v1/app/*` (src/routes/app.js, tailnet only) do on the server what the desktop's main process does through
  `window.vm`: `GET library` (desktop/src/library.js `mergeLibrary` with `browser: true`: never `local`, the song's
  picture as `/api/v1/app/art/<vw_id>`), `POST listening {paths}`, `POST plays {path, kind: play|skip}`,
  `GET info?path=`, `PUT playback {path, playback}`, `GET/PUT settings`.
- Plays, skips, playback options and Song Info live in one module, desktop/src/song-store.js, used by main.js and
  these routes alike (the same sidecar rules as vault-explorer).
- A path must be a song of the library (matched case-insensitively against the scan): nothing else is read or written.
- Shared settings (`data/shared-settings.json`, `SHARED_SETTINGS_PATH`): `favorites`, `appleFavoritesImported`,
  `playlistCovers`, `pinnedPlaylists`, `searchMacros`, `notForMePrompt`. Other keys are per device and ignored;
  `null` removes a key.
- Step 2 (1.25.0, desktop 0.20.0): **the web app is the desktop renderer at `/app/`** (src/routes/web-app.js serves
  desktop/renderer, its index.html with a viewport, js/history-event.js and js/vm-web.js put in front). vm-web.js is
  `window.vm` over the routes above; Electron never loads it (it returns at once when the preload gave one).
  - Items carry `sidecar` (its sidecar can be reached: on disk in the desktop, through the server in the browser);
    plays, Song Info and song options gate on it, not on `local` (played from disk).
  - Absent in the browser, so the renderer leaves them out: "Show in Explorer", the taskbar, global shortcuts (the
    Media Session handles lock screen / headset), "Server address…"; the window buttons are hidden (`.is-web`).
    Playlist covers chosen in the desktop app are files on that PC: the web app shows the album collage instead.
  - History: js/history-event.js (UMD) builds the anonymized event for both; the browser queues it in localStorage
    while the PC does not answer (`device: web`, `source: vault-music-web`).
  - Edit the renderer once: the desktop and the web app are the same files.
- Step 3 (1.26.0): **phones and tablets**, desktop/renderer/touch.css and js/touch.js, which only the web app loads
  (web-app.js puts them after style.css). Below 768 px: a header (drawer button, the search box moved into it), a
  tab bar (Listen, Library, For You, Requests, More = the sidebar as a drawer), the player as a mini player that
  opens Now Playing full screen (`body.m-np-open`), the queue and lyrics as bottom sheets, songs as two lines.
  768-1100 px: the sidebar starts as icons. On a touch screen a tap on a song plays it (the desktop's double click)
  and a long press opens its menu (a synthetic `contextmenu`; Android's own one right after is dropped).
  The search field is 16 px on a phone (iOS zooms into smaller fields), its coloured layer too.
- Step 4 (1.27.0): **installable and offline.** `/app/manifest.webmanifest` (start and scope `/app/`), iOS home-screen
  tags, and `/app/sw.js` (js/sw-app.js with `self.SHELL`, the renderer's files, and `self.SHELL_VERSION`, a hash of
  their sizes and times, put in front by web-app.js):
  - `/api/v1/stream/<id>` is answered from IndexedDB `VaultMusicOfflineDB` when the song is saved (byte ranges: 206 /
    416; Safari asks for ranges), from the PC otherwise. The store is the old web app's, so its saves carry over.
  - `/api/v1/app/library` and `/settings`: the PC first (twice since 1.54.0), the last answer when it is out of reach (`x-vm-offline: 1`);
    vm-web.js then marks the unsaved songs `missing` and says so. Covers are kept once seen; the app's files are kept
    at install and refreshed on each load.
  - Saving: "Save on this device" / "Remove from this device" in the song menu and a playlist's menu
    (`window.vm.offline`); "On this device" in the sidebar's Library group (`Views.offline`, a dynamic list).
  - A service worker needs HTTPS (music.vaultwares.ca) or localhost: over plain http to the tailnet IP there is no
    offline mode.
- 1.28.0: **the management views as cards on a phone, and saving albums.** js/touch.js gives every cell of a
  `#view table.table` with a header row its column's name (`data-label`) and the table the class `m-cards`;
  touch.css shows those tables as two-column cards below 768 px (`td.wrap`, `td.clip` and unlabelled cells span
  both). Tables without a header row are left alone. Album and artist cards' menus, and the menu of several selected
  songs, have Save on / Remove from this device.
- Desktop 0.21.0: **the desktop app shares its settings with the web app.** desktop/src/shared-settings.js
  (`createSharedSettings({ serverUrl })`): `settings:get` lays the server's shared keys (GET /api/v1/app/settings) over
  settings.json; a shared key the server lacks is sent up first (the first run hands the desktop's favorites to the
  web app). `settings:save` writes settings.json (a copy of everything, for when the server is out of reach) and
  PUTs only the shared keys that changed, null for one removed. Out of reach at start-up: the local copy, and saves
  stay local until the next start. Same key list as src/routes/app.js `SHARED_KEYS` (tests/shared_settings_test.js).
- Step 5 (1.29.0): **the old web UI is gone.** `/` and any page outside /api, /docs, /openapi.json and /app send to
  `/app/`; src/public holds only the icons. `/sw.js` retires the old UI's service worker (deletes only its
  `vault-music-shell-*` cache, unregisters, reloads its pages onto /app/). The served page carries the server's
  `<!-- vX -->` (the desktop's own comment is taken out by `webIndex`).
- 1.29.1: **background playback on phones.** The web app on a touch device (`pointer: coarse`) never routes the
  song through an AudioContext (js/player.js `NO_GRAPH`): iOS suspends it when the screen locks, which silenced
  the music. No visualizer and no per-song volume adjust there; the desktop and a mouse browser keep both.
- 1.30.0 (desktop 0.22.0), Tue 08 Dec 2026:
  - **Imports no longer fail on MP3s without a Xing header.** ffprobe estimates their duration from the bitrate,
    trailing bytes included (191 s for 170 s of audio), so every encode failed "duration changed". 14 torrents were
    never tagged `vm-imported` and Clean up kept them for a week. On a mismatch, `checkDuration`
    (compression-service.js) decodes the source and compares with that.
  - **Clean up torrents** (torrent-cleanup.js):
    - It writes a line per step to `GET /api/v1/downloads/cleanup/progress?since=`, and the Downloads tab shows them
      live.
    - `.incomplete` is sorted by its torrent's state: downloading or stopped (left), finished (left to Finished),
      stuck (deleted by Stuck).
    - An entry no torrent claims and untouched for 1 h is deleted. One that reads whole is imported first; one that
      is partial, already imported or holds no audio is deleted straight away.
    - Uncategorised torrents in the music folder (added by hand) are listed, not touched (until 1.31.0: now adopted).
  - **Immersive lyrics.** The lyrics panel's expand button opens a full screen over the blurred, tinted cover (js/lyrics.js
    `Stage`): the sung line fills left to right, the others fade and blur with their distance, 6 s or more without singing
    (a line is taken as sung for 2.5–8 s by its length; LRC gives no end) shows filling dots, and after the last line the credits roll.
  - **Credits** come from `GET /api/v1/tracks/:id/credits` (credits-service.js), with MusicBrainz relationships and
    legal names:
    - The recording ID comes from the file's MusicBrainz tag, then the sidecar's `pipeline.matched.mbid`, then the
      mirror by title and artist.
    - Up to 12 artist lookups per song, at the client's 1 request a second.
    - The file's tags fill the gaps.
    - Everything is cached in `data/credits-cache.json`.
    - The panel shows the credits under the lyrics.
- 1.31.0 (desktop 0.23.0), Tue 08 Dec 2026:
  - **Torrents added by hand are cleaned up like the others** (operator: "users would have to keep a mental list of
    the ones they added"). A torrent with no category whose save, content or download path is in the music folder
    gets category `music` and tag `vm-manual` (torrent-cleanup.js `isHandAdded` / `adoptHandAdded`). That happens at
    once through qBittorrent's "Run on torrent added" hook (`service/on-torrent-added.ps1` -> `POST
    /api/v1/downloads/added {hash}`; `service/enable-finish-hook.ps1` sets both hooks, qBittorrent 4.6 or later), and
    in every Clean up for the ones already there (a dry run only says it would). vault-streaming's torrents always
    carry their own category and are never touched.
  - **Favorites follow renamed folders** (src/services/follow-renames.js). The shared settings keep favorites by full
    path, so renaming an artist or album folder in Explorer dropped them. After each scan `LibraryService.onScanned`
    listeners get the moves (a path gone and one new with the same file name, size and date, unique only), and
    routes/app.js rewrites `favorites`. After a restart, a favorite that is gone moves to the one song with its file
    name whose album or artist folder still has the old name. Ambiguous cases are left alone. What else a rename
    does (tested, Tue 08 Dec 2026): song ids change (md5 of the path: open queues and offline copies on phones point
    at the old id); album and artist ids, plays, the sidecar (catalog match), album.json, credits and vault-raggae's
    vw_id (NTFS stream + USN journal) all follow. Catalog and MusicBrainz matching read tags and album.json, never
    folder names. A folder with a song being played or compressed cannot be renamed until it is closed.
  - **The sidebar lyrics are the immersive view, compact** (operator: "replicate it in the sidebar as well"):
    js/lyrics.js `makeStage({ compact })` draws both the 340 px panel and the full screen (blurred cover, line fill,
    distance fade and blur, break dots, credits at the end). Elements are found by `data-lys`, not ids, so the two can
    be on the page at once; only the one in view is animated.
  - **Credits from the mirror.** When the MusicBrainz mirror carries the export's credit tables (vault-raggae 0.56.0,
    `mb_meta credits = 1`), the recording's artists, relationships, works and every legal name come from it in a few
    queries, with no 12-artist cap; musicbrainz.org is only asked when the mirror lacks them. Songwriter tags are not
    added when MusicBrainz already names the writers.
- 1.31.1, Tue 08 Dec 2026: the check for the mirror's credit tables (credits-service `_local`) is not remembered
  when the gateway did not answer. A failed check used to be remembered as "no credit tables" for 10 minutes
  (`LOCAL_CHECK_MS`), so a song opened in those minutes whose credits were not cached yet was looked up on
  musicbrainz.org. Two caches, two durations: that 10-minute answer is about the mirror as a whole; a song's
  credits, wherever they came from, are kept 30 days (`RECORDING_TTL`, `data/credits-cache.json`). A cached answer
  is used before the mirror's credit tables are asked (the mirror may still be searched for the recording id, when
  neither the file's tags nor its sidecar give one), so a song looked up on musicbrainz.org keeps that answer until
  it expires.

- 1.32.0 (desktop 0.24.0), Tue 08 Dec 2026:
  - **The queue is a timeline** (js/player.js `played` + `histPos`): Previous goes back along the songs played without
    adding one, Next comes forward along them again, then the queue, then the list; the order holds. A new song played
    from a list drops what was ahead. The queue panel (js/queue.js): Played, Playing, Back to (the songs gone back over),
    Queued, Then; **a click plays a row** and the queue moves to it (`Player.playAt`, `playQueuedNow` drops the songs
    queued before it, `playUpcoming(item, i)` the queue and the history ahead; `upcomingAt` gives list positions, since
    a song queued from the list is in it twice). The playing row has 1 px lines, a tint and an accent bar, and the list
    snaps to it (`scroll-snap-type: y proximity`).
  - **Lyrics**: no source label; the head's buttons centred; `--fill` / `--dim` are registered (`@property`) so a line
    switch animates (the line left finishes filling, the next dims in; the sung line's fill has no transition, it
    follows the song); lines are lit `SETTINGS.lyricsLeadMs` early (0 / 50 / 100, default 100; settings menu).
  - **Visualizer**: hidden while paused (`body.is-paused`), the player then fully opaque; settings menu "Visualizer at
    the bottom" (`SETTINGS.visualizerBottom`): the canvas moves into `<body>` (out of the title bar's drag region),
    fixed, full width, 150 px, masked to fade upwards, `pointer-events: none`.
  - **Playlist covers are copied, never a path**: the chosen picture (`window.vm.pickImageData`, the web app too) goes
    to `PUT /api/v1/app/playlist-cover {data}` -> vault-raggae `PUT /v1/music/playlist-covers` (0.58.0, loopback):
    `G:\Catalogs\covers\playlists\<id>.avif` (600 px, plain sRGB, no metadata, AVIF q50), embedded with EG2. The
    setting is `cover:<id>`, shown from `GET /api/v1/app/playlist-cover/:id` over the automatic cover (a picture that
    does not load leaves the collage / abstract one). Covers chosen before are paths: copied once at start
    (`Tracks.migrateCovers`, main `file:image-data` reads only a path the settings name); a file gone is dropped.

- 1.33.0 (desktop 0.25.0), Tue 08 Dec 2026:
  - **Rescans never hold the server.** `LibraryService.scanLibrary()` reads every song with sync calls; with G: busy
    (the TMDB AVIF conversion) it ran at ~3.4 songs a second, and each Clean up import ran two whole scans, so the
    server answered nothing for an hour. The running server now calls `rescan()` (through `rescanOf(lib)`, which falls
    back to `scanLibrary` for test stand-ins): async, back to the event loop after every song; asked for during a
    scan, one more scan runs after it, shared by every caller (who awaits it sees their change). `scanLibrary()` stays
    sync for the tests and `POST /library/scan` is async. Start-up uses `rescan()` too: until the first scan ends,
    `/api/v1/tracks` and `/api/v1/app/library` wait for it a minute at most, then answer 503 `{indexing: true}` (the
    web app's service worker then shows its last library). Each song's tags are kept by size and mtime
    (`tagCache`), and a folder's cover is looked for once, not seven checks per song.
  - **Clean up's `.incomplete` reads**: a file whose first 64 KB are zeros (room qBittorrent set aside and never
    wrote) is partial without ffprobe (`startsBlank`); the others are probed 4 at a time, 20 s at most each (12
    never-written FLACs had taken 12 minutes at 60 s each). A probe cut by that cap leaves the entry for the next run
    (a slow disk is not a broken file); only a file that does not read counts toward deleting it. Remote mode: a
    scan from vault-raggae is the scan in progress too, so 
escan() waits for it and runs one more.
  - **Lyrics**: the move to the next line glides (`glide()`: the list is placed at once, then each line animates from
    where it was with the `translate` property, the lines below the sung one 45 ms later each, 0.7 s); lit 50 ms early
    by default (`LEAD_DEFAULT_MS`); lines in Dongle Bold (`fonts/dongle-bold-latin.ttf`, cut to Latin, 61 KB,
    `size-adjust: 172%`; other scripts fall back to Manrope); the credits roll ends higher, with a lighter fade.
  - **Visualizer**: at the bottom by default (`SETTINGS.visualizerBottom === false` puts it back behind the player);
    draws the playing row's wave (js/wave.js, shared with the row meter: `Wave.createWave({ mirror: false })`, rising
    from the bottom edge) unless `SETTINGS.visualizerStyle` is `bars` (settings menu).
  - The lyrics button is coloured while its panel is open. 1.33.1 (desktop 0.25.1): the right sidebar (queue and
    lyrics, `.queue-panel`) is 390 px (was 340; tablets `min(430px, 60vw)`); the queue has bigger type (13.5 px) and
    thumbnails (36 px, playing row 44). The left sidebar is as before (1.33.0 had widened it by mistake).

## Taste pages as Listen Now rows, library delete, duplicate warning, lyrics, no seeding (Wed 09 Dec 2026, 1.34.0-1.35.1, desktop 0.26.0-0.27.1)
- **For You / Discover / New Releases** show the sections vault-raggae builds (`app/music/sections.py` there, 8 a
  page): one visit is 5 drawn sections of 8 cards (`GET /api/v1/taste/pages/:page/view` -> gateway
  `/v1/taste/default/pages/:page/view`, recorded there so later visits vary), Shuffle draws again, a draw is kept
  10 min. A section title opens it whole (`/pages/:page/sections` -> the latest build): songs as a dynamic list keyed
  `taste:<page>:<title>` (sidebar keeps the page lit; history context = the page; songs not in the library greyed
  out with Request), releases as a grid. The old ranked list (`/pages/:page?limit=`) is still relayed, unused by the UI.
- **Cards**: text over the art on every card but artists' round ones, bigger (grid min 196 px, rows 206 px). Release
  cards: no buttons (the MB button is gone); badge "In the library"; click opens the album, or the menu when it is
  not here; Request, Not for me and musicbrainz.org in the right-click menu. Song cards: click plays (library) or opens
  the menu (Request, the section, Not for me).
- **Delete from Library** (song menu, batch menu, DEL key outside your playlists, Shift+DEL inside one): after a
  confirmation, `DELETE /api/v1/tracks {ids}` sends each file to the Windows recycle bin (`recycle` from
  triage-actions), takes it out of every playlist (`ProfileService.removeTrackEverywhere`) and rescans. Only files in
  `MUSIC_DIRS`, never dot folders; loopback / tailnet only; a remote library answers 409. Hidden in the web app.
  DEL in one of your playlists removes from the playlist (as the menu does).
- The delete changes nothing else on disk and reads no folder: `LibraryService.removeTracks` takes the songs out of
  the index (albums emptied leave, artists recounted, `lastScanTime` moves so other devices reload the list), the
  deleting app drops them from its lists, the queue, the list playing and the history (`App.dropSongs`,
  `Player.forget`) and skips its next reload. Playlists live in the server's store by track id (no sidecar needed).
- **Lyrics**: LRC stamps are line starts only (none of the 8,571 synced lyrics has word stamps), so the fill runs to
  the next line's start, pauses included (kept progressive until line ends come from an alignment). The lines glide
  to the centre (700 ms, `glide()`) whatever Windows' reduce-motion setting says: this PC has animation effects off,
  which made every line change jump (1.35.1).
- **Extras** (origin `catalog_requested`): a package mark in the wave column (the wave replaces it while it plays);
  "Keep these N songs" in the menu of several selected songs (`keepExtras`, one toast).
- **Triage** checks `.staging` too (`classifyStaging`): a folder untouched for an hour is `staging-leftover`, reported
  only (its songs are processed, never recycled); an empty one is removed.
- **No seeding** (`REMOVE_AFTER_IMPORT`, default on): a finished torrent's songs are processed into
  `G:\Music\.staging\<hash>` (`MUSIC_STAGING_DIR`, a dot folder) and published into `<artist>\<album>` together once
  every song is done (`publishStaged`: renames, sidecars along, the library copy never overwritten); then the torrent
  is removed with its files at once. Extras only embedded (`importExtras: false`) still wait in cleanup(), which now
  takes any `vm-imported` torrent, limits or not. A crash mid-publish leaves files in `.staging` (not the library).
- **Duplicates** (Add to Playlist menu, drag onto a sidebar playlist): a song whose file is already in the list is
  never added twice (the server keeps one) and you are told; another copy (same artist and title, another file) asks
  "Add anyway".

## Ask bar and radio (1.41.0, desktop 0.30.0, Thu 24 Dec 2026)

- **Ask** (js/ask.js, `Views.ask`; the bar is also on Listen Now): plain words, no syntax. js/ask-query.js (UMD, tested)
  tells three intents apart: "the song that goes ..." (lyrics only), "a song about ..." (lyrics, then sound), anything
  else (sound, then lyrics). The parts load on their own: `GET /api/v1/search/goes` (library songs that hold the line,
  else every word of it; plus vault-raggae's whole lyrics reference by meaning, `/v1/lyrics/search`: songs not here are
  greyed out with Request, those here come first) and `GET /api/v1/search/songs` (CLaMP 3). The sidebar search and its
  grammar are unchanged.
- **Radio** ("Start Radio" in the song menu, `window.Radio`): `GET /api/v1/radio/:vwId` (src/services/radio.js): 200
  neighbours in sound, nudged by the taste profile (`/v1/taste/default/score`, 0.25 of its score), without podcasts,
  second copies, a fourth song by an artist, or what was turned down. The song playing goes on; near the end of the
  list more is fetched from the song playing. The list key `gen:radio:<vw_id>` is `generated` in the history, so
  skips in it count in the profile. Marking Not for me drops the matching songs from the radio playing.
- **What was turned down** (src/services/taste-marks.js): active Not for me marks and skips in generated content of the
  last 60 days with no later play, both read from vault-raggae's history and kept 5 min; no profile is kept here. The
  history route tells it about new events, so a song's mark counts in the very next radio.
  On another device (remote mode) neither applies: its history stays local, and its radio goes by sound alone, less
  what the app itself knows is marked.
- **Remote mode**: `/api/v1/app/library` answered 500 (its songs have no file path). They now carry `remote:<vw_id>`
  as their path.
- **Marks and skips reach the profile** (1.41.1, desktop 0.30.1): the iOS app's events go to vault-raggae as they are
  (`source: vault-music-ios`, `device: ios`, taken by its store since Thu 24 Dec 2026); the history route logs any
  refusal. The sidebar search's list counts as `search` (was `other`). A song queued by
  hand is `other` even when a generated list is playing: its skip says nothing about our choice. The taste pages are
  drawn from a daily build, so `TasteMarks.page` takes out what was marked or skipped since.
- **Shared taste on New Releases** (1.42.0): src/services/group-taste.js asks vault-raggae
  `POST /v1/taste-groups/general/score` without vault-music's own profile (the rows are already ranked by it) and nudges
  each row's order by 0.2 of the score; `filtered` releases go. No route (404: asked again after 10 min), an error or
  over 3 s: the page as built.

## Bugs of daily use (1.44.0-1.46.0, desktop 0.32.0-0.33.0, Thu 24 Dec 2026)

- **Back / forward** (app.js `pushPlace`, `keepPlace`, `restorePlace`): every page is one history entry with an id; its
  scroll, sort and filter come back with it. Chromium goes back by itself on the mouse's back button unless the page
  keeps the `mouseup` (preventDefault): never add a second handler. A page of its own needs `App.go(view, params)`;
  `params.nav` names the sidebar entry it belongs to.
- **Leaving a page cancels its search** (`Find.cancel`, `Ask.cancel`, called by `App.go` / `App.open`): the request is
  aborted and nothing of it is shown later.
- **A list's sort** survives a refresh; # goes back to the list's own order.
- **Menus**: no drag area while one is open (style.css), so a click on the title bar closes it; so does losing the focus.
- **Focus ring**: only with `body.by-keyboard`, set by Tab.
- **Artists as shown** (`artistText`, util.js; `src/services/artist-names.js`): "A;B", "A & B" are shown "A, B". The
  MusicBrainz credit says whether "A & B" is one artist; not sure, it stays as written. Display only: use the raw
  `artist` for links, requests and matching, `artistText` for anything on screen. The iOS app does not do this yet.

## Any album opens, and the artist page (1.47.0, desktop 0.34.0, Thu 24 Dec 2026)

- **Albums** (js/albums.js): a release that is not in the library opens as `rel:<MusicBrainz id>` (`Albums.open`), one of
  the library's as `album:<key>`. The page shows at once; its whole song list comes from `POST /api/v1/album-tracks`
  (src/services/album-tracks.js: the MusicBrainz reference, then musicbrainz.org through the shared client, kept in
  `data/album-tracks.json`) and is merged by `Albums.complete`. A song is owned by its recording (10 s of slack: some
  files are linked to the wrong one), else by title, artist, version words and length (5 s). Another version of a song
  stays under the greyed out one. "Request album" sends `whole: true`: asked for even when some songs are here.
- **Artist page** (`artist:<name>`): js/artist-page.js since 1.58.0, below. `artist-songs:<name>` is the old song list. Off-screen
  albums are not laid out (`content-visibility`), one listener serves the page.

## Playlists, sidebar, queue and menus (1.48.0, desktop 0.35.0, Thu 24 Dec 2026)

- **Queue** (`Player.moveNext`, `removeUpcoming`, `reorder`): all that is next moves and leaves, in the queue and in the
  list alike, on the player's own copy: the order holds when the list loops, the saved playlist never changes. Songs
  played do not move. Keyboard: Alt+Up / Alt+Down, Delete; touch: the row's menu.
- **Sidebar**: `#side-filter` looks in folded sections too; the last pinned first; Apple Music A to Z; yours by
  `SETTINGS.sidebarSort` (per device); a second click within 450 ms plays shuffled (the row is redrawn between the two
  clicks, so `dblclick` never fires).
- **Covers** (js/covers.js): the picker makes one picture on a canvas (artists' pictures, collage, generated) and sends it
  to the covers store like a file. Pictures come from the server, never file:// (a canvas may not read those).
  "Download cover art" saves what the list shows.
- **CSP**: inline handlers (`onerror="…"`) are refused by the page. Use `data-fail="hide|remove"` on a picture.
- **Find duplicates** (Downloads; src/services/duplicates.js, `GET /api/v1/library/duplicates`): title + artist or title +
  album, then version-fixes.js `sameSong`, 5 s at most apart, the same version words. It only lists; each Remove is
  `DELETE /api/v1/tracks` for that one song (recycle bin), after a confirmation.
- **Grids** draw 300 cards at a time as the page scrolls; the A to Z strip draws up to the letter first.

## Taste pages: cards and song rows (1.49.0, desktop 0.36.0, Thu 24 Dec 2026)

- **Song rows** (views.js `songRow`): sections with `kind: "songs"`, three columns of four, filled down each column; never a
  card a song. vault-raggae sends them only for `?songs=true`, which the renderer asks for and routes/taste.js passes on
  (an older app must not get them). A song not here opens its menu; Request sends the section's own `request_body`.
- **Cards**: two lines over the picture (`overlay(title, sub)`): a playlist "Playlist · N songs", a release its artist and
  date. No Album / Single, "In the library" or "N coming" (michael, 18 Dec 2026).
- **Arrows** show when the pointer is anywhere on the row and slide it with their own animation: `behavior: 'smooth'` jumps
  when Windows' animations are off, as on this PC.
- **Generated covers** (js/covers.js): ten motifs, one hue each, drawn on a canvas for the picker and as a small SVG
  background everywhere else (`Covers.background`).
- **Pause icon**: icons.js differs from the vaultsqware sprite on purpose (no gap in the left bar). Keep it when the file is
  generated again.

## Lyrics: credits, files, word by word (1.50.0, desktop 0.37.0, Thu 24 Dec 2026)

- **Credits roll** (lyrics.js `roll`): credits that fit stop at the top; longer ones until their last line is at 80 % of the
  screen. The ! button holds what was asked for (`hand`) until the song changes or is sought in: the end of the lyrics only
  opens the credits by itself while nobody chose.
- **Lyrics files** (.lrc, word-by-word ones, text): Song Info > Lyrics > Import lyrics…, and vault-raggae's watched folder
  (listed in Catalog Matching). vault-raggae keeps them; the music file is not touched. `PUT / DELETE
  /api/v1/tracks/:id/lyrics/import` relays, with the gate of a tag edit; a gateway without the route answers 501 here. An
  import wins over the file's own tag and over downloads. A file for another version (422 `does_not_fit`) can be kept
  without its times.
- **Word by word**: `words` beside `synced` drives the fill of the line (`wordFill`, by letters); without it, as before.

## Damaged songs fetched again (1.51.0, Thu 24 Dec 2026)

- **The cause**: `importPaths` encodes several files at once, and two of one name (a FLAC and its MP3, `Track01` of three
  albums) went into one temporary file. Every encode has its own now (`tmpName`); the same song twice in a download is
  written once, another song of that name becomes `Name (2)`. Songs damaged before 1.51.0 can still be in the library:
  only a full decode finds them (`ffmpeg -v error -i <file> -f null -`).
- **Replacing** (src/services/song-replace.js): `POST /api/v1/requests` with `replace: [{ id, title, artist, album, length,
  mbid }]` on a track or album request. A copy is taken when title, version words and artist fit, it decodes without one
  error and is within 3 s of `length`; the file made from it is checked again. Same path, sidecar, `vw.id` stream and
  date; the damaged file goes to the recycle bin. Then match, lyrics and vector run again.
- A release that does not do is rejected and the next searched, 4 in all; then the request fails and says why, the damaged
  file untouched. Nothing asked for is imported as a new song; an album's other songs are extras.
- **Vectors wait** while a batch job holds the GPU (`GPU_LOCK_DIR`, looked at every 30 min, a lock over 24 h old ignored).

## Tag Trial (1.52.0, desktop 0.38.0, Fri 25 Dec 2026)

- Tools > Tag Trial (js/tagtrial.js, `/api/v1/tag-trial`, src/routes/tag-trial.js): marks for the tags vault-raggae proposes
  for ~100 songs, kept there. The entry shows only while there is a trial, and never on a phone; marking has a tag edit's
  gate. Each mark goes at once, the last wish for a tag wins, one that failed stays on screen with Try again.
- What is played there has the context `audition`: it starts in the middle and counts as no play, no skip, no history.

## People beside the owner, and Import from Apple Music (1.53.0, desktop 0.39.0, iOS 1.1.0, Fri 25 Dec 2026)

- **Who is calling** (`src/services/people.js`): the device's name on the tailnet decides (1.61.0, operator's rule): `clopeux-*`
  (`OWNER_DEVICES`) is the owner's, any other is a person of its own. The name is the admin console's, read from `tailscale status`
  (`src/services/tailnet-names.js`; a phone calls itself "localhost"), so naming a new device there is all it takes. Only while
  Tailscale gives no name do the addresses in `data/people/people.json` (`owner`) decide. A person is known by
  `x-device-id`, else by address.
- **An iPhone's favourites** are the songs of the system's own list, by name: Favorite / Favourite Songs, Chansons or
  Morceaux favoris / favorites / préférés / préférées ("Chansons préférées" on the first iPad). The names are in `people.js` (any app version) and in `AppleImport.swift` (the count shown before sending).
- **A person's things are theirs**: playlists and requests (1.62.0: a playlist has `personId`, a request `askedBy`; the owner's
  playlists are only on the owner's devices, and the owner's Requests list shows everybody's), favourites, pins and macros (`/app/settings`), plays (`/app/plays`, `/app/listening`),
  listening (`/history`) and taste pages. They live in `data/people/<id>/`, never in the owner's history, sidecars or
  shared settings. Use `people.other(req)` in any new route that keeps or shows something personal.
- **To vault-raggae** only under the person's profile (contract D: `PUT /v1/taste/<id>/import`, then events with
  `profile`), and only once it has taken an import: an older gateway drops the field and files the events as the owner's.
  Until then it all waits in the person's folder (`sync`, every 6 h).
- **Import** (`/api/v1/apple-import`): a device sends its Apple Music library in parts; it takes the earlier import's place
  whole. Songs are matched by title, artist and version, then album and length (10 s); the others stay in the playlists
  to request, nothing is downloaded. Imported playlists are not the user's own and only that person sees them.
- **Desktop**: Settings > Import from Apple Music reads the PC's `Library.musicdb` (desktop/src/apple-musicdb-parser.js, the
  server's reader too). On the PC that holds the music it refreshes the owner's snapshot, as before.

## Editions and copies (1.57.0, desktop 0.42.0, Mon 28 Dec 2026)

- **An edition is an album of its own** (michael): "X (Deluxe)", "X (Live)" and "X (2012 Remastered)" are apart, "X (CD 2)" and
  "X (Explicit)" are "X". One rule, `desktop/renderer/js/album-name.js` (`albumNameKey`, UMD: the renderer and app-library.js).
  For an album's key use `albumKeyOf(song)` in the renderer and `albumNameKey(album)` on the server (as app-library.js does),
  never `normKey(album)`: that drops everything in brackets.
- **Copies inside one album are hidden** on album and artist pages and album cards (`Albums.shown`), not in Songs or playlists. The
  server marks them on each song (`AppLibrary._copies`: `copyOf` the one shown, `copyReview` nobody has answered yet). Shown: the
  user's own first, then one a playlist holds. No file is touched.
- **The cue** beside the title ("13 copies to review") opens Manual Reviews on these songs (`?songs=`). Copies are asked about from
  the library as it is now (`Reviews._now`), not only from the last report. "Keep both" shows both again.
- `album-tracks`: a song that is there twice counts once when the edition is chosen; an album's own files are taken before the same
  recording from another album.
- Later, michael's note on copies (`.quarantine/`): the end of docs/PLAN-20261228-NOTES.md.

## Artists as links, and the artist page from the catalog (1.58.0, desktop 0.43.0, Mon 28 Dec 2026)

- **Who a credit is** (`src/services/artist-names.js` `lists`): `{ "A feat. B": ["A", "B"] }`, sent with the library
  (`credits`; `artists` is the same as text, for older apps) and by `POST /api/v1/app/artist-names`. "feat.", "ft." and ";" are
  certain; ",", "&", "/" are checked in the MusicBrainz reference ("Tyler, The Creator" is one); "and" and "with" are only taken
  apart when the reference has that very credit as several. Not sure: one, as written. Files are never changed.
- **In the renderer** (util.js): `artistsOf(credit)` the list, `artistText(credit)` "A, B", `artistLinks(credit)` and
  `albumLink(song)` HTML with links. Use the last two for anything on screen; they are followed by one listener on the document
  (`a.go[data-go]`), before the row or card they are on. A name nobody has looked up yet is asked for and drawn again in place.
- **Artist page** (js/artist-page.js, artist-page.css): `GET /api/v1/artist-catalog?name=` (src/services/artist-catalog.js) gives every
  official album, EP and single with its editions; the page lays the library over it (songs, plays, date added, "16 of 21 songs").
  Not here: greyed out, with Request. It opens at once with the library's part and is drawn again when the catalog answers.
- **The reference**: `release_groups` has no index by artist: go through `releases` (`idx_rel_ac`), or the query scans the table and
  times out. Artists share names and change them (Kanye West is Ye): `ArtistCatalog._who` goes by the credit and by the library's
  matched songs. It has no secondary types: live albums and compilations are told by their names.

## Generated covers in the covers' colours, and our own tooltips (1.59.0, desktop 0.44.0, Mon 28 Dec 2026)

- **Colours** (js/covers.js): in the picker, `palette` reads the list's own covers (else its artists'), `mainColours` keeps three at most
  (black, white and grey only where there is no colour) and `ramp` runs dark to light through two of them. Lists and cards draw a
  generated cover only when there is no picture to read: the app's palette then. A name keeps its pattern.
- **Tooltips** (js/tooltip.js, tooltip.css; as vault-hub's): write `title="…"` as always. While the mouse is on an element its title is
  set aside (so Windows draws none) and put back when it leaves: do not read `el.title` of something under the mouse. A shortcut in
  brackets at the end, "(Ctrl+B)", is drawn as a key.

## Song version fixes and Manual Reviews (1.43.0, desktop 0.31.0, Thu 24 Dec 2026)

- `node scripts/fix-song-versions.js` (dry run; `--apply`, `--only=<kind,...>`): PLAN-20261206-SONG-VERSIONS steps 2-4,
  src/services/version-fixes.js. A folder half off goes to the release that fits most of it (`folder-release`), a single
  song to the same artist's recording of that title and length (`single-recording`): **album.json only**. A second copy
  (same recording, same title, within 10 s) goes to the recycle bin (`duplicate`). The rest is reported, `live-own`
  included (live takes of songs in the Apple Music library). `manual-answer`: the operator's answers of Sun 06 Dec 2026
  (`ANSWERS`; files are not renamed or moved). Report: `data/triage/versions.json`.
- The local MusicBrainz copy has no disambiguation comments: a live take under the plain title can pass for the
  studio one, so look at the dry run before `--apply`.
- Part 6 asks musicbrainz.org (1 a second, 60 a run, answers kept in tag-cache.json) before `tag-recording-unknown`.
- **Manual Reviews** (Tools; js/reviews.js, `/api/v1/reviews`, src/services/reviews.js): the findings of the last triage
  and version reports, one kind at a time, answered in `data/reviews.json`. See the next section.

## Manual Reviews: answers per kind (1.56.0, desktop 0.41.0, Sun 27 Dec 2026)

- **Each kind has its own answers** (`KINDS` in src/services/reviews.js: label, `about`, answers with what they do), sent to
  the app with the list. A new kind that asks about a song's match also joins `ABOUT_MATCH` (and `WITH_FOLDER` or `BESIDE`
  when it fits), or the song is asked about twice. Lists: `open`, `change` (every answer but `keep`), `keep`.
- **Nothing acts on the answers** (michael: a trial of the review system first), and `fix-song-versions.js --apply` does not
  read them. Before it does: a copy removed must hand its playlists and favourites to the one kept. Favourites do not say
  which copy is wanted (michael often has the wrong version as a favourite); a playlist does.
- **What is asked**: only the user's own songs (`AppLibrary.forReviews`; of two files, one is enough), never what was fetched
  for the taste pages; only files still there; one question a song about its match (`onceEach`; a folder that is off
  speaks for its songs).
- **What is shown** (src/services/review-details.js, read when a page is asked for): the files, the entry they are matched
  to, the suggested one, a folder's songs, what differs. A file has a play button, an entry never does. Songs play as
  `audition` (no play, no skip); for `duplicate` alone, the second copy starts where the first one is (not in its last 5 s).
- **The first marks** (`state: done | wrong`, "Right" / "Wrong") stay in the file. `fromMark` reads those that were clear in
  the new words; the others are asked again with the old mark shown. A POST with `state` and no `answer` (an app before 0.41.0) gets 409.

## Song versions: live and clean out, YouTube titles, podcasts, artist check (Sat 12 Dec 2026, 1.36.0)
docs/PLAN-20261206-SONG-VERSIONS.md steps 1 and 5, to-dos 3, 5 and 6.
- **Live and clean releases** are left out of every new request (`versions.js`, `_isUnwantedVariant`) unless the
  request's artist, title or album says the word ("Live Forever", "Clean Bandit", a live album asked by name). Live:
  live, concert, unplugged, bootleg, session(s). Clean: clean, edited, censored, radio edit. Whole words on the name
  key: "uncensored", "Alive" and "Concerto" are not hits. A release that says explicit, uncensored or "dirty version"
  wins a seeders tie. In a track request's torrent, a file that says live or clean is skipped when another file named
  after the title does not (`_keepOnly`, `splitFiles`). The artist-album list also skips concert, bootleg, sessions.
- **YouTube titles** (`youtube-title.js`): "Artist - Song", "Artist | Song", "Artist_Song" lose the artist when it is
  the song's (or the recording's); bracket groups that say official, video, audio, lyrics, version officielle, clip
  officiel, visualizer, HQ / HD / 4K, OUT NOW go, and a trailing "(1)"; a group that also says mix, remix, remaster,
  live, feat, edit or version stays. Part 6 compares the cleaned title too, reports `tag-youtube-title` (action
  `retitle`), and `--apply` writes the title tag and album.json (the file name stays). A YouTube download (video name
  in the title or a video id in the file name) gets 20 s or 10 % of duration slack instead of 5 s.
- **Kind** (`song-kind.js`): `music` or `podcast`, from the sidecar's `pipeline.kind` when set by hand, else
  `PODCAST_ARTISTS` (env, comma separated, default "Alan Watts") on the artist or album artist. A podcast is never
  matched (`matchSingleTrack` answers `skipped: 'podcast'` without a lookup), the Catalog Matching jobs that match,
  fetch covers or look up lyrics skip it, and Part 6 leaves it out. Library tracks carry `kind`.
- **Artist check** (Part 6): an artist difference is looked up once more (`credits()`: the work's composers and writers,
  the releases the recording is on with their artist). Accepted when the song's artist or album artist composed the
  work (Max Richter played by Jeroen van Veen) or is the artist of the matched album (album.json release or release
  group) that holds the recording under another credit (bbno$ / BABY GRAVY). A store without the relationship tables
  gives no composers; a gateway error leaves the mismatch reported.

## Tag text in the wrong byte order (Sun 06 Dec 2026, 1.21.2)

- Some taggers write ID3v2.3 UTF-16 text big-endian behind a little-endian byte-order mark, so every reader (ffmpeg,
  Explorer) shows CJK: "Tee Grizzley" became `G:Music吀攀攀 䜀爀椀稀稀氀攀礀` (torrent "Tee Grizzley - They Forgot
  (2026) 320_kbps"). The torrent came like that; the import copied it into the m4a and the folder names.
- `src/services/tag-text.js` `fixByteOrder` swaps it back when every character is a printable Latin-1 byte followed
  by 00 (two or more; real CJK text almost never is). The import's probe (`compression-service`) uses it for the
  folder names, the m4a's tags (`-metadata` overrides) and a plain copy's tags (`TagEditor.write` on the copy, never
  on the seeding download).
- `node scripts/fix-tag-byte-order.js` (dry run; `--apply`) retags and renames what was imported before.

## Names compared one way (docs/PLAN-20261205-CATALOG-MATCHING.md, phase 6, Sun 06 Dec 2026)

- Every artist / album / song name comparison goes through `src/services/names.js` `nameKey`: lower case, Latin
  accents off, `$` as `s`, `&` / `'n'` as `and`, letters of every script kept. `groupKey` falls back to the lower-case
  name when there is no letter (the band `!!!`).
- Users: request matching (`request-service._key`), the MusicBrainz local copy (`local-db.norm`), the reconstructor,
  the tag check, the library's artist and album grouping, and the desktop app's `normKey` (a copy, in the renderer).
- The library groups artists by `groupKey` and shows the most common spelling (`artist.spellings` lists all). On the
  PC, 16 artists (631 songs) and 10 albums (101 songs) had been split by letter case alone.
- vault-raggae's `matchkeys.fold` is left as it is: already case- and accent-safe, and its keys are stored, so
  adding `$` -> `s` there would need a rebuild.

## Album folders cut at 35 characters (phase 6b, Sun 06 Dec 2026)

- 24 album folders were cut at 35 characters on Thu 26 Mar 2026 by the tool that filled the library before
  vault-music, for example `G:\Music\Atmosphere\When Life Gives You Lemons, You Pai`. Nothing writes them any more:
  the import names folders after the album tag, cut at 120. The six December folders 35 long are whole titles.
- `node scripts/fix-cut-album-folders.js` lists them (a dry run). `--apply` renames each to its songs' whole
  album tag; it leaves a folder alone when the whole name already exists.
- The MusicBrainz lookup by album (`local-db.albumTrack`) tries the releases whose name starts with a 34 or 35
  character album when no release has that exact name.

## Instrumentals (docs/PLAN-20261205-CATALOG-MATCHING.md, phase 5, Sun 06 Dec 2026)

- An instrumental is never asked for lyrics again. `record.isInstrumental(pipeline)` (`src/services/pipeline-record.js`)
  is true when `pipeline.vocals.verdict` is `instrumental` or LRCLIB marked it (`lyrics.status`).
- The title pass (`src/services/vocals.js`, the same marks as vault-raggae's `app/music/vocals.py`): "instrumental",
  "(instr.)", "karaoke", "type beat", "off vocal", "[beat]" in the file name or album folder. Catalog Matching's lyrics
  step does not send those songs to vault-raggae (`source: title`).
- The sound pass runs in vault-raggae (0.54.0): a CLAP score from the windows it already holds, calibrated on LRCLIB's
  instrumentals. It catches only about a quarter of them at 90 % precision; the rest stay `unsure` and are looked up
  as before. Its verdict comes back with the lyrics check (`vocals`) and is kept as `pipeline.vocals`.
- The library scan sets `track.instrumental`. The app shows "Instrumental" instead of "No lyrics", and the job log shows
  "instrumental · from the title / from the sound".

## Request origins (docs/PLAN-20261205-CATALOG-MATCHING.md, phase 4, Sun 06 Dec 2026)

- Every library song's sidecar says who it is here for: `pipeline.origin` (`src/services/pipeline-record.js`
  `setOrigin` / `originOf`), strongest first: `user_requested` (the app, the web UI; every song from before origins),
  `tastes_build_requested` (requests with `source: taste-pages`, vault-raggae's Taste Pages build),
  `catalog_requested` (an extra). A weaker origin never replaces a stronger one. `originAt`, `originRequest` beside it.
- The finish hook imports the asked-for songs with the request's origin (`requestService.originFor`), then the
  torrent's extras into the library as `catalog_requested` (`importExtras`, on by default) and tags the torrent
  `vm-extras-imported`, so cleanup does not wait for the extras to be embedded. Before (Tue 01 Dec 2026) extras were
  only embedded and deleted with the torrent: vault-raggae's song store still holds 1,079 of them (58.6 h, about
  3.1 GB at AAC 128k, read Sun 06 Dec 2026), which this costs on disk from now on.
- The library scan reads each song's origin (`track.origin`); the desktop app greys out `catalog_requested` rows,
  and their song menu offers "Keep this song".
- 1.37.0 (desktop 0.28.0), Tue 15 Dec 2026: **taste-pages songs are not the operator's either** (operator: "the music
  imported for the Taste pages is not part of my library"). `tastes_build_requested` rows are greyed out like extras
  (tracks.js `NOT_MINE` / `notMine`: a sparkle mark in the meter column, "Keep this song (fetched for your taste
  pages)", the batch menu's Keep), and Keep promotes them to `user_requested` with no download. Taste-pages songs
  imported before origins (requests from Wed 02 Dec, origins from Sun 06 Dec) had no origin and read as the
  operator's: `node scripts/backfill-taste-origins.js` (dry run; `--apply`) marks a song with no recorded origin
  that a completed taste-pages request names, that no other request (track, album or artist) names, and whose file
  was created after that request. Applied on the PC the same day: 666 songs in 287 albums (2,159 taste-pages songs
  in all after it).
- Same release: **album and artist cards' menus are the song menu for all their songs** (tracks.js `showGroupMenu`:
  Play, Shuffle, Play Next / Later, Add to Playlist, Favorites, Not for me, Keep, Delete, Go to Album / Artist, Song
  Info, Match with MusicBrainz (`App.go('musicbrainz', { trackIds })`), Show in Explorer); a release card in the
  library uses it too, with its Not for me / musicbrainz.org entries at the end. **Delete from Library** read `t.path`
  where library tracks carry `filePath`: every delete was refused as "outside the library folders" (500); the test's
  stand-ins now use `filePath`. **Lyrics credits** end with "With the help of MusicBrainz & LRCLIB" and "A
  **VaultWares** Presentation".
- **Imported torrents keep seeding** (1.40.0; operator Wed 16 Dec 2026): `REMOVE_AFTER_IMPORT` is off by default
  (`true` restores removal right after import). The "Download Folders Clean-up" runnable (05:30 / 17:30) imports a
  torrent still seeding (uploading, stalledUP, queuedUP, forcedUP, checkingUP) and leaves it in qBittorrent; once it is
  done seeding (stoppedUP / pausedUP, or removed by 8082 at its share limit, files kept) the next run takes it out and
  its folders part deletes the files left in `.downloads`.
- **Taste pages are albums and playlists** (1.39.0, desktop 0.29.0; operator Tue 15 Dec 2026: "singles are albums",
  "getting recommended one song feels lackluster"; vault-raggae docs/PLAN-20261215-ALBUMS-AND-PLAYLISTS.md). A row is
  squares (views.js `tasteSquare`): `release` (a MusicBrainz release group, album / EP / single, `V.releaseCard`, cover
  from the Cover Art Archive by `release_mbid`), `album` (a library album, by its `vw_ids`), `playlist` (30 songs
  around one idea, `playlistCard`: an album's look, the songs' collage or the abstract cover, "Playlist · N songs · M
  coming"). Albums and playlists are mixed in the rows; vault-raggae's lone playlists come in a mix row ("Made For You",
  "Mixes To Explore"). A mouse click opens (the album, the playlist as a song list `taste:<page>:<id>` with the songs
  not here greyed out), never plays; a double click on a playlist plays it; its menu: Play, Shuffle, Play Next / Later,
  Open, Save as Playlist. A row title opens the row whole as a grid (`squaresGrid`). A build from before (songs) still
  shows as its songs' albums. The Single songs carousel and `isSingle` (1.37.0) are gone.
- **Row ends instead of horizontal scrollbars** (views.js `edgeRow`, every `.grid--row`): each end
  fades into the background tinted with the dominant colour of the picture under it (`dominant()`, canvas; a picture
  that cannot be read leaves the plain fade); a click moves the row. `SETTINGS.rowEdges`: `arrows` (default, chevrons
  on hover) or `glow` (settings menu "Row ends: …", `body.edges-glow`).
- `POST /requests` for a track or album the library already holds with a weaker origin promotes those songs at once
  (`requestService.promoteInLibrary`: same artist and title / album, case and punctuation ignored) and answers
  `{ inLibrary: true, promoted }` with no download. Artist requests are never matched.
- `node scripts/extras-cost.js` estimates the extras' disk cost from `finish-outcomes.jsonl` (read-only).

## Taste pages

- For You, Discover and New Releases come from vault-raggae's taste profile (`app/music/taste.py` there):
  `GET /api/v1/taste/pages/:page` relays `/v1/taste/default/page/:page` (tailnet only). The desktop app opens For You /
  Discover as track lists (songs matched by `vw_id`; others greyed out with Request) and New Releases as a grid; the web
  UI shows them on Listen Now (songs matched by file path).
- Negative signals (vault-raggae `docs/PLAN-20261201-DYNAMIC-PAGES.md` step 1): skips count only inside generated
  content (For You / Discover / New Releases); `playlist_remove` / `removed` count against a song. **Not for me**
  (song / album / artist, right-click menus; a discreet "Not for me?" after a skip in generated content, at most every
  30 min, settings menu to turn it off) is a history event with a `target`; `GET /api/v1/taste/not-for-me` relays
  the active marks. Marked items leave generated pages only; a later play lifts the mark.
- The web app sends its history too (js/vm-web.js, the same events as the desktop, queued in localStorage). The old
  web UI (src/public/app.js, removed in 1.29.0) sent `artist|title` keys.

## Apple Music library

- `Library.musicdb` is an `hfma` container: AES-128-ECB (key in
  `src/services/apple-musicdb-parser.js`), zlib-compressed, with flat
  length-prefixed chunks. A record chunk (`iama`/`itma`/`iAma`/`lpma`) is
  followed by its `boma` field chunks.
- Playlists are `lpma`: field `200` is the name, field `206` is one entry
  (position at byte 16, track ID at byte 28). Tracks are `itma` (fields 2/3/4 =
  title/album/artist).
- Snapshot lives at `G:\Music\AppleMusic_Backup`; refreshes are incremental via
  `snapshot_index.json` (size + mtime per file).

## The user's own songs (1.54.0, desktop 0.40.0, Sat 26 Dec 2026)

- **An app loads the user's own songs, not the disk.** `GET /api/v1/app/library` (`src/services/app-library.js`; with or without
  `mine=1` since 1.63.0, so iOS 1.1.0 too):
  `items` (theirs), `here` (the others they played, or that a shared playlist holds), `artists` (names shown differently).
  Plays (`listening`) and song options (`playback`) are on each song that has some, absent on the others: never ask
  for a list of songs' plays again.
- **The owner's own**: `origin` user_requested, favourites, songs in a playlist, and songs of their Apple Music library
  (snapshot playlists, plays and favourites, by artist and title). Worked out at each request: origins are read, never
  written, and nothing is deleted. A person's own: their import, favourites and `asked.json` (what they asked for or kept;
  the owner's origins are not touched by it).
- **Everything else is like a song of the catalog, except that it plays.** `appLibrary.middleware()` (server.js) adds
  `here` to the answers that name songs (taste pages, search, radio, album-tracks, duplicates, reviews, tag trial). A new
  route whose answer names songs belongs on that list, or its songs show as missing. It reads objects: `id` / `trackId`,
  `vw_id`, `vw_ids`, `path`, or `artist` and `title`; a bare list of ids is not seen.
- **In the renderer**: `LIB.items` theirs, `LIB.here` the others, `LIB.known()` both; `byId` / `byVw` / `byPath` find both.
  `api()` hands `here` to `LIB.adopt`. `LIB.keep(ids)` when a song becomes theirs (Keep, favourite, playlist). `notMine(item)`
  is the mark. Song words in the search box look through the user's own songs.
- **Keep is one request**: `POST /api/v1/requests/keep { ids }` (1.55.0). By id, so nothing is downloaded by mistake.
- Without `mine`, the route still answers with every song: iOS 1.1.0 needs that until 1.2.0 is installed.
- `src/middleware/compact-json.js` compresses JSON answers over 16 KB (brotli, else gzip); nothing did before.
- The service worker reads the list to its end, tries twice, and says the PC is out of reach only when `/health` does not
  answer either (`x-vm-offline`). A download that broke off, or a PC still indexing, gives the last list (`x-vm-kept`);
  with no list kept yet, the error itself.

## iOS app (ios/, Sun 20 Dec 2026)

- A native SwiftUI app (iOS / iPadOS 26, Liquid Glass, Apple Music's layout in the app's colours) for one vault-music
  server at a time; each tailnet device's server is its own library, playlists, favorites and taste. See
  `ios/README.md` for the routes it calls and the layout.
- Never built here (no Mac): **Build Unsigned iOS App** (`.github/workflows/ios-unsigned-build.yml`) builds the
  unsigned IPA on `macos-26`, `workflow_dispatch` only (the operator starts it; no CI, no push trigger: keep it so).
  That run is the only compile check. `ios/scripts/package-unsigned-ipa.sh` makes the IPA, as in vault-streaming.
- `ios/VaultMusic.xcodeproj/project.pbxproj` is written by hand: a new Swift file needs its file reference, build
  file, group and Sources entries.
- History events from the phone carry `device: ios`, `source: vault-music-ios`.
- **English and French** (app 1.3.0; `ios/README.md`, Languages): the phone's language decides. Every text shown goes in
  `Localizable.xcstrings`, the same French under `fr` and `fr-CA`; a text held in a `String` needs `String(localized:)`.
  Titles vault-raggae or the server writes go in `Server.xcstrings` (`ServerText.swift`). `node tests/ios_strings_test.js`
  checks it all: a missing text gives no build error, only English on the phone. An artist's or album's name is shown with
  `.shownName` ("Unknown Artist" stays English as data).
- The app talks to a server's tailnet address only. Through `music.vaultwares.ca`, the routes behind `tailnetOnly`
  (`src/middleware/tailnet-only.js`), which include the app's `/api/v1/app/library` and the other `/api/v1/app/*`
  routes, refuse the phone: greencloud's nginx forwards the phone's public address. Other routes, such as
  `/health`, `/api/v1/tracks` and `/api/v1/stream/:trackId`, have no such guard. So it is not offered as a
  suggested server, and Save / Connect check a guarded route (`/api/v1/app/info`) after `/health`.
