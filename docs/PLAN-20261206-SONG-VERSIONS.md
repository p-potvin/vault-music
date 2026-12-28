# Plan: the right version of each song (Sun 06 Dec 2026)

## Status (Thu, 24 Dec 2026 16:31)

| Item | State |
|---|---|
| Step 1 release filter (live, clean out; explicit first) | **done** in 1.36.0 (`versions.js`) |
| Step 2 whole folders re-matched | built in 1.43.0 (`scripts/fix-song-versions.js`), dry run only: 16 folders; `--apply` waits (STATE A3) |
| Step 3 single songs | built in 1.43.0, dry run only: 342 songs; rejecting live / clip releases of a request is not built |
| Step 4 duplicates | built in 1.43.0, dry run only: 398 files, 1.5 GB |
| Step 5 YouTube titles, any separator; looser YouTube duration (to-do 5) | **done** in 1.36.0 (`youtube-title.js`, Part 6 `tag-youtube-title`, rewritten with `--apply`) |
| Step 6 clean detection | waiting on the operator's choice of method |
| To-do 2 manual review answers | links built (`ANSWERS`), dry run only; Otis Redding's match is right; renames and moves not built |
| To-do 3 artist check: composer's performer, one-off credit on the right album | **done** in 1.36.0 (Part 6 `credits()`) |
| To-do 4 `tag-recording-unknown` checked on musicbrainz.org | **done** in 1.43.0 |
| To-do 6 `kind` (music / podcast), Alan Watts a podcast | **done** in 1.36.0 (`song-kind.js`, `PODCAST_ARTISTS`) |
| To-do 7 live versions of the operator's songs replaced | listed in 1.43.0 (`live-own`); replacing them is not built |
| To-do 8 Manual Reviews tab | **done** in 1.43.0; answers per kind in 1.56.0 (a trial: nothing acts on them yet) |

What 1.36.0 does is in AGENTS.md ("Song versions"). Choices made there, open to the operator's veto: a live or clean
release is left out even when it is the only candidate (the request then searches the album or fails, rather than
bringing in the wrong version); explicit only breaks a seeders tie (ranking it above seeders would pick barely seeded
torrents); "dirty" alone is not read as explicit ("Dirty South"), only "dirty version"; a YouTube download's duration
slack is 20 s or 10 % of the recording; the kind is stored only when set by hand (`pipeline.kind`), otherwise it comes
from `PODCAST_ARTISTS`.

The operator, Sun 06 Dec 2026: live versions are a real problem right now; clean versions are worse ("borderline
unlistenable"). The Music Triage's Part 6 (vault-music 1.16.0) compares every imported song with its MusicBrainz
recording and found 735 mismatches. This plan uses those findings to fix what can be fixed without a person and to
stop new wrong versions from coming in.

## What was measured (Sun 06 Dec 2026 00:33, dry run `data/triage/2026-12-06.json`)

**Clean or explicit in torrent names (sampled):**
- Release names: 6 of the 876 releases that won a request say "Explicit" (Billie Eilish, The Weeknd ×2, Kanye West,
  MF Doom, a t.A.T.u video "Uncensored"). The other 4 matches are not about it: Clean Bandit, "Come Clean", Dirty South.
- None of the 876 says "Clean", "Edited" or "Censored".
- File names: 11 of the 1,782 files in qBittorrent's 116 music torrents. 7 are one PMEDIA album (Olivia Rodrigo,
  "(Explicit)" per track), 1 says "(uncensored)"; the rest are names ("Clean Heart", "Dirty Harry").
- Library tags: 0 of 285 sampled `.m4a` files carry an iTunes advisory tag (`rtng` / `ITUNESADVISORY`).
- MusicBrainz has no explicit flag.

So a name that says "Explicit" can be trusted, but most releases say nothing either way: a name with no word is not
evidence of the explicit version. Clean versions are as long as the explicit ones, so the duration check cannot tell
them apart.

**Live:** no release filter today. `_isUnwantedVariant` (local-download-reconstructor.js) leaves out karaoke, tribute,
instrumental, covers, lullaby, 8 bit and "made famous" releases, never live ones. 159 library songs say "live" in their title or folder;
some are live albums kept on purpose (Counting Crows *Live at Town Hall*).

**The 406 songs whose duration alone differs** (more than 5 s from the recording; title and artist agree):

| Group | Songs | What it is | Example |
|---|---|---|---|
| Whole folder off (half or more of a folder's songs) | 173 in 34 folders | the files are another edition than the release they were tagged with | *Radical Optimism*: every song 80-150 s longer (extended mixes); *Bully (Deluxe)*: matched to other recordings by title |
| Single songs | 233 | another master, an edit, a live take, a YouTube upload, a clip | *Stop Snitching* 3:20 vs 2:53 |
| of which within 3 % | 31 | fade, silence, another master | |
| One file holds a whole album or mix | 18 | | *Teardrop* 23:05 vs 5:30, Alan Watts lectures |
| Preview or clip | 3 | under 45 s and under half the recording | |

**Duplicates:** 160 songs share their recording with another file in the same folder (40 folders): two rips of one
album side by side (*In the Aeroplane Over the Sea*: "01 King Of Carrot Flowers" and "01. Neutral Milk Hotel - King
of Carrot Flowers", 3-9 s apart).

**Titles from YouTube:** about 98 titles keep the video's name ("Artist - Song [version officielle]", "(Official
Music Video)", "[OUT NOW]", "(1)"); 11 of them are mixes or remasters whose brackets matter.

## Step 1: stop taking wrong versions (small, first)

In release selection (`local-download-reconstructor.js`, `_isUnwantedVariant` / `_selectBestRelease`), unless the
request itself says it:
- **Live:** leave out releases that say live, "live at", "live in", concert, unplugged, bootleg, "in concert",
  session(s).
- **Clean:** leave out releases that say clean, edited, censored, "radio edit", "clean version".
- **Explicit:** a release that says explicit, uncensored or dirty ranks above an otherwise equal one.
- The same words on a track's file name, when a torrent's files are split (`splitFiles`): a "(Clean)" track is not
  kept when an explicit one is in the same torrent.

Tests with the real names above. Done when a request for a studio song never picks a release named live or clean
while another candidate exists.

## Step 2: re-match whole folders by duration (Part 6, `--apply`)

For the 34 folders where half or more of the songs are off:
1. Find releases of the same release group, then of the same artist with the same track titles (MusicBrainz `tracks`:
   every release's track lengths), and score each by how many files fit within 3 s.
2. A release that fits most files: rewrite `album.json` and the songs' MusicBrainz tags (recording, release, release
   group) to it. Metadata only: the audio is not touched.
3. No release fits: the files are an edition MusicBrainz does not list (extended mixes, a live set). When a request
   brought them in: reject that release for the request (kept out, searched again, the triage's `reject` action).
   Otherwise report it.

## Step 3: single songs (Part 6, `--apply`)

For the 233 single songs:
1. Another recording with the same folded title and the same artist credit whose length fits within 3 s: point the
   song at it (album.json and tags). This covers other masters and album versions.
2. None: classify and report: `live-version` (title or folder says live), `whole-album-file` (over 3 times the
   recording), `clip` (under 45 s and under half), `other-version` (the rest). For `live-version` and `clip` with a
   request: reject and search again.

## Step 4: duplicates

Same recording twice in one folder: keep the file whose length fits the recording best (then the higher bitrate),
send the other to the recycle bin (operator's rule for files), update album.json. Report-only until `--apply`.

## Step 5: YouTube titles

Rewrite the title tag (and album.json) of songs whose title still holds the video's name:
- drop a leading "Artist - " when it is the song's artist;
- drop bracket groups that say official, video, audio, lyrics, "version officielle", "clip officiel", visualizer,
  HQ / HD, "OUT NOW", and a trailing "(1)";
- keep every group that says mix, remix, remaster(ed), live, feat, edit or version (operator: remixes and remasters use
  square brackets too).
The file name stays as it is. Report-only until `--apply`.

## Step 6: clean songs already in the library (needs a decision)

Two ways to tell a clean version, to try on a few known clean songs before choosing:
- **Local, from the audio:** LRCLIB's synced lyrics give the time of each line. Where a line holds a word a clean
  edit removes, the vocals drop (muted or reversed) in a clean version. Measure the loudness at those moments against
  the rest of the line. Nothing leaves the PC; it needs synced lyrics for the song.
- **Deezer's public API:** each track has an `explicit_lyrics` flag and a duration (no key needed). It knows which
  version a release is, but it is a new outside service and one request per album.

Then: a song found clean, with an explicit version known, is reported; with a request, the release is rejected and
searched again (step 1 keeps clean releases out).

## Order

| Step | Size | Depends on |
|---|---|---|
| 1 Release filter (live, clean, explicit first) | small | none |
| 2 Whole folders re-matched | medium | none |
| 3 Single songs | medium | 2 (same lookups) |
| 4 Duplicates | small | none |
| 5 YouTube titles | small | none |
| 6 Clean detection | medium | operator's choice of method |

The 19 artist and 162 several-field mismatches, and the 18 recordings MusicBrainz no longer has, are left to the
operator (review list generated from the report).

## Operator notes (Sun 06 Dec 2026)

Recorded only: no work on them until the operator says so. The Catalog Matching plan
(`docs/PLAN-20261205-CATALOG-MATCHING.md`) comes first.

- **Live versions:** the operator almost never listens to live albums, so the live songs in the library are mistakes.
  They are replaced by their studio version, but only for the operator's own songs: those come from the Apple Music
  library; the Taste Pages builder downloaded others. The Catalog Matching plan's request origins (phase 4:
  `user_requested` / `tastes_build_requested` / `catalog_requested`) tell them apart. Once that exists: the live songs
  of `user_requested` origin are checked against the Apple Music library and downloaded again in their studio
  version. Step 1 here (live releases kept out) still applies to every new request.
- **Length mismatches:** steps 2 and 3 approved as written.
- **Explicit:** step 6's method stays open; not decided.
- **Manual review answers** (the annotated list is kept in `docs/reviews/triage-review-2026-12-06.md`):
  - *touch grass* (bbno$ feat. Yung Gravy): the match is right. MusicBrainz credits this one recording to "BABY GRAVY",
    but it is on bbno$'s album *bag or die*. Not a mismatch to fix.
  - Max Richter's *Solo Piano Music*: the matches are right. Max Richter wrote the pieces, Jeroen van Veen performs
    them. The artist check should accept the performer of a recording whose work's composer is the tagged artist (or
    the album artist), not report it.
  - The 18 "recordings no longer in MusicBrainz": most are **in MusicBrainz** (found on musicbrainz.org) but not in
    vault-raggae's local MusicBrainz store, which is older than them. So `tag-recording-unknown` means "not in the local
    store": check musicbrainz.org (or refresh the store) before calling a match wrong. The operator's verdicts:
    11 right (Eminem *One Shot 2 Shot*, 3 Motörhead *Orgasmatron* 40th anniversary tracks, 7 PeelingFlesh, The
    Weeknd *Popular*, Prince Royce & Shakira *Deja vu*); Otis Redding *Tramp* is "Ooh Carla! Ooh Otis!"; wrong:
    Pop Smoke *War (feat. Lil Tjay)*, shinigami *the ballad of baphomet* (feat. eddie guggs, probably not on
    MusicBrainz), Disturbed *The Vengeful One* and Young Thug *Pelican Fly* (both in Unknown Artist: the file can be
    renamed and moved to the right artist).
  - The 162 several-field mismatches: most are YouTube downloads titled "Artist <separator> Song" ("-", "_", "|");
    some matched the right recording but the duration differs. Step 5's title clean-up must take any of those
    separators, and a YouTube download's duration check should be looser (their intros and outros).
- **Kind:** a new field on every song, `music` by default. Alan Watts is `podcast`: never matched against MusicBrainz,
  no lyrics, no covers from the Cover Art Archive, left out of the triage's Part 6.
- **Manual Reviews tab (GUI):** a text file is not the way to review. A new **Manual Reviews** tab under **Tools**
  lists every song that needs attention (tag mismatches, recordings not found, duplicates, live versions, and what the
  triage reports for the operator) and lets the operator edit the fields (title, artist, album, MusicBrainz IDs, kind)
  and mark an item done or wrong. The same pattern as the merge / duplicates queues of vision-lab, shared-tube and
  panopticam: read those first and reuse their layout and actions.

## To do after the Catalog Matching plan

1. Steps 1-5 above (step 6 when the operator chooses a method).
2. Apply the manual review answers: keep the right matches (no more reports for them), fix Otis Redding, re-match Pop
   Smoke, shinigami, Disturbed, Young Thug (rename and move the last two out of Unknown Artist).
3. Artist check: accept the performer when the tagged artist is the work's composer (Max Richter / Jeroen van Veen)
   and a credit that differs on MusicBrainz for one recording of the right album (bbno$ / BABY GRAVY).
4. `tag-recording-unknown`: look the MBID up on musicbrainz.org (rate-limited, one per song) before reporting it.
5. Step 5's YouTube titles with any separator ("-", "_", "|"); a looser duration check for YouTube downloads.
6. The `kind` field (music / podcast); Alan Watts filed as podcast and left out of matching.
7. Live versions of the operator's own songs replaced by their studio version (after request origins, Catalog
   Matching phase 4; checked against the Apple Music library).
8. The Manual Reviews tab under Tools (after reading vision-lab, shared-tube and panopticam's queues).
