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
- Start/stop the service: `service/start.ps1` / `service/stop.ps1`.
- Register the VaultMusic task: `service/install-task.ps1`.

## Service layout

- `VaultMusic` task → `service/start-service.ps1`, which now also launches the
  dedicated qBittorrent instance before starting the API.
- `VaultStreaming-qBittorrent` (runnable 37) → isolated qBittorrent profile
  `%LOCALAPPDATA%\qBittorrent_VaultStreaming` (the one holding the music torrents), WebUI on **8082**;
  `service/start-qbittorrent.ps1` starts the same profile when it is not running. A stale profile under
  `%APPDATA%\qBittorrent_VaultStreaming` was started from there until Wed 02 Dec 2026: started first at login, it
  took 8082 and the real instance's WebUI failed to bind. The user's own qBittorrent runs separately on **8081** —
  never target 8081 from app code.
- `VaultMusic-AppleMusicRefresh` task → `service/refresh-apple-music-snapshot.ps1`,
  daily at 11:00 with a 30 minute cap.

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
  `desktop/dist/Vault-Music-Setup-<version>.exe`.
- The album folder writing (cover, album.nfo / artist.nfo, album.json) is `MetadataService.writeAlbum`, shared with
  `populateLibrary` (`POST /api/v1/metadata/populate`, kept for the web UI and the post-download tagging).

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
    in `finish-outcomes.jsonl` without errors is never imported twice; partial ones are listed and left. An entry
    holding only song sidecars (`<song>.<ext>.json`) whose song is gone is deleted (operator, Sun 06 Dec 2026: the
    hourly scan writes a new sidecar for a song that has none); anything else inside keeps the entry.
  - `parts` (body, a list) limits a run to some of finished / incomplete / stuck (left out: all three; an empty list
    or one naming no part is refused with 400 and does nothing in `run`, never read as "all"); the Downloads tab has a tick per
    part, stuck unticked by default (the operator waits for the request-origin phase before retrying stuck albums),
    and Apply does exactly the parts the preview showed.
  - **stuck:** stalled (or `metaDL`) for 1 h, or under 100 % 2 h after it was added. Removed with its partial files, and
    its request searched again without that release (`triage reject`). After 2 stuck retries (`stuckRetries`) the
    request fails instead. A request whose other release is downloading normally is left to it. A request that is
    already done or failed: the torrent is removed with its partial files, and the request is left as it is. A *stuck* torrent no request owns (added by hand) is listed only; a finished
    one goes through **finished** above.
- The Downloads tab: "Preview clean-up", then "Apply" (asks first). The qBittorrent list is folded with its count. The
  finished imports are listed at the bottom of Catalog Matching.
- `GET /api/v1/requests?limit=50&offset=0`: newest first, with `total`. The Requests tab loads 50 more as it scrolls.
  The table has fixed column widths, so long names wrap instead of overflowing.
- `POST /api/v1/requests/:id/retry {kind, artist, album?, title?}`: a `not-found`, `failed` or `cancelled` request,
  edited in the Retry dialog, is searched again under the same id. Its earlier attempt is kept in `history`.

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
  accents off, `# vault-music — agent notes

Local music server: Express API + static frontend on port 8733, fronted by
greencloud nginx at `https://music.vaultwares.ca` and the tailnet at
`100.71.101.21:8733`.

## Commands

- Run tests: `npm test` (runs `tests/run_tests.js`, all suites).
- Single suite: `node tests/<suite>_test.js`.
- Tests need ffmpeg / ffprobe on PATH and nothing else (no G:\Music, no gateway): a suite that loads the whole
  server and indexes its own files requires `tests/helpers/fixture-library.js` first (local mode, its own folder);
  a router or service built in a test passes `remote: false` when it is about the local / relay path. Without that,
  a machine with no local library puts the server in remote mode and the test indexes nothing.
- Start/stop the service: `service/start.ps1` / `service/stop.ps1`.
- Register the VaultMusic task: `service/install-task.ps1`.

## Service layout

- `VaultMusic` task → `service/start-service.ps1`, which now also launches the
  dedicated qBittorrent instance before starting the API.
- `VaultStreaming-qBittorrent` (runnable 37) → isolated qBittorrent profile
  `%LOCALAPPDATA%\qBittorrent_VaultStreaming` (the one holding the music torrents), WebUI on **8082**;
  `service/start-qbittorrent.ps1` starts the same profile when it is not running. A stale profile under
  `%APPDATA%\qBittorrent_VaultStreaming` was started from there until Wed 02 Dec 2026: started first at login, it
  took 8082 and the real instance's WebUI failed to bind. The user's own qBittorrent runs separately on **8081** —
  never target 8081 from app code.
- `VaultMusic-AppleMusicRefresh` task → `service/refresh-apple-music-snapshot.ps1`,
  daily at 11:00 with a 30 minute cap.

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
  `desktop/dist/Vault-Music-Setup-<version>.exe`.
- The album folder writing (cover, album.nfo / artist.nfo, album.json) is `MetadataService.writeAlbum`, shared with
  `populateLibrary` (`POST /api/v1/metadata/populate`, kept for the web UI and the post-download tagging).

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
    in `finish-outcomes.jsonl` without errors is never imported twice; partial ones are listed and left. An entry
    holding only song sidecars (`<song>.<ext>.json`) whose song is gone is deleted (operator, Sun 06 Dec 2026: the
    hourly scan writes a new sidecar for a song that has none); anything else inside keeps the entry.
  - `parts` (body, a list) limits a run to some of finished / incomplete / stuck; the Downloads tab has a tick per
    part, stuck unticked by default (the operator waits for the request-origin phase before retrying stuck albums),
    and Apply does exactly the parts the preview showed.
  - **stuck:** stalled (or `metaDL`) for 1 h, or under 100 % 2 h after it was added. Removed with its partial files, and
    its request searched again without that release (`triage reject`). After 2 stuck retries (`stuckRetries`) the
    request fails instead. A request whose other release is downloading normally is left to it. A request that is
    already done or failed: the torrent is removed with its partial files, and the request is left as it is. A *stuck* torrent no request owns (added by hand) is listed only; a finished
    one goes through **finished** above.
- The Downloads tab: "Preview clean-up", then "Apply" (asks first). The qBittorrent list is folded with its count. The
  finished imports are listed at the bottom of Catalog Matching.
- `GET /api/v1/requests?limit=50&offset=0`: newest first, with `total`. The Requests tab loads 50 more as it scrolls.
  The table has fixed column widths, so long names wrap instead of overflowing.
- `POST /api/v1/requests/:id/retry {kind, artist, album?, title?}`: a `not-found`, `failed` or `cancelled` request,
  edited in the Retry dialog, is searched again under the same id. Its earlier attempt is kept in `history`.

 as `s`, `&` / `'n'` as `and`, letters of every script kept. `groupKey` falls back to the lower-case
  name when there is no letter (the band `!!!`).
- Users: request matching (`request-service._key`), the MusicBrainz local copy (`local-db.norm`), the reconstructor,
  the tag check, the library's artist and album grouping, and the desktop app's `normKey` (a copy, in the renderer).
- The library groups artists by `groupKey` and shows the most common spelling (`artist.spellings` lists all). On the
  PC, 16 artists (631 songs) and 10 albums (101 songs) had been split by letter case alone.
- vault-raggae's `matchkeys.fold` is left as it is: already case- and accent-safe, and its keys are stored, so
  adding `# vault-music — agent notes

Local music server: Express API + static frontend on port 8733, fronted by
greencloud nginx at `https://music.vaultwares.ca` and the tailnet at
`100.71.101.21:8733`.

## Commands

- Run tests: `npm test` (runs `tests/run_tests.js`, all suites).
- Single suite: `node tests/<suite>_test.js`.
- Tests need ffmpeg / ffprobe on PATH and nothing else (no G:\Music, no gateway): a suite that loads the whole
  server and indexes its own files requires `tests/helpers/fixture-library.js` first (local mode, its own folder);
  a router or service built in a test passes `remote: false` when it is about the local / relay path. Without that,
  a machine with no local library puts the server in remote mode and the test indexes nothing.
- Start/stop the service: `service/start.ps1` / `service/stop.ps1`.
- Register the VaultMusic task: `service/install-task.ps1`.

## Service layout

- `VaultMusic` task → `service/start-service.ps1`, which now also launches the
  dedicated qBittorrent instance before starting the API.
- `VaultStreaming-qBittorrent` (runnable 37) → isolated qBittorrent profile
  `%LOCALAPPDATA%\qBittorrent_VaultStreaming` (the one holding the music torrents), WebUI on **8082**;
  `service/start-qbittorrent.ps1` starts the same profile when it is not running. A stale profile under
  `%APPDATA%\qBittorrent_VaultStreaming` was started from there until Wed 02 Dec 2026: started first at login, it
  took 8082 and the real instance's WebUI failed to bind. The user's own qBittorrent runs separately on **8081** —
  never target 8081 from app code.
- `VaultMusic-AppleMusicRefresh` task → `service/refresh-apple-music-snapshot.ps1`,
  daily at 11:00 with a 30 minute cap.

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
  `desktop/dist/Vault-Music-Setup-<version>.exe`.
- The album folder writing (cover, album.nfo / artist.nfo, album.json) is `MetadataService.writeAlbum`, shared with
  `populateLibrary` (`POST /api/v1/metadata/populate`, kept for the web UI and the post-download tagging).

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
    in `finish-outcomes.jsonl` without errors is never imported twice; partial ones are listed and left. An entry
    holding only song sidecars (`<song>.<ext>.json`) whose song is gone is deleted (operator, Sun 06 Dec 2026: the
    hourly scan writes a new sidecar for a song that has none); anything else inside keeps the entry.
  - `parts` (body, a list) limits a run to some of finished / incomplete / stuck; the Downloads tab has a tick per
    part, stuck unticked by default (the operator waits for the request-origin phase before retrying stuck albums),
    and Apply does exactly the parts the preview showed.
  - **stuck:** stalled (or `metaDL`) for 1 h, or under 100 % 2 h after it was added. Removed with its partial files, and
    its request searched again without that release (`triage reject`). After 2 stuck retries (`stuckRetries`) the
    request fails instead. A request whose other release is downloading normally is left to it. A request that is
    already done or failed: the torrent is removed with its partial files, and the request is left as it is. A *stuck* torrent no request owns (added by hand) is listed only; a finished
    one goes through **finished** above.
- The Downloads tab: "Preview clean-up", then "Apply" (asks first). The qBittorrent list is folded with its count. The
  finished imports are listed at the bottom of Catalog Matching.
- `GET /api/v1/requests?limit=50&offset=0`: newest first, with `total`. The Requests tab loads 50 more as it scrolls.
  The table has fixed column widths, so long names wrap instead of overflowing.
- `POST /api/v1/requests/:id/retry {kind, artist, album?, title?}`: a `not-found`, `failed` or `cancelled` request,
  edited in the Retry dialog, is searched again under the same id. Its earlier attempt is kept in `history`.

 -> `s` there would need a rebuild.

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
- The web UI sends its history too (`src/public/app.js`: play / skip / end / favourites, queued in localStorage,
  `artist|title` keys since its tracks carry no `vw_id`).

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
