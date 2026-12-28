# Plan: michael's notes of Mon, 28 Dec 2026 (vault-music, vault-runnables)

Written Mon, 28 Dec 2026 01:15 from `Desktop\plan-28122026.md`. Updated the same day with michael's answers.
The vault-hub parts are in that repository's copy of this plan. Every other note is here, with what the code or the data shows today. "Measured" means checked on this PC tonight.

## Decided by michael (Mon, 28 Dec 2026)

- **Q1, torrents: nothing to change.** "Completed" in qBittorrent means the seeding is over (ratio or 60 minutes reached), which
  is what the code already waits for (`stoppedUP`, against `uploading` / `stalledUP` while it seeds). The clean-up
  (05:30 and 17:30) removes them; michael ran it and it cleared everything.
- **Q2, album and artist pages show the catalog,** as Apple Music and Spotify do. The library only adds details to it: here or
  not, plays, date added. Each edition (Deluxe, Live, Remastered…) is an album of its own, and several can be owned at once.
- **Copies are hidden.** A cue beside the album's title or the artist's name says how many wait for a review, and opens them
  in Manual Reviews. No file is touched.

## Order

1. Quick fixes: wrong or slow today, small changes (A)
2. vault-runnables (B)
3. vault-music (C)
4. vault-hub (its own plan), and the tooltips (D)

One branch and pull request per app and step, each tested before the next.

---

## A. Quick fixes

**Built and tested Mon, 28 Dec 2026** (A1 in vault-runnables, A2 here).

### A1. vault-runnables: "Per runnable" is slow
- **Cause (measured):** one query averages 10.4 million resource samples (one every 5 s per live run, kept forever). It
  took 49 s the first time and 13 s the second. The run list itself takes 0.04 s. An index will not help: it already uses one.
- The runner does this query in its only thread, so it can start, stop or answer nothing while it runs.
- **Fix:** the runs already store their CPU time and peak memory. Store average CPU and peak GPU memory there too when a run
  ends (and hourly for servers that stay up), fill in the old runs once in small batches, and read only the runs.
  The samples stay.
- **Done when:** the section opens in under 1 s, with the same figures as today's query.

### A2. vault-music: albums with every song three times
- **Cause (measured):** two things. The app drops what is in brackets when it groups albums, so "(Deluxe Edition)" joined the
  plain album. And the plain album's folder holds two full copies of its 13 songs. The lookup then refused the right album,
  because it covered less than half of the 33 files.
- **Fix:** editions are kept apart; copies inside one album are hidden, with the cue of Q2; each song counts once in the lookup.

---

## B. vault-runnables

- **B1. Selected run stands out** (Recent, Scheduled): neither tab is told what is selected. Colour the row like the main
  screen's. In Recent only the run you clicked, not every run of that runnable.
- **B2. Filter in the top menu:** the main screen's field moves to the title bar. In Recent it filters that tab.
- **B3. Group by:** Category (as now), Kind or Status, remembered. The folded groups are kept for each choice.
- **B4. Failures: the core error first.**
  - Tonight's look at all 126 stored failures: 74 hold a recognisable error (Node, PowerShell, Python). The other 52 end
    on the launcher's own lines or on "Done. errors=2", so the 8 lines shown now are too few.
  - Read further back in the log, drop the launcher's lines, and pull out: type, message, file and line. One small rule set
    each for Python (`SyntaxError`, `NameError`, `RuntimeError`, `OperationalError`, missing package, the last line of a
    traceback), Node, PowerShell (`NativeCommandError`, `RemoteException`, "At line") and the runner's own "crashed (exit N)".
  - One bold line per failure, the raw lines folded under it, and the same failure several times in a row shown once with a
    count. No rule fits: the last useful line and the exit code.
  - Tests use real log extracts with private paths removed (the repo is public).

---

## C. vault-music

- **Done in 1.58.0. C1. Artists and albums clickable:** the header shows the artist and album as plain text today, and in rows the whole
  artist field is one link. Each artist becomes its own link, in headers, song rows, the player, the queue and cards.
- **Done in 1.58.0. C2. One separator, the comma, in artist fields.**
  - Already there: "A;B" and "A & B" are shown "A, B" when MusicBrainz says they are two artists.
  - To add: "feat.", "ft." and "with" **in the artist field** become commas too. Song titles are left alone.
  - Names with a comma of their own ("Tyler, The Creator", "Earth, Wind & Fire") are checked in MusicBrainz, shown whole and
    linked as one artist. Not sure: left as written, one link.
  - The server sends the list of artists, so every screen cuts names the same way. Files are not changed. About 1,700 of
    16,500 songs have such a field.
- **Done in 1.58.0. C3. Artist page from the catalog** (Q2): the artist's whole discography, one entry per album with its editions, those not in
  the library greyed out with Request. Today it lists the library's albums only.
- *(Torrents: dropped, see Q1. Left as it is: "unfinished after 2 h" also removes slow downloads that still move.)*
- **Done in 1.59.0. C4. Generated covers in the theme's colours:** each takes a random hue today (`covers.js`, `paint`). They will take the
  main colours of the playlist's or album's own covers; with no cover to read, the app's palette. The patterns stay.
- **Done in 1.59.0. C5. Our own tooltips:** see D6. Most of the Windows ones are here.

---

## D. Tooltips

- **D6. Tooltips** (vault-music and vault-runnables; the hub has its own already): the hub's tooltip replaces the Windows ones,
  114 places in vault-music and 32 in vault-runnables.

---

## How each step is checked

- Tests for the logic: album matching, artist splitting, error extraction.
- Each screen looked at in the running app, in light and dark.
- The live apps are restarted only when nothing plays, downloads or runs.

---

## Later, once the app is more mature

michael's note, Mon 28 Dec 2026, kept word for word (decided against for now):

> ideally, copies would be ignored and left for me to review manually in case the file served is bad or the match was wrong. I
> would also prevent downloads and integrations into the library if a copy already exists, the files remain on disk until
> reviewed but they are ignored by scans and placed in ".quarantine/".
