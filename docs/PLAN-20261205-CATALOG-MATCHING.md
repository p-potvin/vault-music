# Plan: Catalog Matching, torrent clean-up, request origins, search syntax (Sat 05 Dec 2026)

The operator's list of Sat 05 Dec 2026, ordered, with what was measured first. Each phase is one PR (or two) on its
own branch, merged before the next starts, except where noted. Phase 1 is the priority.

## What the live system shows (read Sat 05 Dec 2026)

| Thing | State |
|---|---|
| qBittorrent (8082) | 141 music torrents, all saving to `G:\Music\.downloads`: 68 at 100 % sitting there (40 `stoppedUP`, 28 `stalledUP`), 44 `stalledDL` (0-94 %), 21 `metaDL` (no metadata yet), 8 `forcedDL` |
| `G:\Music\.downloads` | 523 entries |
| `G:\Music\.incomplete` | 40 entries, 3.2 GB; most are finished downloads that never left it |
| Extras (tracks of a torrent nobody asked for) | `request-service.splitFiles` keeps the asked-for files; the rest are embedded, then **deleted with the torrent** |
| Instrumental detection | none from audio. CLaMP 3 gives a vector, not a vocals flag. `sung` (vault-raggae `app/music/index.py`) comes from synced lyric timestamps; "instrumental" only from LRCLIB's flag. Every other song with no lyrics stays `missing` and is asked again every `LRCLIB_RETRY_DAYS` |
| Case matching | vault-music's `norm()` lowercases and strips punctuation ($UICIDEBOY$ and $uicideboy$ both give `uicideboy`); the catalog's FTS is case-insensitive. The failing comparison is elsewhere: to be traced on the `$UICIDEBOY$` folder first |
| Hybrid search reranker | off by default again (vault-raggae #203, 0.50.1): with the V2 search text it added ~0.8 s and no gain |

## The per-song state: one record in the sidecar

Every step reads and writes one block in the song's sidecar (`desktop/src/sidecar-record.js`, a new owned key), so
nothing is processed twice and every button can "skip what is done". A song with no sidecar gets one through the
usual pipeline first.

```jsonc
"pipeline": {
  "origin": "user_requested" | "tastes_build_requested" | "catalog_requested",
  "matched":    { "at": "...", "source": "local" | "api", "mbid": "...", "error": null },
  "cover":      { "at": "...", "ok": true, "source": "local" | "caa" | "embedded", "error": null },
  "lyrics":     { "at": "...", "status": "synced" | "plain" | "instrumental" | "missing",
                  "source": "local" | "api" | "none", "error": null },
  "compressed": { "at": "...", "codec": "aac", "kbps": 128, "skipped": "would not shrink" },
  "embedded":   { "at": "...", "model": "clamp3", "error": null },
  "vocals":     { "at": "...", "score": 0.07, "verdict": "instrumental" | "vocal" | "unsure", "source": "title" | "clap" | "lrclib" }
}
```

`origin` replaces deletion (phase 4). `vocals.verdict = instrumental` stops lyrics retries (phase 5).

## Phase 1: Catalog Matching tab (priority)

The MusicBrainz tab becomes **Catalog Matching**.

- **Removed:** "Match one song". The song-count input of "Tag the library".
- **Catalog Matching section**, buttons (each skips songs the sidecar says are done, and reports per song):
  - **Tag New Songs**: songs with no `pipeline.matched`.
  - **Re-Tag Whole Library**: every song, `matched` redone (asks for a confirmation).
  - **Match Lyrics**: songs with no `pipeline.lyrics`, or `missing` older than the retry window and not instrumental.
  - **Download Cover Art**: songs whose album has no `cover.ok`.
- **File Processing section** (moved from Downloads):
  - **Compress Songs**: no `pipeline.compressed` (same rules as today: AAC 128k, lossy ≤ 160k and files that would not shrink are left alone).
  - **Embed Songs**: no `pipeline.embedded` (CLaMP 3 through vault-raggae).
- **Scope of every button:** every audio file under `G:\Music` (the library), not only what a finished torrent
  handed over, so the songs stuck in qBittorrent's folders after phase 2 are covered too.
- **Output:** one live job log instead of "n / total" (server-sent events from the job runner):
  - one row per song, with its three main steps: **catalog entry** (found locally / needed an API call / not
    found), **cover art** (ok / failed), **lyrics** (local / API request / instrumental / none);
  - errors in red, with the message, and a filter "errors only";
  - totals at the top: done, skipped (already processed), failed, API calls made.
- **Done when:** the buttons run against `G:\Music`, a second press skips everything already done, every step's result
  is in the sidecar, and the log shows local vs API per song.

## Phase 2: Downloads tab: "Clean up torrents"

A button at the top. Each part reports what it did; nothing is deleted without being listed in the result.

1. **Finished torrents:** remove from qBittorrent every music torrent at 100 % (`stoppedUP`, `stalledUP`), keeping the
   files; imported first when they were not (68 today).
2. **`.incomplete`:** entries that are complete (every file whole: size matches the torrent, or no torrent claims
   them and the audio decodes) go through the import pipeline; really partial ones are listed and left.
3. **Stuck downloads:** stalled for 1 h, or under 100 % for 2 h (`metaDL` counts as stalled): removed with their partial
   files and re-queued, the same release first if another peer source exists, else a new search for the request.
   A torrent re-queued twice is marked failed on its request instead of looping.

Also: the **qBittorrent (8082)** section collapses (closed by default, count in its header); the **Finished** and
**Library compression** sections leave the tab (now in Catalog Matching).

**Done when:** one press on today's queue leaves only torrents downloading normally, imports the finished ones, and
empties `.incomplete` of the complete entries; tested against the live qBittorrent with a dry-run first.

## Phase 3: Requests

- Infinite scroll (pages of 50, newest first) and no horizontal overflow (FROM / WHEN fit; long names wrap).
- **Retry** on a not-found request: a modal with **kind** and **request** editable, then a Retry button that re-runs
  the search with the edited values (same request id, history kept).

## Phase 4: Request origins instead of deletions

- Extras are imported, not deleted: `origin = catalog_requested`. The asked-for files: `user_requested`; songs queued by
  the Taste Pages Build runnable: `tastes_build_requested`.
- The library lists `catalog_requested` songs greyed out; requesting one flips it to `user_requested` at once (it is
  already matched, covered, compressed and embedded): no download.
- Existing songs default to `user_requested`.
- Disk: extras stay on disk (they were deleted to save space); the plan's first PR reports how much the current
  extras would have kept, so the cost is known before the switch.

## Phase 5: Instrumentals (stop asking for lyrics forever)

1. First pass: titles with "instrumental", "(instr.)", "karaoke", "beat", "type beat", "off vocal" → `vocals.verdict
   = instrumental`, `source = title`.
2. From the audio, without re-processing: every song already has 10-second CLAP window vectors in vault-raggae. CLAP
   classifies by text prompt ("singing voice", "rap vocals", "instrumental music"); a song's vocals score is the
   share of windows closer to the vocal prompts. Calibrated on songs LRCLIB marks instrumental and songs with
   synced lyrics; only confident verdicts are written (`unsure` keeps today's behaviour).
3. New songs get the score when their windows are computed.
4. Lyrics matching skips `instrumental`; the UI shows it instead of "missing".

## Phase 6: Case-insensitive matching

Trace `$UICIDEBOY$` (library folder) through the tagger, the request matching (`request-service._key`, torrent
names) and vault-raggae's resolver to find the case-sensitive step; then one shared comparison helper (case, accents,
`$`→`s` style symbols, "&"/"and") used by every artist / album / track comparison, with tests built from the real
failures.

## Phase 6b: Album names cut at 35 characters (reported Sun 06 Dec 2026)

Something cuts album names at 35 characters, which breaks the MusicBrainz match and the cover art lookup for every
album with a longer title.

The operator's example is `G:\Music\Atmosphere\`. Read on Sun 06 Dec 2026, its album folders:

| Folder (length) | Full title |
|---|---|
| `Sad Clown Bad Dub #12 (Sad Clown Ba` (35) | |
| `Sad Clown Bad Dub #9 (Sad Clown Bad` (35) | |
| `The Fun EP (Happy Clown Bad Dub Eig` (35) | |
| `To All My Friends, Blood Makes The` (34: cut at 35, then the trailing space trimmed) | |
| `When Life Gives You Lemons, You Pai` (35) | When Life Gives You Lemons, You Paint That Shit Gold (the songs' album tag) |
| `You Can't Imagine How Much Fun We'r` (35) | |

The songs' own album tag is whole (ffprobe on `07 Painting.m4a`), so **the folder name is what gets cut**, and anything
that takes the album from the folder (the matcher's fallback, album.json, the cover lookup) gets the cut name.

1. Find what wrote the folders. No `slice(0, 35)` or 35-character limit exists in vault-music's `src/` (grep, Sun 06
   Dec 2026). Check:
   - post-download folder naming (`post-download-processor`, the reconstructor);
   - `scripts/`, `desktop/`;
   - vault-raggae;
   - the tool that made the folders before vault-music (the folders' dates say when).
   Then check every place that reads the album from the folder instead of the tag.
2. Fix it where it happens. Then add a fallback: when an album name is exactly 35 characters long, match by prefix,
   so the names already cut still match.
3. Count the library's album names that are exactly 35 characters long, and re-run Tag and Download Cover Art on those
   songs only.
4. Test with a real title over 35 characters.

## Phase 7: Search syntax (from the operator's Gemini plan)

Agreed: `key:value` predicates compiled to filters, scope and mode tokens, quoted exact phrases, `-` negation, a
tokenizer with spans (highlighting, autocomplete), the resolved-state pill (`Lib · Hybrid`) replacing "Enter to
search", the zero-inference bypass when there is no free text, no silent year promotion.

Suggestions on it:

1. **Default mode.** Library meaning search is CLaMP 3 text-to-audio, ~39 s on a cold start and seconds warm, so a
   `hybrid` default would make every Enter slow. Default to **words** as you type (instant, client-side) and run the
   meaning half only on Enter, merged in when it arrives (RRF). The pill shows "Words · meaning on Enter".
2. **Drop `all:`.** It reads as "library and catalog". Keep `lib:` / `cat:`.
3. **Where each filter runs.** Library: client-side on the loaded songs (no request at all for `a: y: g: d:`).
   Catalog: the gateway already takes `year_min/max`, `genre`, `min_votes`; `artist:` / `album:` map to FTS column
   filters (`subtitle_or_artist:`), so no new index.
4. **Data the grammar needs that the library lacks today:** date added (`d:`) and play counts (`plays:`); both are
   cheap (file import time from the sidecar, plays from the history store) but must land before those predicates.
5. **One shared parser** (a plain JS module used by the desktop renderer and the web app), with a test table of
   queries → AST.
6. **Ship in three steps:** v1 scope/mode tokens, `a: al: t: y: g:`, quotes, `-`, the pill and highlighting; v2
   `l: has: dur: d: plays: sort:`; v3 `like:` anchors (`like:@playing`) and macros. The segmented toggles go away
   with v1, once the pill can do what they did.

## Status

- **Phase 1 (Sun 06 Dec 2026, vault-music 1.17.0, desktop 0.13.0, vault-raggae 0.53.0):** the Catalog Matching tab,
  its six buttons, the sidecar's `pipeline` block (matched, cover, lyrics, compressed, embedded; `vocals` comes with
  phase 5, `origin` with phase 4) and the live job log (server-sent events, one row per song with its steps, errors in
  red, "errors only", totals with API calls). "Match one song" and the song-count input are gone; the song menu's
  "Match with MusicBrainz" runs the job on that one song. Compression moved here from Downloads. Scope: the library
  scan's songs (G:\Music without its dot folders); the songs left in qBittorrent's folders join once phase 2 imports
  them. Differences from the text above: the cover source also says `gateway` (vault-raggae's kept cover, or its
  Cover Art Archive fetch); the lyrics source says `kept` when the song was looked up within 30 days; matching
  records `linked` for a song album.json already links (no lookup).
- **Phase 1 follow-up (Sun 06 Dec 2026, vault-music 1.17.1, desktop 0.13.1), from the operator's first run (5,675
  songs, ~15 min, ~60 errors, all missing covers):** the stalls of up to a minute were musicbrainz.org (one request a
  second, 3.5-5 s a song for the 89 songs the local copy could not settle) with rows shown only once a folder is done,
  not a slow SQL query (the gateway's own timings: MusicBrainz reads 11 ms on average, lyrics checks 0.3 s); folders
  now run 3 at a time with a "Working on" line. Missing lyrics and songs not found are now flagged ("problems only",
  their own counts); API calls are split by service. The run's sidecars: 5,114 songs already linked, 473 matched
  locally, 89 through musicbrainz.org; 620 lyrics came from LRCLIB's API, 528 have none.
- **Phases 2 and 3 (Sun 06 Dec 2026, vault-music 1.18.0, desktop 0.14.0):**
  - "Clean up torrents" on the Downloads tab: preview first, then Apply, with each part's list.
  - The qBittorrent list folded with its count. The finished imports moved to Catalog Matching.
  - The Requests tab: pages of 50 as it scrolls, fixed column widths, and Retry with kind and request editable.
  - Differences from the text above:
    - A stuck torrent is not added again as the same release; it is kept out of the next search (`reject`). Same
      release first would need its link, which is not kept: a Jackett link carries its API key.
    - Of a request racing two releases, only the stuck one is removed while the other goes on.
    - A torrent added by hand is only listed.
- **Follow-up (Sun 06 Dec 2026, vault-music 1.18.1, desktop 0.14.1):** the clean-up deletes `.incomplete` entries
  holding only orphaned sidecars (operator: the hourly scan writes new ones), and takes `parts`: stuck downloads are
  unticked by default until phase 4 is in, so a retried album keeps all its songs.
- **Phase 6 (Sun 06 Dec 2026, vault-music 1.21.0, desktop 0.17.0):** the case-sensitive step was the library's
  artist list (keyed by the exact name). On the PC, 16 artists (631 songs) were split: "$uicideboy$ | $Uicideboy$ |
  $UICIDEBOY$", "Mac Miller | MAC MILLER", "NoFx | NOFX". 10 albums (101 songs) were split too.
  - Every other comparison already lowercased, but five normalizers disagreed: only some mapped `# Plan: Catalog Matching, torrent clean-up, request origins, search syntax (Sat 05 Dec 2026)

The operator's list of Sat 05 Dec 2026, ordered, with what was measured first. Each phase is one PR (or two) on its
own branch, merged before the next starts, except where noted. Phase 1 is the priority.

## What the live system shows (read Sat 05 Dec 2026)

| Thing | State |
|---|---|
| qBittorrent (8082) | 141 music torrents, all saving to `G:\Music\.downloads`: 68 at 100 % sitting there (40 `stoppedUP`, 28 `stalledUP`), 44 `stalledDL` (0-94 %), 21 `metaDL` (no metadata yet), 8 `forcedDL` |
| `G:\Music\.downloads` | 523 entries |
| `G:\Music\.incomplete` | 40 entries, 3.2 GB; most are finished downloads that never left it |
| Extras (tracks of a torrent nobody asked for) | `request-service.splitFiles` keeps the asked-for files; the rest are embedded, then **deleted with the torrent** |
| Instrumental detection | none from audio. CLaMP 3 gives a vector, not a vocals flag. `sung` (vault-raggae `app/music/index.py`) comes from synced lyric timestamps; "instrumental" only from LRCLIB's flag. Every other song with no lyrics stays `missing` and is asked again every `LRCLIB_RETRY_DAYS` |
| Case matching | vault-music's `norm()` lowercases and strips punctuation ($UICIDEBOY$ and $uicideboy$ both give `uicideboy`); the catalog's FTS is case-insensitive. The failing comparison is elsewhere: to be traced on the `$UICIDEBOY$` folder first |
| Hybrid search reranker | off by default again (vault-raggae #203, 0.50.1): with the V2 search text it added ~0.8 s and no gain |

## The per-song state: one record in the sidecar

Every step reads and writes one block in the song's sidecar (`desktop/src/sidecar-record.js`, a new owned key), so
nothing is processed twice and every button can "skip what is done". A song with no sidecar gets one through the
usual pipeline first.

```jsonc
"pipeline": {
  "origin": "user_requested" | "tastes_build_requested" | "catalog_requested",
  "matched":    { "at": "...", "source": "local" | "api", "mbid": "...", "error": null },
  "cover":      { "at": "...", "ok": true, "source": "local" | "caa" | "embedded", "error": null },
  "lyrics":     { "at": "...", "status": "synced" | "plain" | "instrumental" | "missing",
                  "source": "local" | "api" | "none", "error": null },
  "compressed": { "at": "...", "codec": "aac", "kbps": 128, "skipped": "would not shrink" },
  "embedded":   { "at": "...", "model": "clamp3", "error": null },
  "vocals":     { "at": "...", "score": 0.07, "verdict": "instrumental" | "vocal" | "unsure", "source": "title" | "clap" | "lrclib" }
}
```

`origin` replaces deletion (phase 4). `vocals.verdict = instrumental` stops lyrics retries (phase 5).

## Phase 1: Catalog Matching tab (priority)

The MusicBrainz tab becomes **Catalog Matching**.

- **Removed:** "Match one song". The song-count input of "Tag the library".
- **Catalog Matching section**, buttons (each skips songs the sidecar says are done, and reports per song):
  - **Tag New Songs**: songs with no `pipeline.matched`.
  - **Re-Tag Whole Library**: every song, `matched` redone (asks for a confirmation).
  - **Match Lyrics**: songs with no `pipeline.lyrics`, or `missing` older than the retry window and not instrumental.
  - **Download Cover Art**: songs whose album has no `cover.ok`.
- **File Processing section** (moved from Downloads):
  - **Compress Songs**: no `pipeline.compressed` (same rules as today: AAC 128k, lossy ≤ 160k and files that would not shrink are left alone).
  - **Embed Songs**: no `pipeline.embedded` (CLaMP 3 through vault-raggae).
- **Scope of every button:** every audio file under `G:\Music` (the library), not only what a finished torrent
  handed over, so the songs stuck in qBittorrent's folders after phase 2 are covered too.
- **Output:** one live job log instead of "n / total" (server-sent events from the job runner):
  - one row per song, with its three main steps: **catalog entry** (found locally / needed an API call / not
    found), **cover art** (ok / failed), **lyrics** (local / API request / instrumental / none);
  - errors in red, with the message, and a filter "errors only";
  - totals at the top: done, skipped (already processed), failed, API calls made.
- **Done when:** the buttons run against `G:\Music`, a second press skips everything already done, every step's result
  is in the sidecar, and the log shows local vs API per song.

## Phase 2: Downloads tab: "Clean up torrents"

A button at the top. Each part reports what it did; nothing is deleted without being listed in the result.

1. **Finished torrents:** remove from qBittorrent every music torrent at 100 % (`stoppedUP`, `stalledUP`), keeping the
   files; imported first when they were not (68 today).
2. **`.incomplete`:** entries that are complete (every file whole: size matches the torrent, or no torrent claims
   them and the audio decodes) go through the import pipeline; really partial ones are listed and left.
3. **Stuck downloads:** stalled for 1 h, or under 100 % for 2 h (`metaDL` counts as stalled): removed with their partial
   files and re-queued, the same release first if another peer source exists, else a new search for the request.
   A torrent re-queued twice is marked failed on its request instead of looping.

Also: the **qBittorrent (8082)** section collapses (closed by default, count in its header); the **Finished** and
**Library compression** sections leave the tab (now in Catalog Matching).

**Done when:** one press on today's queue leaves only torrents downloading normally, imports the finished ones, and
empties `.incomplete` of the complete entries; tested against the live qBittorrent with a dry-run first.

## Phase 3: Requests

- Infinite scroll (pages of 50, newest first) and no horizontal overflow (FROM / WHEN fit; long names wrap).
- **Retry** on a not-found request: a modal with **kind** and **request** editable, then a Retry button that re-runs
  the search with the edited values (same request id, history kept).

## Phase 4: Request origins instead of deletions

- Extras are imported, not deleted: `origin = catalog_requested`. The asked-for files: `user_requested`; songs queued by
  the Taste Pages Build runnable: `tastes_build_requested`.
- The library lists `catalog_requested` songs greyed out; requesting one flips it to `user_requested` at once (it is
  already matched, covered, compressed and embedded): no download.
- Existing songs default to `user_requested`.
- Disk: extras stay on disk (they were deleted to save space); the plan's first PR reports how much the current
  extras would have kept, so the cost is known before the switch.

## Phase 5: Instrumentals (stop asking for lyrics forever)

1. First pass: titles with "instrumental", "(instr.)", "karaoke", "beat", "type beat", "off vocal" → `vocals.verdict
   = instrumental`, `source = title`.
2. From the audio, without re-processing: every song already has 10-second CLAP window vectors in vault-raggae. CLAP
   classifies by text prompt ("singing voice", "rap vocals", "instrumental music"); a song's vocals score is the
   share of windows closer to the vocal prompts. Calibrated on songs LRCLIB marks instrumental and songs with
   synced lyrics; only confident verdicts are written (`unsure` keeps today's behaviour).
3. New songs get the score when their windows are computed.
4. Lyrics matching skips `instrumental`; the UI shows it instead of "missing".

## Phase 6: Case-insensitive matching

Trace `$UICIDEBOY$` (library folder) through the tagger, the request matching (`request-service._key`, torrent
names) and vault-raggae's resolver to find the case-sensitive step; then one shared comparison helper (case, accents,
`$`→`s` style symbols, "&"/"and") used by every artist / album / track comparison, with tests built from the real
failures.

## Phase 6b: Album names cut at 35 characters (reported Sun 06 Dec 2026)

Something cuts album names at 35 characters, which breaks the MusicBrainz match and the cover art lookup for every
album with a longer title.

The operator's example is `G:\Music\Atmosphere\`. Read on Sun 06 Dec 2026, its album folders:

| Folder (length) | Full title |
|---|---|
| `Sad Clown Bad Dub #12 (Sad Clown Ba` (35) | |
| `Sad Clown Bad Dub #9 (Sad Clown Bad` (35) | |
| `The Fun EP (Happy Clown Bad Dub Eig` (35) | |
| `To All My Friends, Blood Makes The` (34: cut at 35, then the trailing space trimmed) | |
| `When Life Gives You Lemons, You Pai` (35) | When Life Gives You Lemons, You Paint That Shit Gold (the songs' album tag) |
| `You Can't Imagine How Much Fun We'r` (35) | |

The songs' own album tag is whole (ffprobe on `07 Painting.m4a`), so **the folder name is what gets cut**, and anything
that takes the album from the folder (the matcher's fallback, album.json, the cover lookup) gets the cut name.

1. Find what wrote the folders. No `slice(0, 35)` or 35-character limit exists in vault-music's `src/` (grep, Sun 06
   Dec 2026). Check:
   - post-download folder naming (`post-download-processor`, the reconstructor);
   - `scripts/`, `desktop/`;
   - vault-raggae;
   - the tool that made the folders before vault-music (the folders' dates say when).
   Then check every place that reads the album from the folder instead of the tag.
2. Fix it where it happens. Then add a fallback: when an album name is exactly 35 characters long, match by prefix,
   so the names already cut still match.
3. Count the library's album names that are exactly 35 characters long, and re-run Tag and Download Cover Art on those
   songs only.
4. Test with a real title over 35 characters.

## Phase 7: Search syntax (from the operator's Gemini plan)

Agreed: `key:value` predicates compiled to filters, scope and mode tokens, quoted exact phrases, `-` negation, a
tokenizer with spans (highlighting, autocomplete), the resolved-state pill (`Lib · Hybrid`) replacing "Enter to
search", the zero-inference bypass when there is no free text, no silent year promotion.

Suggestions on it:

1. **Default mode.** Library meaning search is CLaMP 3 text-to-audio, ~39 s on a cold start and seconds warm, so a
   `hybrid` default would make every Enter slow. Default to **words** as you type (instant, client-side) and run the
   meaning half only on Enter, merged in when it arrives (RRF). The pill shows "Words · meaning on Enter".
2. **Drop `all:`.** It reads as "library and catalog". Keep `lib:` / `cat:`.
3. **Where each filter runs.** Library: client-side on the loaded songs (no request at all for `a: y: g: d:`).
   Catalog: the gateway already takes `year_min/max`, `genre`, `min_votes`; `artist:` / `album:` map to FTS column
   filters (`subtitle_or_artist:`), so no new index.
4. **Data the grammar needs that the library lacks today:** date added (`d:`) and play counts (`plays:`); both are
   cheap (file import time from the sidecar, plays from the history store) but must land before those predicates.
5. **One shared parser** (a plain JS module used by the desktop renderer and the web app), with a test table of
   queries → AST.
6. **Ship in three steps:** v1 scope/mode tokens, `a: al: t: y: g:`, quotes, `-`, the pill and highlighting; v2
   `l: has: dur: d: plays: sort:`; v3 `like:` anchors (`like:@playing`) and macros. The segmented toggles go away
   with v1, once the pill can do what they did.

## Status

- **Phase 1 (Sun 06 Dec 2026, vault-music 1.17.0, desktop 0.13.0, vault-raggae 0.53.0):** the Catalog Matching tab,
  its six buttons, the sidecar's `pipeline` block (matched, cover, lyrics, compressed, embedded; `vocals` comes with
  phase 5, `origin` with phase 4) and the live job log (server-sent events, one row per song with its steps, errors in
  red, "errors only", totals with API calls). "Match one song" and the song-count input are gone; the song menu's
  "Match with MusicBrainz" runs the job on that one song. Compression moved here from Downloads. Scope: the library
  scan's songs (G:\Music without its dot folders); the songs left in qBittorrent's folders join once phase 2 imports
  them. Differences from the text above: the cover source also says `gateway` (vault-raggae's kept cover, or its
  Cover Art Archive fetch); the lyrics source says `kept` when the song was looked up within 30 days; matching
  records `linked` for a song album.json already links (no lookup).
- **Phase 1 follow-up (Sun 06 Dec 2026, vault-music 1.17.1, desktop 0.13.1), from the operator's first run (5,675
  songs, ~15 min, ~60 errors, all missing covers):** the stalls of up to a minute were musicbrainz.org (one request a
  second, 3.5-5 s a song for the 89 songs the local copy could not settle) with rows shown only once a folder is done,
  not a slow SQL query (the gateway's own timings: MusicBrainz reads 11 ms on average, lyrics checks 0.3 s); folders
  now run 3 at a time with a "Working on" line. Missing lyrics and songs not found are now flagged ("problems only",
  their own counts); API calls are split by service. The run's sidecars: 5,114 songs already linked, 473 matched
  locally, 89 through musicbrainz.org; 620 lyrics came from LRCLIB's API, 528 have none.
- **Phases 2 and 3 (Sun 06 Dec 2026, vault-music 1.18.0, desktop 0.14.0):**
  - "Clean up torrents" on the Downloads tab: preview first, then Apply, with each part's list.
  - The qBittorrent list folded with its count. The finished imports moved to Catalog Matching.
  - The Requests tab: pages of 50 as it scrolls, fixed column widths, and Retry with kind and request editable.
  - Differences from the text above:
    - A stuck torrent is not added again as the same release; it is kept out of the next search (`reject`). Same
      release first would need its link, which is not kept: a Jackett link carries its API key.
    - Of a request racing two releases, only the stuck one is removed while the other goes on.
    - A torrent added by hand is only listed.
- **Follow-up (Sun 06 Dec 2026, vault-music 1.18.1, desktop 0.14.1):** the clean-up deletes `.incomplete` entries
  holding only orphaned sidecars (operator: the hourly scan writes new ones), and takes `parts`: stuck downloads are
  unticked by default until phase 4 is in, so a retried album keeps all its songs.
 to `s`, and
    `[^a-z0-9]` erased non-Latin names, so any two of them compared equal.
  - One helper (`src/services/names.js`) is now used everywhere in vault-music; vault-raggae's stored keys are
    left as they are.
- **Phase 6b (same release):** the cut folders are the 24 made on Thu 26 Mar 2026, before vault-music. Nothing
  writes such folders now: the import cuts at 120, and the six December folders that are 35 long are whole titles.
  - `scripts/fix-cut-album-folders.js` (dry run; `--apply` renames, waiting for the operator's go).
  - A prefix match in the MusicBrainz album lookup for names 34 or 35 long.
  - Tag and Download Cover Art are to be re-run on the renamed folders after `--apply`.
- **Phase 5 (Sun 06 Dec 2026, vault-music 1.20.0, desktop 0.16.0, vault-raggae 0.54.0):** title pass in both; the
  CLAP score in vault-raggae `app/music/vocals.py`.
  - Calibrated on the PC's 195 LRCLIB instrumentals (title-marked ones left out) against 6,514 songs with synced
    lyrics. Of 3 prompt sets and 3 score shapes, the best reached AUC 0.77: CLAP is a weak vocal detector.
  - At 90 % precision it marks 24 % of the instrumentals; 74 % of the sung songs come out `vocal`; the rest stay
    `unsure` (looked up as before).
  - A dedicated vocal detector (source separation, e.g. Demucs, on a few windows) would do better: left for later.
  - Instrumentals are never looked up again and are shown as such.
- **Phase 4 (Sun 06 Dec 2026, vault-music 1.19.0, desktop 0.15.0):** origins in the sidecar (`pipeline.origin`),
  extras imported as `catalog_requested` and greyed out, a request for one promotes it with no download, existing
  songs `user_requested` (by default, no rewrite). Disk: vault-raggae's song store holds 1,079 extras (58.6 h of
  audio), about 3.1 GB at AAC 128k, 15 % of the 20.5 GB library; the finish log is too new to tell (38 imports
  recorded, none with extras). The extras deleted before are not brought back.

## Order and size

| Phase | Size | Depends on |
|---|---|---|
| 1 Catalog Matching | large (job runner, sidecar block, UI) | none |
| 2 Clean up torrents | medium | 1 (imports go through the same pipeline) |
| 3 Requests | small | none (can run beside 1) |
| 4 Request origins | medium | 1 (sidecar block), 2 |
| 5 Instrumentals | medium | 1 (sidecar block); vault-raggae CLAP scoring |
| 6 Case matching | small | none |
| 6b Album names cut at 35 characters | small (once found) | none; can go with 6 (same comparison helper) |
| 7 Search syntax | large, in 3 steps | none |
