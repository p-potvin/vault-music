import Foundation

/// Listening history, as the desktop and the web app send it (desktop/renderer/js/history-event.js `toEvent`): only
/// anonymized fields (the song's ids, times, the kind of list, shuffle / repeat, a random session id), `device: ios`.
/// Queued on the phone, per server, and sent to `POST /api/v1/history` (vault-raggae's taste profile on that device)
/// whenever it answers; a remote-library server keeps them as its own (routes/history.js).
@MainActor
final class HistoryQueue {
    static let shared = HistoryQueue()
    static let session = UUID().uuidString.lowercased()

    private var flushing = false

    private func fileURL(for server: Server) -> URL {
        Storage.serverFolder(server).appendingPathComponent("history-queue.json")
    }

    private func read(_ server: Server) -> [[String: Any]] {
        guard let d = try? Data(contentsOf: fileURL(for: server)),
              let list = try? JSONSerialization.jsonObject(with: d) as? [[String: Any]] else { return [] }
        return list
    }

    private func write(_ list: [[String: Any]], _ server: Server) {
        if let d = try? JSONSerialization.data(withJSONObject: Array(list.suffix(5000))) {
            try? d.write(to: fileURL(for: server), options: .atomic)
        }
    }

    var pending: Int { API.shared.server.map { read($0).count } ?? 0 }

    /// One event. `kind`: play | skip | favorite | unfavorite | playlist_add | playlist_remove | not_for_me |
    /// not_for_me_clear; `target` (Not for me): song | album | artist.
    func log(_ kind: String, song: Song, listened: Double? = nil, context: PlayContext? = nil,
             shuffle: Bool? = nil, repeatMode: String? = nil, target: String? = nil) {
        guard let server = API.shared.server else { return }
        if song.missing && target == nil { return }
        let iso = ISO8601DateFormatter()
        iso.formatOptions = [.withInternetDateTime]
        var e: [String: Any] = [
            "at": iso.string(from: Date()),
            "kind": kind,
            "device": "ios",
            "session": Self.session,
            "source": "vault-music-ios",
        ]
        func v(_ x: Any?) -> Any { x ?? NSNull() }
        e["vw_id"] = v(song.vwId)
        e["recording_mbid"] = v(song.recordingMbid)
        e["release_mbid"] = v(song.releaseMbid)
        e["artist_mbid"] = v(song.artistMbid)
        e["listened_s"] = v(listened.map { ($0 * 10).rounded() / 10 })
        e["length_s"] = v(song.duration)
        e["context"] = v(context?.historyContext)
        e["shuffle"] = v(shuffle)
        e["repeat"] = v(repeatMode)
        if let target { e["target"] = target }
        let byMbid = (target == "album" && song.releaseMbid != nil) || (target == "artist" && song.artistMbid != nil)
        if song.vwId == nil && !byMbid {
            e["title_key"] = "\(Self.norm(song.artist))|\(Self.norm(song.title))"
        }
        var q = read(server)
        q.append(e)
        write(q, server)
        Task { await flush() }
    }

    func flush() async {
        guard !flushing, let server = API.shared.server else { return }
        let events = read(server)
        guard !events.isEmpty else { return }
        flushing = true
        defer { flushing = false }
        do {
            _ = try await API.shared.data("/api/v1/history", method: "POST", body: ["events": events], timeout: 20, server: server)
            // only what was sent: events added meanwhile stay
            write(Array(read(server).dropFirst(events.count)), server)
        } catch {
            // the server is away: kept for the next try
        }
    }

    static func norm(_ s: String) -> String {
        let folded = s.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: nil).lowercased()
        let allowed = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyz0123456789")
        let mapped = folded.unicodeScalars.map { allowed.contains($0) ? Character($0) : " " }
        return String(mapped).split(separator: " ").joined(separator: " ")
    }
}

/// Where a song was played from: the history's `context` (history-event.js `contextOf`).
enum PlayContext: Hashable {
    case library, album, artist, playlist, favorites, search, taste(TastePage), downloads, other

    var historyContext: String {
        switch self {
        case .library, .downloads: return "library"
        case .album: return "album"
        case .artist: return "artist"
        case .playlist, .favorites: return "playlist"
        case .search: return "search"
        case .taste(let page): return page.rawValue
        case .other: return "other"
        }
    }
}

/// The app's folders on the phone, per server.
enum Storage {
    static var appSupport: URL {
        let u = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("VaultMusic", isDirectory: true)
        try? FileManager.default.createDirectory(at: u, withIntermediateDirectories: true)
        return u
    }

    static func serverFolder(_ server: Server) -> URL {
        let u = appSupport.appendingPathComponent(server.id.uuidString, isDirectory: true)
        try? FileManager.default.createDirectory(at: u, withIntermediateDirectories: true)
        return u
    }

    /// Downloaded songs (kept out of iCloud backups: they can be fetched again).
    static func downloadsFolder(_ server: Server) -> URL {
        var u = serverFolder(server).appendingPathComponent("Downloads", isDirectory: true)
        if !FileManager.default.fileExists(atPath: u.path) {
            try? FileManager.default.createDirectory(at: u, withIntermediateDirectories: true)
            var values = URLResourceValues()
            values.isExcludedFromBackup = true
            try? u.setResourceValues(values)
        }
        return u
    }

    static var artworkCache: URL {
        let u = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("Artwork", isDirectory: true)
        try? FileManager.default.createDirectory(at: u, withIntermediateDirectories: true)
        return u
    }
}
