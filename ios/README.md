# Vault Music for iPhone and iPad (`ios/`)

A native SwiftUI app (iOS / iPadOS 26) for a vault-music server on the tailnet, modelled on Apple Music in
VaultWares' colours: Liquid Glass tab bar that shrinks as you scroll, the mini player riding above it, Search as its
own button, Now Playing full screen over a moving mesh of the art's colours, synced lyrics, and on iPad a sidebar with the
library and the playlists.

It is set up as vault-streaming's iOS app is: never built on a PC (no Mac). The **Build Unsigned iOS App** workflow
(`.github/workflows/ios-unsigned-build.yml`) builds an unsigned IPA on a GitHub `macos-26` runner, and **only when
started by hand** (Actions tab > Build Unsigned iOS App > Run workflow): there is no CI, nothing starts it on its
own. That run is also the only compile check, so read its log (artifact `VaultMusic-iOS-build-log`) after a change.

Install: download the `VaultMusic-iOS-Unsigned` artifact, unzip it, and sideload `VaultMusic-unsigned.ipa` with
Sideloadly or AltStore (your Apple ID signs it). A crash report is read against the `VaultMusic-iOS-dSYM` artifact.

## Servers

Each device on the tailnet runs its own vault-music server, with its own library, playlists, favorites, taste profile
and Not for me marks. The app keeps a list of them (Settings, from the round button at the top right of Home, New and
Library) and plays from one at a time; what it keeps on the phone is kept **per server**: the copy of the library
(it opens at once, and works with the server away), downloads, the play queue and the history waiting to be sent.

- First run: name and address, `http://100.71.101.21:8733` (Clopeux-Desktop) by default. The phone has to be on the
  tailnet: every route the app uses is tailnet-only (`src/middleware/tailnet-only.js`), so there is no token.
- Plain `http://` to a tailnet address is allowed (`NSAllowsArbitraryLoads`).
- The phone is known to the server as `x-device-id: ios-<uuid>` (profiles: the owner of the playlists it makes).
  Settings > This iPhone sets the name the server shows (`POST /api/v1/profiles/me`).

## What it calls

| Screen | Route |
| --- | --- |
| Library (the user's own songs; albums and artists grouped on the phone) | `GET /api/v1/app/library?mine=1` (`src/services/app-library.js`) |
| An album's whole song list | `POST /api/v1/album-tracks` |
| Covers | `/api/v1/art/<albumId>`, `/api/v1/app/art/<vw_id>`, the Cover Art Archive for releases |
| Playing | `/api/v1/stream/<id>` (byte ranges; AVPlayer), or the downloaded file |
| Plays / skips (the sidecar's counts) | `POST /api/v1/app/plays {path, kind}`; song options from `POST /api/v1/app/listening` |
| Listening history (taste) | `POST /api/v1/history {events}`: history-event.js's fields, `device: ios`, `source: vault-music-ios`, queued on the phone |
| Favorites | the shared settings' `favorites` (`GET/PUT /api/v1/app/settings`) |
| Playlists | `/api/v1/profiles/playlists…` |
| Home (For You, Discover), New (New Releases) | `GET /api/v1/taste/pages/:page/view` (a draw is kept 10 min; pull down draws again) |
| Not for me | a history event `not_for_me` with `target` song / album / artist |
| Apple Music import | `GET / POST / PUT / DELETE /api/v1/apple-import…`: this device's own, in parts of 500 |
| Request | `POST /api/v1/requests` (`source: vault-music-ios`; `whole`: an album's missing songs); `GET /api/v1/requests` for the Requests list |
| Add to Library | `POST /api/v1/requests/keep { ids }`: songs on the server become the user's, nothing is downloaded |
| Search, Catalog | `/api/v1/search/catalog`: `mode=words` as you type, `hybrid` on Return; an artist's page is the same search |
| Search, Library | the library on the phone; on Return `/api/v1/search/lyrics` and `/api/v1/search/songs` (sound) |
| Lyrics, credits | `/api/v1/lyrics/<vw_id>`, else the file's (`/api/v1/tracks/:id/tags`); `/api/v1/tracks/:id/credits` |

## Layout

- `VaultMusicApp.swift`: the stores, the server in use. `MainTabView.swift`: the tabs (`.sidebarAdaptable`), the mini
  player (`tabViewBottomAccessory`), the sheets, the toasts. `Router.swift`: tabs, routes, the stacks' paths.
- `Player.swift`: AVPlayer, the queue (the list it started from, Play Next / Play Last ahead of it), shuffle, repeat,
  plays and skips (half the song or 4 min is a play, leaving in the first 20 s a skip), lock screen and Control
  Center, background audio, interruptions, the queue kept per server.
- `LibraryStore.swift`, `Downloads.swift` (and the toasts), `History.swift` (the history queue, the folders),
  `API.swift` (and the LRC parser), `Models.swift` (lenient JSON), `Artwork.swift` (cache, collages, the palette).
- Screens: `TasteViews.swift` (Home, New, taste playlists, release cards), `LibraryViews.swift`, `SearchView.swift`,
  `NowPlayingView.swift` (lyrics, queue), `SettingsViews.swift` (first run, servers, Song Info), `Components.swift`.

## The user's own songs (1.2.0)

`LibraryStore.songs` are the user's; `here` holds the songs an answer named that are on the server and not theirs
(`adopt`). `song(id:)`, `song(vwId:)` and `album(id:)` find both; the lists, artists and library search only the first.
`Song.notMine` is the mark. A favourite, a playlist or Add to Library makes one theirs (`becomeMine`).

## Screens to leave as they are (michael, Sat 26 Dec 2026)

- Tabs: Home, New, Library, Recents, Search. The sidebar's tabs are added on a wide iPad only (`hasSidebar`): on an iPhone
  they would fill the tab bar and push Search behind "More".
- Library is a scroll view: links that share one list row all open at once. `AlbumCard` is a button for the same reason.
  Nothing but the account button in its bar.
- Search opens with the cursor in its own field (no `.searchable`), Catalog first, then the recent searches.
- A release's card fits in its half height; Not for Me is the small button beside Request.
- An album's or playlist's buttons: Shuffle, then Add to Library / Request / In Library. In the bar: Download; a playlist
  that is all on the phone shows Edit there.

## Import my Apple Music (`AppleImport.swift`, 1.1.0)

Settings > Apple Music. iOS asks for access to the library on the phone (`NSAppleMusicUsageDescription`,
`MPMediaLibrary.requestAuthorization`); the MediaPlayer framework gives title, artist, album, length, play count, skip
count, last play and the 0 to 5 star rating. It has no "favorite": songs of the system's own Favorite Songs playlist
(English and French names; the server knows them too) and songs with 4 or 5 stars count as favorites. No Apple account, key or sign-in. The parts can be sent
again after an interruption. The playlists show in Playlists > Apple Music, read only; a tap on a song that is not in the
library requests it.

## Languages (1.3.0)

English and French. The app is in the phone's language (or the one picked for it in Settings > Apps > Vault Music >
Language); any language but French gives English. Three string catalogs, written by hand:

- `Localizable.xcstrings`: the app's own texts, keyed by the English. A literal in `Text`, `Label`, `Button`… is looked
  up by itself; a text that goes through a `String` needs `String(localized: "…")`. Counts are one key with plural forms
  (`%lld songs`: `Format.songs`).
- `Server.xcstrings`: what the server writes in English (taste page titles, credits, request states and reasons),
  translated by `ServerText.swift`. A text it does not know is shown as it came.
- `InfoPlist.xcstrings`: the two permission questions, and the launch screen's file: iOS shows a launch storyboard as it
  is, so French has its own (`LaunchScreenFrench.storyboard`, the same but for its line).

"Unknown Artist" / "Unknown Album" are data (compared, sent to the server): they stay English there and are translated on
screen by `shownName` (`ServerText.swift`). Use it wherever an artist's or album's name is shown.

The French is Quebec French, the same text under `fr-CA` and `fr` (with `fr-CA` alone, a phone set to French (France)
could fall back to English). `node tests/ios_strings_test.js` fails on a text no catalog has, a missing translation, or
other placeholders than the English. Still English: genres, and server errors not in `Server.xcstrings`.

## Adding a source file

`VaultMusic.xcodeproj/project.pbxproj` is written by hand: a new `.swift` file needs a PBXFileReference, a
PBXBuildFile, an entry in the VaultMusic group and one in the Sources phase (copy an existing file's four lines with
new ids).

## Not there yet

- Not checked on a device: the first workflow run is its first build.
- Playback through AVPlayer: Ogg Vorbis and Ogg Opus files do not play on iOS (MP3, AAC / ALAC, FLAC, WAV do).
- No widgets, Live Activities or CarPlay (each needs its own target and entitlements).
