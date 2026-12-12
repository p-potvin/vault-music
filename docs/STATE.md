# vault-music — state

Read this first every session; update it before you stop. Keep it under about 200 lines: history goes to
`docs/state/SESSIONS.md` (newest first) or a dated file under `docs/state/`. Hard rules and how each part works are in
`AGENTS.md`.

Owner: agents
Last updated: Sat, 12 Dec 2026 14:10 (Claude, cloud session for the plans-watchdog channel)

## Mandate

The operator's own music server: the library on Clopeux-Desktop, requests that bring in the right version of each
song, Catalog Matching, Taste pages, the desktop app and the web app. Tailnet only (`music.vaultwares.ca` resolves
to the tailnet; port 8733).

## Live now

- 1.36.0 on `main` (this file was started with it). Express API + web app on 8733, `VaultMusic` service, qBittorrent
  on 8082 (runnable 37), Music Triage (runnable 76) still a dry run.
- Not verified on the PC from the cloud session: the 1.36.0 changes are covered by `tests/song_versions_test.js`.

## In flight

- None.

## Next actions

From `docs/PLAN-20261206-SONG-VERSIONS.md` (its Status table is the detail):

1. To-do 2: apply the operator's manual-review answers (Otis Redding, Pop Smoke, shinigami, Disturbed, Young Thug).
2. To-do 4: `tag-recording-unknown` looked up on musicbrainz.org before it is reported (1 request a second).
3. Steps 2-3: re-match whole folders, then single songs, by duration (`--apply`).
4. Step 4: duplicates in one folder (report-only until `--apply`).
5. To-do 7: live versions of the operator's own songs replaced by studio versions.
6. To-do 8: the Manual Reviews tab under Tools.

Outside that plan:

7. `service/start.ps1`, `stop.ps1`, `status.ps1`, `task.ps1`, `install-task.ps1` and
   `install-apple-music-refresh.ps1` still start, stop and register Windows scheduled tasks. Since Sun 29 Nov 2026
   VaultMusic runs as a runnable and the old tasks stay disabled on purpose: point these scripts at the runner API
   (`127.0.0.1:8760`) or remove them (AGENTS.md already says not to run them).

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
