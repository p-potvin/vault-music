# vault-music — state

Read this first every session; update it before you stop. Keep it under about 200 lines: history goes to
`docs/state/SESSIONS.md` (newest first) or a dated file under `docs/state/`. Hard rules and how each part works are in
`AGENTS.md`.

Owner: agents
Last updated: Fri, 01 Jan 2027 20:40 (Claude Opus 5.6: the iPhone app in French, 1.64.0)

## Mandate

The operator's own music server: the library on Clopeux-Desktop, requests that bring in the right version of each
song, Catalog Matching, Taste pages, the desktop app and the web app. Tailnet only (`music.vaultwares.ca` resolves
to the tailnet; port 8733).

## Not built yet

- **1.64.0** (Fri 01 Jan 2027): iPhone app 1.3.0 in English and French, by the phone's language
  (`ios/README.md`, Languages). Needs a run of Build Unsigned iOS App, its first compile check, then a look on a phone.

## Live now

- **1.63.0** (Wed 30 Dec 2026): every app gets its user's own songs only, also iOS 1.1.0, which asks without `mine=1` and used to get
  the whole disk. No app update needed.
- **1.62.0** (Wed 30 Dec 2026): someone else's device has its own playlists and Requests list; it used to see, and could change, the
  operator's (AGENTS.md, People). The first import from a real iPad came in that day at 12:35 (1,882 songs, 21 playlists).
- **1.61.1** (Wed 30 Dec 2026): requests through music.vaultwares.ca are counted per device, not all as the proxy
  (`TRUSTED_PROXIES`); the `ERR_ERL_UNEXPECTED_X_FORWARDED_FOR` warnings in the log came from that. A device of the home network that
  is not on the tailnet can no longer pass for one with a made-up `X-Forwarded-For`.
- **1.61.0** (Wed 30 Dec 2026): a device named `clopeux-*` on the tailnet is the operator's, any other is someone else's
  (AGENTS.md, People). An iPhone's favourites are also found under their French names, by the server, so iOS 1.1.0 has it too.
- **1.60.1** (Wed 30 Dec 2026): **the 333 wrong online matches were asked again** (operator's yes): 113 corrected, of the 220
  without a safe match, 146 with wrong info now carry their files' own title and artist. 8 wrong covers were taken away (those
  albums have none) and J. Cole's The Fall-Off has its real titles and track numbers (backup `E:\Backups\vault-music-20261230-before-tags`). Backup of the info files as they were:
  `E:\Backups\vault-music-20261230-before-rematch`. That run showed three faults, fixed here: one song matched again renamed its
  whole album to the concert or compilation it was found on (`albumInfo`, `src/services/metadata-service.js`; 26 albums
  given back their own), a song without an artist took anybody's song of that title (now only on the album its file names),
  and a cover was fetched for another album's release (now only for the album the tags name).
- **1.60.0** (Wed 30 Dec 2026): Listen Now's Most played shows its 50 songs as the taste pages' song rows (`songGrid` in
  `views.js`). **musicbrainz.org** is asked once a song, not up to eight times, and an answer counts only when title and artist
  are the song's (`src/musicbrainz/client.js`). Its servers refuse about two requests in three when busy (503, zone `global` or
  `search`): those are sent again after the second it asks for. "Busy" is kept as such and asked again at the next press; "not
  found" only after 30 days, or when the file changed. Of the 795 songs matched online before, 378 have another title or
  artist saved than their tags (some only spelled differently).
- Express API + web app on 8733 (runnable 35), qBittorrent on 8082 (runnable 37), Music Triage (runnable 76) still a
  dry run, Download Folders Clean-up (runnable 92).
- 1.41.0-1.43.0 (Thu 24 Dec 2026): Ask bar and radio; Not for me and skips from every app, and the taste pages without
  them at once; New Releases nudged by the shared taste; song version fixes; Manual Reviews. AGENTS.md has a section
  on each.
- 1.44.0-1.46.0 (Thu 24 Dec 2026): the bugs of daily use (back, late search, sort, menus, artists shown one way), and
  imports matched, given lyrics and embedded by themselves. AGENTS.md has both.
- 1.47.0-1.50.0 (Thu 24 Dec 2026, live 22:39): any album opens, artist page; playlists, sidebar, queue, duplicates; Listen
  Now cards and song rows; credits, lyrics files, word-by-word lyrics. AGENTS.md has a section on each.
- 1.51.0-1.53.0 (Fri 25 Dec 2026, live 03:49): damaged songs fetched again, Tag Trial, people beside the owner, Import from
  Apple Music.
- 1.55.0 (Sat 26 Dec 2026): iOS 1.2.0 written, **not built or run on a device**: own songs only, Search instead of "More",
  Library navigation fixed, new album / playlist / release buttons (ios/README.md). michael starts the build when they want.
  `POST /api/v1/requests/keep`.
- 1.54.0 (Sat 26 Dec 2026): apps load the user's own songs (7,534 of 14,814) with their plays in one 745 KB answer; it was
  11 MB, then 38 requests for the plays. AGENTS.md has a section on it.
- Desktop installer 0.40.1 built on the PC, signed (`desktop\dist\Vault-Music-Setup-0.40.1.exe`), not installed by us; the web app at
  `/app/` has it all.

## In flight

- **Manual Reviews reworked** (1.56.0, desktop 0.41.0, branch `claude/reviews-rework`, Sun 27 Dec 2026): own songs only, answers
  per kind, both files and entries shown; 1,278 left to answer (was 2,814). Do
  not run `fix-song-versions.js --apply` meanwhile: it ignores the answers. Next: make the fixes follow them.
- **iOS**: 1.2.0 was built on Wed, 30 Dec 2026 (12:16), from before 1.61.0: the French names of the favourites list are in the server
  already, in the app's own count with its next build.
- **Own songs in the other apps** (1.54.0): the installed desktop app needs the 0.40.0 installer, and the iOS app its
  1.2.0 build. Until then both load every song, as before.
- **People beside the owner**: tried live against vault-raggae 0.83.0 with a made-up person (121 songs, their own For You and
  history, then removed); the owner's profile, pages, history, marks and settings were unchanged. Owner's devices:
  `data/people/people.json` on the PC. Listening from before 1.53.0 was all filed as the owner's and is left as it is.
- **Tag Trial**: its 100 songs are served; no mark has been saved yet.
- The 13 damaged songs are all replaced and decode whole. The 8 by Live are marked instrumental by vault-raggae's verdict on
  the damaged files: it has to listen to them again before their lyrics are looked up.
- Lyrics whose times belong to another version (107 songs) keep their words only: finding the right times, or making them
  from the audio, is vault-raggae's part and not built.

## Next actions

From `docs/PLAN-20261206-SONG-VERSIONS.md` (its Status table is the detail):

1. After A3: apply the song version fixes, then run the dry run again and look at what is left.
2. To-do 7: `live-own` in `data/triage/versions.json` lists the live takes of the operator's own songs. Requesting the
   studio versions (and removing the live ones) is not built.
3. Files the operator said to rename and move (Disturbed, Young Thug, both in Unknown Artist): not built.
4. iOS app: Ask, radio and artists shown one way are not in the app yet.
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
