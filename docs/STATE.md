# vault-music — state

Read this first every session; update it before you stop. Keep it under about 200 lines: history goes to
`docs/state/SESSIONS.md` (newest first) or a dated file under `docs/state/`. Hard rules and how each part works are in
`AGENTS.md`.

Owner: agents
Last updated: Thu, 24 Dec 2026 18:22 (Claude Opus 5.6, laptop: steps 1 to 3 of PLAN-FROM-THOUGHTS, stopped for the usage limit)

## Mandate

The operator's own music server: the library on Clopeux-Desktop, requests that bring in the right version of each
song, Catalog Matching, Taste pages, the desktop app and the web app. Tailnet only (`music.vaultwares.ca` resolves
to the tailnet; port 8733).

## Live now

- Express API + web app on 8733 (runnable 35), qBittorrent on 8082 (runnable 37), Music Triage (runnable 76) still a
  dry run, Download Folders Clean-up (runnable 92).
- 1.41.0-1.43.0 (Thu 24 Dec 2026): Ask bar and radio; Not for me and skips from every app, and the taste pages without
  them at once; New Releases nudged by the shared taste; song version fixes; Manual Reviews. AGENTS.md has a section
  on each.
- 1.44.0-1.46.0 (Thu 24 Dec 2026): the bugs of daily use (back, late search, sort, menus, artists shown one way), and
  imports matched, given lyrics and embedded by themselves. AGENTS.md has both.
- The desktop app needs its installer (`npm run desktop:dist`, 0.33.0); the web app at `/app/` has them.

## In flight

Steps 1 to 3 of the plan from michael's notes are written; **nothing of 1.44.0-1.48.0 is deployed yet** (the PC still
runs 1.43.1). The PRs are stacked: merge them in this order, each once CodeQL has finished (its Swift job takes ~17 min).

- #83 (1.44.0, daily bugs): merged. #84 (1.45.0, imports matched by themselves, embed retries, iOS http), #85 (1.46.0,
  artists shown one way): ready, step 1.
- #86 (1.47.0, any album opens, artist page): draft, step 2. #87 (1.48.0, playlists, sidebar, queue, duplicates): draft,
  step 3. Both had the light checks only (their tests, a hidden window on a stub server), never the real app.

Next: merge #84 and #85, pull on the PC, `service\restart.ps1` when nothing plays or imports, build the installer
(`npm run desktop:dist`, with the build lock), then #86, then #87 and a second installer. Then steps 4 (Listen Now cards
and song rows, pause icon) and 5 (lyrics): not started; their vault-raggae routes are being built by another agent.

## Next actions

From `docs/PLAN-20261206-SONG-VERSIONS.md` (its Status table is the detail):

1. After A3: apply the song version fixes, then run the dry run again and look at what is left.
2. To-do 7: `live-own` in `data/triage/versions.json` lists the live takes of the operator's own songs. Requesting the
   studio versions (and removing the live ones) is not built.
3. Files the operator said to rename and move (Disturbed, Young Thug, both in Unknown Artist): not built.
4. iOS app: a new build is owed (michael starts it): it fixes "App Transport Security" refusing the server. Ask, radio
   and artists shown one way are not in the app yet.
5. Songs from before 1.45.0 are not matched by themselves: Tag New Songs (Catalog Matching) takes them.

## Operator asks

- **A3 (Thu 24 Dec 2026):** apply the song version fixes? Dry run over 13,887 songs: 398 second copies (1.5 GB) to the
  recycle bin, 16 folders and 342 single songs linked to the edition or recording their length fits, 3 of your review
  answers. Links change `album.json` only. I'd start with `node scripts/fix-song-versions.js --apply
  --only=manual-answer,folder-release`, then `duplicate` after a look at the list, then `single-recording` (the local
  MusicBrainz copy cannot tell a live take filed under the plain title).
- **A2 (Sat 12 Dec 2026):** switch "Music Triage" (runnable 76) to `-Apply` and run `fix-cut-album-folders.js
  --apply`? Since 1.36.0, `--apply` also rewrites YouTube titles (title tag and album.json, file names kept). I'd look
  at one dry-run report's `tag-youtube-title` lines first, then switch. Blocks: every triage repair.
- **A1 (Sun 06 Dec 2026):** step 6, how to tell a clean song already in the library (synced lyrics and loudness on
  the PC, or Deezer's `explicit_lyrics` flag, a new outside service). Blocks: step 6.

## Decisions on record

- Thu 24 Dec 2026, Claude [flag]: skips count for the radio and the pages only in generated content, as the profile
  does; a song queued by hand never counts as our choice. The triage asks musicbrainz.org about at most 60 unknown
  recordings a day, one a second.
- Sat 12 Dec 2026, michael: "keep skipping live versions of the songs": a live release stays out even when it is the
  only one found. Agents merge their own PRs.
- Sat 12 Dec 2026, Claude [flag]: a live or clean release is left out even when it is the only candidate (the
  request then tries the album or fails, rather than bringing in the wrong version). Explicit only breaks a seeders
  tie. "dirty" alone is not read as explicit. A YouTube download gets 20 s or 10 % of duration slack. Song kind is
  stored only when set by hand (`pipeline.kind`); otherwise `PODCAST_ARTISTS` (default "Alan Watts") decides.
- Sun 06 Dec 2026, operator: steps 2 and 3 approved as written; live versions in the library are mistakes; Alan
  Watts is a podcast; a Manual Reviews tab replaces review text files (PLAN-20261206-SONG-VERSIONS.md, operator notes).
