# vault-music — state

Read this first every session; update it before you stop. Keep it under about 200 lines: history goes to
`docs/state/SESSIONS.md` (newest first) or a dated file under `docs/state/`. Hard rules and how each part works are in
`AGENTS.md`.

Owner: agents
Last updated: Sun, 13 Dec 2026 01:00 (Claude Opus 5.5, cloud session: service scripts by runnable id)

## Mandate

The operator's own music server: the library on Clopeux-Desktop, requests that bring in the right version of each
song, Catalog Matching, Taste pages, the desktop app and the web app. Tailnet only (`music.vaultwares.ca` resolves
to the tailnet; port 8733).

## Live now

- 1.36.0 on `main` (this file was started with it); 1.36.1 in flight. Express API + web app on 8733, `VaultMusic` service, qBittorrent
  on 8082 (runnable 37), Music Triage (runnable 76) still a dry run.
- Not verified on the PC from the cloud session: the 1.36.0 changes are covered by `tests/song_versions_test.js`.

## In flight

- **Service scripts by runnable id (Sun 13 Dec, 1.36.1, PR open):** `service/start.ps1`, `stop.ps1`, `status.ps1`
  and the new `restart.ps1` drive the VaultMusic runnable (35) through the runner API, by id with a check that it
  runs `start-service.ps1` (`service/runnables.ps1`); `task.ps1` removed. Written in the cloud (no PowerShell there),
  not run: on the PC after merge, pull and run `service\status.ps1` then `service\restart.ps1` once.

## Next actions

From `docs/PLAN-20261206-SONG-VERSIONS.md` (its Status table is the detail):

1. To-do 2: apply the operator's manual-review answers (Otis Redding, Pop Smoke, shinigami, Disturbed, Young Thug).
2. To-do 4: `tag-recording-unknown` looked up on musicbrainz.org before it is reported (1 request a second).
3. Steps 2-3: re-match whole folders, then single songs, by duration (`--apply`).
4. Step 4: duplicates in one folder (report-only until `--apply`).
5. To-do 7: live versions of the operator's own songs replaced by studio versions.
6. To-do 8: the Manual Reviews tab under Tools.

Outside that plan:

7. `service/install-task.ps1` and `install-apple-music-refresh.ps1` still register Windows scheduled tasks; since Sun
   29 Nov 2026 VaultMusic (35) and Apple Music Refresh (36) run as runnables. Remove them or turn them into notes
   (start / stop / restart / status moved to the runner API in 1.36.1).

## Operator asks

- **A2 (Sat 12 Dec 2026):** switch "Music Triage" (runnable 76) to `-Apply` and run `fix-cut-album-folders.js
  --apply`? Since 1.36.0, `--apply` also rewrites YouTube titles (title tag and album.json, file names kept). I'd look
  at one dry-run report's `tag-youtube-title` lines first, then switch. Blocks: every triage repair.
- **A1 (Sun 06 Dec 2026):** step 6, how to tell a clean song already in the library (synced lyrics and loudness on
  the PC, or Deezer's `explicit_lyrics` flag, a new outside service). Blocks: step 6.

## Decisions on record

- Sat 12 Dec 2026, michael: "keep skipping live versions of the songs": a live release stays out even when it is the
  only one found. Agents merge their own PRs.
- Sat 12 Dec 2026, Claude [flag]: a live or clean release is left out even when it is the only candidate (the
  request then tries the album or fails, rather than bringing in the wrong version). Explicit only breaks a seeders
  tie. "dirty" alone is not read as explicit. A YouTube download gets 20 s or 10 % of duration slack. Song kind is
  stored only when set by hand (`pipeline.kind`); otherwise `PODCAST_ARTISTS` (default "Alan Watts") decides.
- Sun 06 Dec 2026, operator: steps 2 and 3 approved as written; live versions in the library are mistakes; Alan
  Watts is a podcast; a Manual Reviews tab replaces review text files (PLAN-20261206-SONG-VERSIONS.md, operator notes).
