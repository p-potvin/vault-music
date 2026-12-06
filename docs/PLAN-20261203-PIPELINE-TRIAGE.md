# Music download pipeline: audit (Thu 03 Dec 2026) and a daily triage job

The operator asked to verify the pipeline end to end:

1. a request downloads two releases at once;
2. the slower one is deleted;
3. the finished one is matched against the catalog;
4. its torrent is removed from qBittorrent;
5. its files are compressed;
6. its songs are embedded with CLaMP 3, including the songs of the torrent that were not asked for;
7. a missing cover is fetched;
8. the cover is embedded in the file.

The worry: songs that never get embedded, and clean-ups that fail and leave files behind.
This is what the live system showed, step by step, and what a daily job should repair.

## What was measured

Sources: qBittorrent's 259 music torrents, vault-music's request store, the finish hook's log, vault-raggae's
stores. Read on Thu 03 Dec 2026 between 05:00 and 07:30.

| Step | Status | Evidence |
|---|---|---|
| 1. Two releases per request | works | `vmreq-<id>-1/-2` tags on every request's torrents |
| 2. The slower one deleted | **fails without a trace** | `qbit.remove(...).catch(() => {})` everywhere. A release marked dropped whose deletion failed blocked its request ("Jump Around", "LOVE.": `downloading` for over a day beside a complete release). Fixed in #27 |
| 3. Matched against the catalog | **weak** | a track request accepted "Nirvana … 2160p HDR DTS-HD" (a video) as a "single / title match". It is marked `completed`, but there is no audio in it, so nothing was imported and the torrent stays forever |
| 4. Torrent removed | **only for imported torrents** | `cleanup()` removes only `vm-imported` torrents that reached their seeding limits (ratio 2 / 24 h). 21 complete music torrents have no `vm-imported` tag and are never removed: lost races, 7 Gorillaz albums added by hand, the video above |
| 5. Compressed | works | AAC 128k when it saves space. No errors in the hook log |
| 6a. Library songs embedded | **late, not lost** | 542 of 2,970 library songs (18 %) had no CLaMP 3 vector. The per-import call skips files the media index has not seen yet (Media Watch / Sync run hourly), so they wait for the daily backfill (yesterday's: 768 of 769) |
| 6b. Extras embedded | **can be lost** | sent once, run in the background with errors dropped (`lambda m: None`), no retry, no backfill. "accepted" in the reply does not mean embedded. 2,304 items posted in 3 days; 1,020 extras in the store in total |
| 7. Missing cover fetched | **not done anywhere** | 1,167 of 3,388 library songs (34 %) have no artwork (embedded or beside the file). Nothing looks at `G:\Catalogs\covers` (the catalog's 600 px covers by release MBID) |
| 8. Cover embedded | **only copied** | compression copies an existing cover. Nothing embeds a fetched one |
| Leftovers | **accumulate** | `G:\Music\.incomplete`: 16 entries that belong to no torrent (1.82 GB, the oldest from 30 Nov). `G:\Music\.downloads`: 199 (0.53 GB, mostly `.parts` files and folders of removed torrents) |
| Hook errors | **invisible** | six `400` in `data/torrent-finished.log` since Wed 02 Dec, with no reason recorded (logged since #27) |

Also found on the way:
- qBittorrent crashed twice on Wed 02 Dec (5.3.1, 0xCFFFFFFF and 0xC0000409) and stayed down 3 h 20 min. It now restarts by itself (vault-qbit#5, runnable 37 = server).
- Lyrics were never fetched for songs added after 04 Nov (the LRCLIB key file name, vault-raggae 0.44.36).

## The daily triage job (proposal)

A runnable, **"Music Triage"**, daily at 07:45 (before Music Drop at 08:15, away from :00 / :30). One process, one log line
per action, a summary JSON. It **repairs** what the event-driven path missed and **reports** the rest. Each part can run
dry (`--dry-run`), and the first runs are dry until the operator has read their reports.

### Part 1: qBittorrent and the request store agree

For each music torrent and each request:

- **Complete, not `vm-imported`, belongs to a request with no winner** → hand it to the finish hook again (the #27 path).
- **Complete, not `vm-imported`, its request already won with another release** → delete it with its files (the deletion that failed).
- **Complete, `vm-imported` failed (no audio file in it: a video, a booklet)** → mark the request `failed` with the reason, delete the torrent, and search the next release.
- **Complete, no request, not `vm-imported`** (added by hand) → import it through the finish hook once. If that imports nothing, report it.
- **Request `downloading` for more than 48 h** with every release stalled → fail it with the reason (today only `metaDL` releases are given up).
- **Request `completed` whose winner is not in qBittorrent and was never imported** → reopen it (`queued`).

### Part 2: files nobody owns

- In `.incomplete` and `.downloads`, an entry that no torrent's content path covers, untouched for 24 h → recycle bin, not a hard delete. The first runs only list them.
- Empty folders under `.downloads` → removed.
- `.parts` files whose torrent hash is not in qBittorrent → recycle bin.

### Part 3: everything embedded

- **Library songs without a CLaMP 3 vector** → `app.music.songs backfill` (already daily in Music Drop). The triage only reports the count, so a growing backlog shows.
- **Extras before deletion:** `cleanup()` stops deleting an imported torrent until its extras are in `songs` (`in_library = false`, by path). The torrent keeps seeding meanwhile, and the triage re-posts the missing ones. This needs:
  - vault-raggae to answer which of a list of paths are embedded (`POST /v1/songs/embedded {paths}`);
  - `/v1/songs/ingest` to record failures (a small `songs_ingest_failures` table), so "accepted" is no longer the only signal.
- **Lyrics:** report library songs never checked. The cause today was the key; this catches the next one.

### Part 4: covers

- For an album folder with no picture (embedded or `cover.jpg`), the release's MBID comes from the tags or the catalog match.
  - If `G:\Catalogs\covers\600\<mbid[:2]>\<mbid>.jpg` exists → copy it as `cover.jpg` and embed it (`attached_pic`, ffmpeg stream copy of the audio, the same rule as compression).
  - If it does not exist → queue the MBID for the next covers run (Cover Art Archive, the existing 250 ms rule). Never fetch from the triage itself.
- Then `app.music.meta --execute` picks the art up for `/v1/music/art`.

### Part 5: the report

One summary a day in `data/triage/<date>.json`, plus one line in vault-raggae's STATE.md "Live now":
- counts per finding;
- the actions taken;
- what was left for the operator, e.g. a torrent that holds no audio, or an entry too new to recycle.

A count that grows two days in a row is flagged.

## Order of work

1. #27 (adoption + logged hook errors).
2. Part 1 and Part 2, dry run, for a week.
3. The vault-raggae side of Part 3: `/v1/songs/embedded`, ingest failures recorded. Then `cleanup()` waits for the extras.
4. Part 4, covers: copy and embed from `G:\Catalogs\covers`, queue the misses.
5. Part 1 and Part 2 actions switched on, after the operator has read the dry runs.

## Status (Sat 05 Dec 2026 19:30)

- Step 1 (#27): done.
- Step 2: the "Music Triage" runnable (76) runs the dry run daily at 07:45 from Sun 06 Dec (#36, #37).
- Step 3: vault-raggae 0.52.0 (#206) answers `POST /v1/songs/embedded` and keeps ingest failures
  (`GET /v1/songs/failures`); vault-music 1.15.0's `cleanup()` waits for a torrent's extras (4 days at most).
- Step 4: covers in the triage (Part 4); Music Drop's new covers step asks the Cover Art Archive for the misses
  (no cap: operator, CAA has no rate limit). First dry run on the PC: 334 album folders (1,501 songs) have a
  picture beside them but not in them, 30 lack `cover.jpg`, 31 releases have no kept cover yet, 5 no release,
  81 "Unknown Album" folders left alone.
- Part 3 backlog (vault-music 1.15.1, vault-raggae 0.52.1 `GET /v1/songs/backlog`): library songs without a CLaMP 3
  vector and never looked up for lyrics are counted daily (Sat 05 Dec 21:50: 5,085 songs, 138 not embedded, 133 lyrics
  unchecked) and flagged when growing two days in a row. Library files only: `/v1/music/summary` also counts rows of
  deleted downloads.
- Part 5: the daily summary is `data/triage/<date>.json` (and the runnable's log). The line in vault-raggae's STATE.md
  is left out: a daily job committing to a tracked doc would churn the repo; the report is the record.
- Part 6 (operator's Q4): imported songs' tags and duration checked against their MusicBrainz recording, reported.
- Step 5: the actions are built (`--apply`, tested on copies on the PC: m4a / mp3 embedding, recycle bin). The
  runnable stays dry until the operator says go after reading the reports; then add `-Apply` to runnable 76.

Earlier notes:

- Step 2 started: `node scripts/triage.js` (vault-music 1.14.0) runs Parts 1 and 2 as a dry run and writes
  `data/triage/<date>.json`. Scheduled as the "Music Triage" runnable (daily 07:45, `service/run-triage.ps1`, dry)
  from vault-music 1.14.1. Every finished import is now recorded in `data/finish-outcomes.jsonl`:
  the hook's log missed the poll's imports, so "winner gone and never imported" could not be told apart from
  "imported by the poll".
- First dry run on the live PC (Sat 05 Dec 2026 16:18), 597 findings:

| Kind | Count | What it is |
|---|---|---|
| `winner-not-imported` | 16 | won its race, import ended with file errors (Rancid: 16 files, 11 errors) or the hook got a 400, so never tagged `vm-imported` and never retried |
| `winner-gone-unknown` | 15 | completed, winner gone from qBittorrent, import not recorded: check the library |
| `stalled-request` | 36 | `downloading` for over 48 h with nothing moving; most have no torrent in qBittorrent at all (NOFX, 153 h) |
| `hand-added` | 7 | the Gorillaz albums: the hook skipped them while their category was empty |
| `no-audio` | 2 | the Nirvana 2160p video, a KT Tunstall `.mpg` |
| `unclaimed` / `lost-race` | 1 / 1 | Brother Ali (hook 400), Dua Lipa FLAC (loser not deleted) |
| `orphan` | 219 | no torrent owns it, untouched 24 h: 2.26 GB |
| `orphan-too-new` | 299 | no torrent owns it, touched in the last 24 h. qBittorrent held 259 music torrents on Thu, 107 now: their folders stayed in `.downloads` |
| `empty-folder` | 1 | |

## Operator decisions (Sat 05 Dec 2026)

1. Orphaned files go to the **recycle bin** (no hard delete).
2. Torrents the operator adds by other means (category `music`, no request) **are picked up**: the triage imports them
   once through the finish hook.
3. Covers are **embedded into every song file** (audio stream copied) **and** written as `cover.jpg` beside them.
4. Actions are **built now, the daily job stays dry** until the operator says go after reading the reports.

5. Imported songs **are checked against MusicBrainz** (title, artist, duration ±5 s), mismatches reported: Part 6.

### Part 6: imported songs against MusicBrainz (vault-music 1.16.0)

Each song an album.json lists is compared with its `recordingMbid` in vault-raggae's MusicBrainz store: its title
(folded: accents, case, punctuation, "&" / "and", a featured artist; one title may add version suffixes such as
"(Remastered 2011)" to the other, two different suffixes differ), its artist (either credit holds the other's first
name) and its duration, more than 5 s apart flagged. Report only: a mismatch is a wrong match (Max Richter's *Solo Piano Music* tagged with
Jeroen van Veen's recordings), another version (a remaster, a live take, a radio edit) or a file from a video. First
run on the PC (Sat 05 Dec 2026 23:30): 4,906 songs, 735 `tag-mismatch` (406 duration only, 148 title only, 19 artist
only, 162 several), 18 `tag-recording-unknown`, in 297 folders. Many title-only ones are files whose title tag still
carries the video's name ("Artist - Song [version officielle]").
