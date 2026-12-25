# vault-music — state

Read this first every session; update it before you stop. Keep it under about 200 lines: history goes to
`docs/state/SESSIONS.md` (newest first) or a dated file under `docs/state/`. Hard rules and how each part works are in
`AGENTS.md`.

Owner: agents
Last updated: Thu, 24 Dec 2026 23:52 (Claude Opus 5.6, laptop: damaged songs, Tag Trial)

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
- 1.47.0-1.50.0 (Thu 24 Dec 2026, live 22:39): any album opens, artist page; playlists, sidebar, queue, duplicates; Listen
  Now cards and song rows; credits, lyrics files, word-by-word lyrics. AGENTS.md has a section on each.
- Desktop installer 0.37.0 (steps 1 to 5) built on the PC (`desktop\dist\Vault-Music-Setup-0.37.0.exe`), not installed by us; the web app at
  `/app/` has it all.

## In flight

- **13 damaged songs** (list in vault-raggae's docs/STATE.md; `replace` requests, 1.51.0). At 23:52 on Thu, 24 Dec 2026 nine
  were replaced and checked (decode whole, same path, `vw.id`, sidecar and origin): American Woman, Thinking Out Loud,
  Leaving Nara, and Track01, 07, 08, 09, 10, 12 (Throwing Copper). The other four files are as they were:
  - Bombtrack (Demo), request 289079a9: downloading; the server finishes it, or tries other releases, by itself.
  - Like Toy Soldiers, 2dd8c4ec: the only release found is the damaged file itself (`not-found`).
  - Track03 and Track04 (The Beauty of Gray, Brothers Unaware, from Mental Jewelry), 8dd55e25: `failed`, qBittorrent answered
    409 (it already has the only release found, whose files carry no titles). Next: a release of Mental Jewelry alone.
  - Before restarting the server: no `*.vwtmp.m4a` / `.vwtmp.mp3` under `G:\Music` (a replacement in hand). A few old
    `.vwtmp.m4a.json` sidecars there are leftovers of earlier encodes.
- **Tag Trial** (1.52.0, #92): written, tested on a stub. Hidden until vault-raggae's trial routes are live: then try it once.
  It needs the desktop installer 0.38.0.
- **Step 8, import from Apple Music** (michael, 24 Dec 2026: no paid account, no web sign-in, no passwords, no Spotify): not
  started. Known so far:
  - vault-raggae's history (`app/history.py`) has no profile: every event is michael's, and `/v1/taste/{profile}` builds from
    that one store. A person's import needs a `profile` on events and on what reads them; ask for that contract first.
  - `apple-music-local` serves one snapshot (`APPLE_MUSIC_BACKUP_DIR`) to every caller: imports need an owner.
  - iPhone: `NSAppleMusicUsageDescription` and `MPMediaLibrary.requestAuthorization` are needed. Whether any entitlement
    is, and what `rating` gives for favourites, is still to be read in Apple's documentation.
  - The iOS part goes into the same pending build as the http fix; michael starts it.
- Lyrics whose times belong to another version (107 songs) keep their words only: finding the right times, or making them
  from the audio, is vault-raggae's part and not built.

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
