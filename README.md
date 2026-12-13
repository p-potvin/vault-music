# Vault Music (🎵)

Internal Tailscale music server for VaultWares: stream audio over HTTP, index local tracks with native FLAC Vorbis / MP3 ID3 metadata, match metadata with local MusicBrainz dumps, and search/download new tracks via Lidarr (OVH media stack) and local Jackett / qBittorrent.

---

## Features

- **HTTP Audio Streaming**: Native byte-range audio streaming with seeking support (`HTTP 206 Partial Content`) for MP3, FLAC, M4A, WAV, OGG, Opus, and AAC.
- **OpenAPI 3.0 & Swagger UI**: Interactive API documentation available at [`/docs`](http://localhost:8733/docs) and specification at [`/openapi.json`](http://localhost:8733/openapi.json).
- **MusicBrainz & Native Tag Engine**:
  - **Native tag parser**: embedded tags from MP3 (ID3v1, ID3v2.2-2.4), M4A / MP4 (iTunes `ilst`), FLAC and Ogg / Opus (Vorbis comments), no external binaries.
  - **MusicBrainz through vault-raggae**: recordings from the MusicBrainz dump vault-raggae owns (`POST /v1/sql/musicbrainz`, read-only) and the release from its music catalog (`/v1/catalog/search`), at `RAGGAE_URL` (default `http://127.0.0.1:8750`). musicbrainz.org is asked only when that finds no release.
  - **Cover Art Archive & Online Client**: Fallback online client with token-bucket rate limiting and automatic 503 backoff recovery.
  - **NFO / JSON Generation**: Serializes standard Kodi/Jellyfin/Plex `album.nfo`, `artist.nfo`, and `album.json`.
- **Search & Download Pipeline**:
  - Music searching & release downloads via **Lidarr** on OVH (`http://100.67.25.118:8686`).
  - Local indexer queries via **Jackett** (`http://127.0.0.1:9117`) and **qBittorrent** (`http://127.0.0.1:8082`, its own profile; 8081 is the operator's own client, never used here).
- **Tailscale & Greencloud Gateway**:
  - Reverse proxied via Greencloud at `https://music.vaultwares.ca`.
  - Direct local address on Tailnet: `http://100.71.101.21:8733`.
- **Windows Background Service**:
  - Runs as the `VaultMusic` runnable (vault-runnables) with automatic port `8733` reclamation and Tailscale logon supervision.

---

## API Endpoints

### 1. Streaming

- `GET /api/v1/stream/:trackId` — Stream audio with Range support
- `GET /api/v1/art/:albumId` — Get album cover image

### 2. Library

- `GET /api/v1/tracks` — List tracks with search, filtering, and pagination
- `GET /api/v1/tracks/:id` — Get track details
- `GET /api/v1/albums` — List all albums with search
- `GET /api/v1/albums/:id` — Get album details with complete tracklist
- `GET /api/v1/artists` — List all artists with search
- `GET /api/v1/artists/:name` — Get artist discography, albums, and songs
- `POST /api/v1/library/scan` — Trigger library re-scan

### 3. Metadata

- `GET /api/v1/metadata/status` — Get status of local DB & online client
- `POST /api/v1/metadata/match-track` — Match single audio file
- `POST /api/v1/metadata/populate` — Start batch metadata population job

### 4. Downloads

- `GET /api/v1/downloads/search?q=...` — Search indexers and Lidarr for releases
- `GET /api/v1/downloads/lidarr/status` — Check Lidarr system status
- `GET /api/v1/downloads/lidarr/search?q=...` — Search Lidarr music database
- `POST /api/v1/downloads/lidarr/grab` — Grab release for download in Lidarr
- `POST /api/v1/downloads/add` — Push torrent/magnet to qBittorrent
- `GET /api/v1/downloads/queue` — View active downloads queue (Lidarr & qBittorrent)

---

## Service Management

Start, stop and check the `VaultMusic` runnable (id 35) from the Runnables window (Ctrl+Alt+L), the runner API on
`127.0.0.1:8760` (vault-runnables), or these scripts, which find the runnable by id (another id: `-Id` or
`$env:VAULT_MUSIC_RUNNABLE_ID`):

```powershell
service\restart.ps1   # after a pull: restart, wait for /health
service\start.ps1     # service\stop.ps1, service\status.ps1 likewise
```

The old `VaultMusic` Windows task stays disabled on purpose: don't run `service\install-task.ps1`.

---

## Quick Start

```powershell
# Install dependencies
npm install

# Start server manually
npm start

# Run unit & integration tests
npm test
```

## Desktop app (`desktop/`)

The vault-explorer Music tab as vault-music's desktop app (Electron). The same app runs in a browser at `/app/` (`/` sends there), laid out for phones and tablets, installable, with songs saved on the device for when the PC is out of reach.

```powershell
npm run desktop:install
npm run desktop
```

- **Library:** Listen Now, Songs, Artists, Albums and Playlists. The playlists are your shared ones (the same as the web app) plus the Apple Music snapshot's. Apple playlists are matched to files by artist and title; songs that aren't in the library are listed with a Request button.
- **Management:** Search & Download, Requests, Downloads (with library compression) and MusicBrainz.
- **From vault-explorer:** column picker, covers, visualizer, favorites, and plays and skips in each song's sidecar (`song.ext.json`, `listening`). vault-explorer reads the same counts.
- **Data sources:** the app talks to the service (`http://127.0.0.1:8733`, changed with ⚙). It takes tags, durations and cover art from vault-raggae (`/v1/music/tracks`).
