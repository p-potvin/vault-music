import Foundation

// MARK: - Lenient JSON

/// Any key, so the models can read the server's JSON field by field and survive a field that is missing, null, or a
/// number where a string was expected (tags come from files: a year can be "1999" or 1999).
struct AnyKey: CodingKey {
    var stringValue: String
    var intValue: Int?
    init(_ s: String) { stringValue = s }
    init?(stringValue: String) { self.stringValue = stringValue }
    init?(intValue: Int) { stringValue = String(intValue); self.intValue = intValue }
}

extension KeyedDecodingContainer where K == AnyKey {
    func str(_ key: String) -> String? {
        let k = AnyKey(key)
        if let s = try? decodeIfPresent(String.self, forKey: k) { return s }
        if let i = try? decodeIfPresent(Int.self, forKey: k) { return String(i) }
        if let d = try? decodeIfPresent(Double.self, forKey: k) { return String(d) }
        return nil
    }

    func int(_ key: String) -> Int? {
        let k = AnyKey(key)
        if let i = try? decodeIfPresent(Int.self, forKey: k) { return i }
        if let d = try? decodeIfPresent(Double.self, forKey: k), d.isFinite { return Int(d) }
        if let s = try? decodeIfPresent(String.self, forKey: k) { return Int(s.prefix(4).filter(\.isNumber)) ?? Int(s) }
        return nil
    }

    func dbl(_ key: String) -> Double? {
        let k = AnyKey(key)
        if let d = try? decodeIfPresent(Double.self, forKey: k) { return d }
        if let s = try? decodeIfPresent(String.self, forKey: k) { return Double(s) }
        return nil
    }

    func bool(_ key: String) -> Bool {
        let k = AnyKey(key)
        if let b = try? decodeIfPresent(Bool.self, forKey: k) { return b }
        if let i = try? decodeIfPresent(Int.self, forKey: k) { return i != 0 }
        return false
    }

    func songs(_ key: String) -> [Song] {
        (try? decodeIfPresent([Song].self, forKey: AnyKey(key))) ?? []
    }

    func strings(_ key: String) -> [String] {
        (try? decodeIfPresent([String].self, forKey: AnyKey(key))) ?? []
    }
}

extension KeyedEncodingContainer where K == AnyKey {
    mutating func put<T: Encodable>(_ value: T?, _ key: String) {
        if let value { try? encode(value, forKey: AnyKey(key)) }
    }
}

// MARK: - Song

/// One song of the library, as `GET /api/v1/app/library` gives it (desktop/src/library.js `mergeLibrary`, browser).
struct Song: Identifiable, Hashable, Codable {
    var id: String
    var path: String
    var title: String
    var artist: String
    var album: String
    var albumArtist: String?
    var albumId: String?
    var track: Int?
    var disc: Int?
    var year: Int?
    var genre: String?
    var duration: Double?
    var codec: String?
    var bitrate: Int?
    var sampleRate: Int?
    var size: Int64?
    var mtime: Double?
    var vwId: String?
    var origin: String?
    var instrumental: Bool = false
    var coverUrl: String?
    var src: String?
    var recordingMbid: String?
    var releaseMbid: String?
    var artistMbid: String?
    /// A song of a taste page or a playlist that is not in the library (shown greyed out, with Request).
    var missing: Bool = false
    /// In the user's own library (1.54.0's `?mine=1`); false: on the server only. nil: a server from before.
    var mine: Bool?

    init(id: String, path: String = "", title: String, artist: String, album: String) {
        self.id = id
        self.path = path
        self.title = title
        self.artist = artist
        self.album = album
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: AnyKey.self)
        let path = c.str("path") ?? ""
        id = c.str("id") ?? path
        self.path = path
        let fileName = c.str("name") ?? (path as NSString).lastPathComponent
        title = c.str("title").flatMap { $0.isEmpty ? nil : $0 } ?? (fileName as NSString).deletingPathExtension
        artist = c.str("artist").flatMap { $0.isEmpty ? nil : $0 } ?? "Unknown Artist"
        album = c.str("album").flatMap { $0.isEmpty ? nil : $0 } ?? (c.str("folder") ?? "Unknown Album")
        albumArtist = c.str("album_artist").flatMap { $0.isEmpty ? nil : $0 }
        albumId = c.str("albumId")
        track = c.int("track")
        disc = c.int("disc")
        year = c.int("year")
        genre = c.str("genre")
        duration = c.dbl("duration")
        codec = c.str("codec")
        bitrate = c.int("bitrate")
        sampleRate = c.int("sample_rate")
        size = c.int("size").map(Int64.init)
        mtime = c.dbl("mtime")
        vwId = c.str("vw_id")
        origin = c.str("origin")
        instrumental = c.bool("instrumental")
        coverUrl = c.str("coverUrl") ?? c.str("cover")
        src = c.str("src")
        recordingMbid = c.str("recording_mbid")
        releaseMbid = c.str("release_mbid")
        artistMbid = c.str("artist_mbid")
        missing = c.bool("missing")
        mine = try? c.decodeIfPresent(Bool.self, forKey: AnyKey("mine"))
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: AnyKey.self)
        c.put(id, "id"); c.put(path, "path"); c.put(title, "title"); c.put(artist, "artist"); c.put(album, "album")
        c.put(albumArtist, "album_artist"); c.put(albumId, "albumId"); c.put(track, "track"); c.put(disc, "disc")
        c.put(year, "year"); c.put(genre, "genre"); c.put(duration, "duration"); c.put(codec, "codec")
        c.put(bitrate, "bitrate"); c.put(sampleRate, "sample_rate"); c.put(size, "size"); c.put(mtime, "mtime")
        c.put(vwId, "vw_id"); c.put(origin, "origin"); c.put(instrumental, "instrumental"); c.put(coverUrl, "coverUrl")
        c.put(src, "src"); c.put(recordingMbid, "recording_mbid"); c.put(releaseMbid, "release_mbid")
        c.put(artistMbid, "artist_mbid"); c.put(missing, "missing"); c.put(mine, "mine")
    }

    static func == (a: Song, b: Song) -> Bool { a.id == b.id && a.missing == b.missing && a.mine == b.mine }
    func hash(into h: inout Hasher) { h.combine(id) }

    var displayAlbumArtist: String { albumArtist ?? artist }

    /// The stream (`/api/v1/stream/<id>`), relative to the server.
    var streamPath: String { src ?? "/api/v1/stream/\(id)" }

    /// The song's own picture, else its album's.
    var artworkPath: String? {
        if let coverUrl, !coverUrl.isEmpty { return coverUrl }
        if let albumId, !albumId.isEmpty { return "/api/v1/art/\(albumId)" }
        return nil
    }

    var albumKey: String { albumId ?? "\(NameKey.of(displayAlbumArtist))|\(NameKey.of(album))" }

    /// Songs on the server that are not in the user's library: they play, greyed out, with Add to Library (desktop
    /// tracks.js NOT_MINE). The origin (pipeline-record) says why they are there.
    var notMine: NotMine? {
        guard !missing, mine != true else { return nil }
        switch origin {
        case "catalog_requested": return .extra
        case "tastes_build_requested": return .tastePages
        default: return mine == false ? .other : nil
        }
    }

    enum NotMine {
        case extra, tastePages, other
        var icon: String { self == .tastePages ? "sparkles" : "shippingbox" }
        var why: String {
            switch self {
            case .extra: return String(localized: "Came with another download")
            case .tastePages: return String(localized: "Fetched for your taste pages")
            case .other: return String(localized: "On the server, not in your library")
            }
        }
    }

    var fileExtension: String {
        let ext = (path as NSString).pathExtension.lowercased()
        return ext.isEmpty ? "m4a" : ext
    }

    var qualityLabel: String? {
        var parts: [String] = []
        if let codec, !codec.isEmpty { parts.append(codec.uppercased()) }
        if let bitrate, bitrate > 0 { parts.append("\(bitrate >= 1000 ? bitrate / 1000 : bitrate) kbps") }
        if let sampleRate, sampleRate > 0 { parts.append(String(format: "%.1f kHz", locale: .current, Double(sampleRate) / 1000)) }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }
}

/// names.js `nameKey`, near enough: lower case, accents off, `$` as s, `&` as and, punctuation folded.
enum NameKey {
    static func of(_ s: String) -> String {
        let folded = s.folding(options: [.caseInsensitive, .diacriticInsensitive, .widthInsensitive], locale: nil)
            .replacingOccurrences(of: "$", with: "s")
            .replacingOccurrences(of: "&", with: " and ")
        let kept = folded.unicodeScalars.map { CharacterSet.alphanumerics.contains($0) ? Character($0) : " " }
        return String(kept).split(separator: " ").joined(separator: " ")
    }
}

// MARK: - Albums and artists (grouped on the phone, like the desktop's albumGroups)

struct Album: Identifiable, Hashable {
    let id: String
    var title: String
    var artist: String
    var year: Int?
    var genre: String?
    var songs: [Song]
    var addedAt: Double

    var artworkPath: String? {
        if let albumId = songs.first?.albumId, !albumId.isEmpty { return "/api/v1/art/\(albumId)" }
        return songs.first(where: { $0.coverUrl != nil })?.coverUrl
    }

    /// The songs' own pictures, for when the album folder has no cover.
    var fallbackArtworkPath: String? { songs.first(where: { $0.coverUrl != nil })?.coverUrl }

    static func == (a: Album, b: Album) -> Bool { a.id == b.id && a.songs == b.songs }
    func hash(into h: inout Hasher) { h.combine(id) }
}

struct Artist: Identifiable, Hashable {
    let id: String
    var name: String
    var albums: [Album]
    var songCount: Int

    var artworkPath: String? { albums.first?.artworkPath }

    static func == (a: Artist, b: Artist) -> Bool { a.id == b.id && a.songCount == b.songCount }
    func hash(into h: inout Hasher) { h.combine(id) }
}

// MARK: - Playlists (vault-music's shared playlists, /api/v1/profiles/playlists)

struct Playlist: Identifiable, Hashable, Decodable {
    var id: String
    var name: String
    var trackIds: [String]
    var ownerName: String?
    var ownerDeviceId: String?
    var createdAt: Date?
    var updatedAt: Double?

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: AnyKey.self)
        id = c.str("id") ?? UUID().uuidString
        name = c.str("name") ?? String(localized: "Playlist")
        trackIds = c.strings("trackIds")
        ownerName = c.str("ownerName")
        ownerDeviceId = c.str("ownerDeviceId")
        createdAt = c.dbl("createdAt").map { Date(timeIntervalSince1970: $0 / 1000) }
        updatedAt = c.dbl("updatedAt")
    }
}

// MARK: - Taste pages (vault-raggae's sections, /api/v1/taste/pages/:page/view)

enum TastePage: String, CaseIterable, Identifiable {
    case forYou = "for_you", discover, newReleases = "new_releases"
    var id: String { rawValue }
    var title: String {
        switch self {
        case .forYou: return String(localized: "For You")
        case .discover: return String(localized: "Discover")
        case .newReleases: return String(localized: "New Releases")
        }
    }
    var blurb: String {
        switch self {
        case .forYou: return String(localized: "Near what you play, little of what you skip")
        case .discover: return String(localized: "Songs you barely know, close to your taste")
        case .newReleases: return String(localized: "The last 90 days, by your artists and genres")
        }
    }
}

struct TasteView: Decodable {
    var sections: [TasteSection]
    var remote: Bool
    /// The songs it names that are on the server but not in the user's library.
    var here: [Song]

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: AnyKey.self)
        sections = (try? c.decodeIfPresent([TasteSection].self, forKey: AnyKey("sections"))) ?? []
        remote = c.bool("remote")
        here = c.songs("here")
    }
}

struct TasteSection: Decodable, Identifiable, Hashable {
    var title: String
    var total: Int
    var items: [TasteItem]
    var id: String { title }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: AnyKey.self)
        title = c.str("title").map(ServerText.line) ?? String(localized: "Picks")
        items = (try? c.decodeIfPresent([TasteItem].self, forKey: AnyKey("items"))) ?? []
        total = c.int("total") ?? items.count
    }

    static func == (a: TasteSection, b: TasteSection) -> Bool { a.title == b.title && a.items.count == b.items.count }
    func hash(into h: inout Hasher) { h.combine(title) }
}

/// A square of a taste row: a made-up `playlist` (30 songs around one idea), a library `album` (by its songs'
/// vw_ids), a `release` (album, EP or single, perhaps not here yet), or a lone song (a build from before).
struct TasteItem: Decodable, Identifiable, Hashable {
    var kind: String
    var pid: String?
    var title: String?
    var artist: String?
    var album: String?
    var description: String?
    var vwId: String?
    var vwIds: [String]
    var releaseMbid: String?
    var releaseGroupMbid: String?
    var recordingMbid: String?
    var artistMbid: String?
    var cover: String?
    var date: String?
    var type: String?
    var duration: Double?
    var songs: [TasteItem]

    var id: String {
        "\(kind):\(pid ?? releaseMbid ?? vwId ?? recordingMbid ?? "\(artist ?? "")|\(title ?? "")")"
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: AnyKey.self)
        kind = c.str("kind") ?? "song"
        pid = c.str("id")
        title = c.str("title")
        artist = c.str("artist")
        album = c.str("album")
        description = c.str("description").map(ServerText.line)
        if kind == "playlist" { title = title.map(ServerText.line) }       // a made-up name; albums and songs keep theirs
        vwId = c.str("vw_id")
        vwIds = c.strings("vw_ids")
        releaseMbid = c.str("release_mbid")
        releaseGroupMbid = c.str("release_group_mbid")
        recordingMbid = c.str("recording_mbid")
        artistMbid = c.str("artist_mbid")
        cover = c.str("cover")
        date = c.str("date") ?? c.str("release_date")
        type = c.str("type") ?? c.str("primary_type")
        duration = c.dbl("duration")
        songs = (try? c.decodeIfPresent([TasteItem].self, forKey: AnyKey("songs"))) ?? []
    }

    /// The title a release / album square shows (a lone song shows as its album).
    var squareTitle: String? { kind == "album" || kind == "release" || kind == "playlist" ? title : (album ?? title) }

    /// The Cover Art Archive's front for the release (desktop views.js `caa`).
    var coverURL: URL? {
        if let cover, let url = URL(string: cover), url.scheme != nil { return url }
        if let releaseMbid { return URL(string: "https://coverartarchive.org/release/\(releaseMbid)/front-500") }
        if let releaseGroupMbid { return URL(string: "https://coverartarchive.org/release-group/\(releaseGroupMbid)/front-500") }
        return nil
    }

    var coverPath: String? {
        if let cover, cover.hasPrefix("/") { return cover }
        return coverURL?.absoluteString
    }

    /// As a song not in the library (Request, Not for me by artist|title).
    var asMissingSong: Song {
        var s = Song(id: "missing:\(vwId ?? recordingMbid ?? "\(artist ?? "")|\(title ?? "")")",
                     title: title ?? "Unknown", artist: artist ?? "Unknown Artist", album: album ?? "")
        s.vwId = vwId
        s.recordingMbid = recordingMbid
        s.releaseMbid = releaseMbid
        s.artistMbid = artistMbid
        s.duration = duration
        s.missing = true
        return s
    }
}

// MARK: - Lyrics and credits

struct LyricsLine: Identifiable, Hashable {
    let id: Int
    let time: Double?       // nil: plain lyrics, not timestamped
    let text: String
}

struct Credits: Decodable {
    struct Person: Decodable, Hashable {
        var name: String
        var legal: String?
        var detail: String?
        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: AnyKey.self)
            name = c.str("name") ?? "?"
            legal = c.str("legal")
            detail = c.str("detail")
        }
    }
    struct Section: Decodable, Hashable, Identifiable {
        var role: String
        var people: [Person]
        var id: String { role }
        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: AnyKey.self)
            role = c.str("role") ?? c.str("key") ?? "Credits"
            people = (try? c.decodeIfPresent([Person].self, forKey: AnyKey("people"))) ?? []
        }
    }
    var sections: [Section]
    var label: String?
    var copyright: String?
    var year: Int?

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: AnyKey.self)
        sections = (try? c.decodeIfPresent([Section].self, forKey: AnyKey("sections"))) ?? []
        label = c.str("label")
        copyright = c.str("copyright")
        year = c.int("year")
    }
}

// MARK: - Catalog search and requests

struct CatalogRelease: Decodable, Identifiable, Hashable {
    var title: String
    var artist: String
    var year: Int?
    var genres: [String]
    var cover: String?
    var mbid: String?
    var id: String { mbid ?? "\(artist)|\(title)" }

    init(title: String, artist: String, year: Int? = nil, cover: String? = nil, mbid: String? = nil) {
        self.title = title
        self.artist = artist
        self.year = year
        self.genres = []
        self.cover = cover
        self.mbid = mbid
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: AnyKey.self)
        title = c.str("title") ?? "?"
        let credits = c.strings("cast_or_credits")
        artist = c.str("subtitle_or_artist") ?? credits.first ?? ""
        year = c.int("year") ?? c.int("release_date")
        genres = c.strings("genres")
        cover = c.str("poster_url")
        if let ids = try? c.nestedContainer(keyedBy: AnyKey.self, forKey: AnyKey("external_ids")) {
            mbid = ids.str("mbid")
        }
    }

    var coverURL: URL? {
        if let cover, !cover.isEmpty { return URL(string: cover) }
        if let mbid { return URL(string: "https://coverartarchive.org/release/\(mbid)/front-500") }
        return nil
    }
}

/// What `/api/v1/search/catalog` answers; `here`: the songs of its releases that are on the server.
struct CatalogAnswer: Decodable {
    var results: [CatalogRelease]
    var here: [Song]

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: AnyKey.self)
        results = (try? c.decodeIfPresent([CatalogRelease].self, forKey: AnyKey("results"))) ?? []
        here = c.songs("here")
    }
}

/// What the lyrics and sound searches answer: songs of the server by vw_id.
struct SongHits: Decodable {
    struct Hit: Decodable {
        var vwId: String?
        init(from decoder: Decoder) throws { vwId = try decoder.container(keyedBy: AnyKey.self).str("vw_id") }
    }
    var hits: [Hit]
    var here: [Song]

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: AnyKey.self)
        hits = (try? c.decodeIfPresent([Hit].self, forKey: AnyKey("hits"))) ?? []
        here = c.songs("here")
    }
}

/// An album's whole song list (`POST /api/v1/album-tracks`): MusicBrainz's, each with the server's copy when there is one.
struct AlbumTrackList: Decodable {
    struct Track: Decodable {
        var id: String?
        var disc: Int?
        var number: Int?
        var title: String
        var artist: String?
        var length: Double?
        var recordingMbid: String?

        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: AnyKey.self)
            id = c.str("id")
            disc = c.int("disc")
            number = c.int("n")
            title = c.str("title") ?? ""
            artist = c.str("artist")
            length = c.dbl("length")
            recordingMbid = c.str("recording_mbid")
        }
    }
    var title: String?
    var artist: String?
    var releaseGroup: String?
    var tracks: [Track]
    var here: [Song]

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: AnyKey.self)
        tracks = (try? c.decodeIfPresent([Track].self, forKey: AnyKey("tracks"))) ?? []
        here = c.songs("here")
        if let a = try? c.nestedContainer(keyedBy: AnyKey.self, forKey: AnyKey("album")) {
            title = a.str("title")
            artist = a.str("artist")
            releaseGroup = a.str("rg_mbid")
        }
    }
}

struct MusicRequest: Decodable, Identifiable, Hashable {
    var id: String
    var kind: String
    var artist: String
    var album: String?
    var title: String?
    var status: String
    var createdAt: String?
    var error: String?

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: AnyKey.self)
        id = c.str("id") ?? UUID().uuidString
        kind = c.str("kind") ?? "album"
        artist = c.str("artist") ?? ""
        album = c.str("album")
        title = c.str("title")
        status = c.str("status") ?? "queued"
        createdAt = c.str("createdAt") ?? c.str("created_at")
        error = c.str("note") ?? c.str("error")
    }

    var name: String { title ?? album ?? artist }
}
