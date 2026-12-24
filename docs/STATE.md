# vault-music — state

Read this first every session; update it before you stop. Keep it under about 200 lines: history goes to
`docs/state/SESSIONS.md` (newest first) or a dated file under `docs/state/`. Hard rules and how each part works are in
`AGENTS.md`.

Owner: agents
Last updated: Thu, 24 Dec 2026 23:05 (Claude Opus 5.6, laptop: Ask, radio, taste, song version fixes)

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
- The desktop app needs a new installer for these (0.31.0, `npm run desktop:dist`); the web app at `/app/` has them.

## In flight

- vault-raggae#259 (shared taste groups): until it is live, New Releases stay as built (the route answers 404).

## Next actions

From `docs/PLAN-20261206-SONG-VERSIONS.md` (its Status table is the detail):

1. After A3: apply the song version fixes, then run the dry run again and look at what is left.
2. To-do 7: `live-own` in `data/triage/versions.json` lists the live takes of the operator's own songs. Requesting the
   studio versions (and removing the live ones) is not built.
3. Files the operator said to rename and move (Disturbed, Young Thug, both in Unknown Artist): not built.
4. vault-raggae: accept `source: vault-music-ios` and `device: ios` in `app/history.py`; `forStore` in
   `src/routes/history.js` can then go.
5. iOS app: Ask and radio (the routes are there).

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
  does; a song queued by hand never counts as our choice. Phone events are stored as `vault-music-web` / `phone`,
  because vault-raggae's store refuses `vault-music-ios`. The triage asks musicbrainz.org about at most 60 unknown
  recordings a day, one a second.
- Sat 12 Dec 2026, michael: "keep skipping live versions of the songs": a live release stays out even when it is the
  only one found. Agents merge their own PRs.
- Sat 12 Dec 2026, Claude [flag]: a live or clean release is left out even when it is the only candidate (the
  request then tries the album or fails, rather than bringing in the wrong version). Explicit only breaks a seeders
  tie. "dirty" alone is not read as explicit. A YouTube download gets 20 s or 10 % of duration slack. Song kind is
  stored only when set by hand (`pipeline.kind`); otherwise `PODCAST_ARTISTS` (default "Alan Watts") decides.
- Sun 06 Dec 2026, operator: steps 2 and 3 approved as written; live versions in the library are mistakes; Alan
  Watts is a podcast; a Manual Reviews tab replaces review text files (PLAN-20261206-SONG-VERSIONS.md, operator notes).
