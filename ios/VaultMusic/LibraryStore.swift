import Foundation
import Observation

/// The active server's library on the phone: its songs (`GET /api/v1/app/library`), grouped into albums and
/// artists, its playlists (`/api/v1/profiles/playlists`) and favorites (the shared settings' `favorites`, by path).
/// A copy of the last answer is kept per server, so the app opens at once and plays downloads when the server is
/// out of reach.
@MainActor
@Observable
final class LibraryStore {
    enum Phase: Equatable { case idle, loading, ready, offline(String), failed(String) }

    private(set) var server: Server?
    private(set) var phase: Phase = .idle
    private(set) var songs: [Song] = []
    private(set) var albums: [Album] = []
    private(set) var artists: [Artist] = []
    private(set) var playlists: [Playlist] = []
    /// This device's Apple Music import (AppleImport.swift).
    private(set) var applePlaylists: [ApplePlaylist] = []
    private(set) var favoritePaths: [String] = []
    private(set) var genres: [String] = []
    private(set) var lastScan: String?

    private var byId: [String: Song] = [:]
    private var byVw: [String: Song] = [:]
    private var byPath: [String: Song] = [:]
    private var albumById: [String: Album] = [:]
    private var artistById: [String: Artist] = [:]
    private var favoriteSet: Set<String> = []
    @ObservationIgnored private var sharedSettings: [String: Any] = [:]

    var isOffline: Bool { if case .offline = phase { return true } else { return false } }

    // MARK: - Lookups

    func song(id: String) -> Song? { byId[id] }
    func song(vwId: String?) -> Song? { vwId.flatMap { byVw[$0] } }
    func album(id: String) -> Album? { albumById[id] }
    func artist(id: String) -> Artist? { artistById[id] }
    func artist(named name: String) -> Artist? { artistById[NameKey.of(name)] }
    func album(of song: Song) -> Album? { albumById[song.albumKey] }
    func playlist(id: String) -> Playlist? { playlists.first { $0.id == id } }

    func songs(of playlist: Playlist) -> [Song] { playlist.trackIds.compactMap { byId[$0] } }

    /// An imported playlist's songs, once each: the library's, or a greyed out one to request.
    func songs(of playlist: ApplePlaylist) -> [Song] {
        var seen = Set<String>()
        return playlist.tracks.compactMap { t in
            var song: Song
            if let id = t.id, let here = byId[id] {
                song = here
            } else {
                song = Song(id: "missing:\(NameKey.of(t.artist))|\(NameKey.of(t.title))", title: t.title, artist: t.artist, album: t.album)
                song.missing = true
            }
            return seen.insert(song.id).inserted ? song : nil
        }
    }

    var favorites: [Song] { favoritePaths.compactMap { byPath[$0.lowercased()] } }
    func isFavorite(_ song: Song) -> Bool { favoriteSet.contains(song.path.lowercased()) }

    var recentlyAdded: [Album] {
        albums.sorted { $0.addedAt > $1.addedAt }.prefix(60).map { $0 }
    }

    /// Library songs a taste item stands for (an album square by its vw_ids, a song by its own).
    func librarySongs(for item: TasteItem) -> [Song] {
        if item.kind == "album" { return item.vwIds.compactMap { byVw[$0] } }
        if item.kind == "playlist" { return item.songs.compactMap { $0.vwId.flatMap { byVw[$0] } } }
        if let s = item.vwId.flatMap({ byVw[$0] }) { return [s] }
        return []
    }

    /// The library album a taste square is, matched by its songs, else by artist and title.
    func libraryAlbum(for item: TasteItem) -> Album? {
        if let s = librarySongs(for: item).first, let a = album(of: s) { return a }
        guard let title = item.squareTitle else { return nil }
        let t = NameKey.of(title), ar = NameKey.of(item.artist ?? "")
        return albums.first { NameKey.of($0.title) == t && (ar.isEmpty || NameKey.of($0.artist) == ar) }
    }

    // MARK: - Loading

    func switchTo(_ server: Server?) {
        if let server, server.id == self.server?.id, phase != .idle {
            // the same server, edited in Settings (a new address or name): keep the copy, read it again from there
            if server != self.server {
                self.server = server
                Task { await reload() }
            }
            return
        }
        self.server = server
        songs = []; albums = []; artists = []; playlists = []; applePlaylists = []; favoritePaths = []; favoriteSet = []
        index([])
        phase = .idle
        guard let server else { return }
        if let cached = try? Data(contentsOf: cacheURL(server)), let list = Self.decode(cached) {
            apply(list)
        }
        if let d = try? Data(contentsOf: playlistsCacheURL(server)),
           let pls = try? JSONDecoder().decode([Playlist].self, from: d) {
            playlists = pls
        }
        if let d = try? Data(contentsOf: appleCacheURL(server)) { applePlaylists = Self.applePlaylists(d) }
        if let d = try? Data(contentsOf: settingsCacheURL(server)),
           let obj = try? JSONSerialization.jsonObject(with: d) as? [String: Any] {
            applySettings(obj)
        }
        Task { await reload() }
    }

    func reload() async {
        guard let server else { return }
        if songs.isEmpty { phase = .loading }
        do {
            let data = try await API.shared.data("/api/v1/app/library", timeout: 120, server: server)
            guard server.id == self.server?.id else { return }
            guard let list = Self.decode(data) else { throw APIError(message: "The library could not be read", status: nil) }
            try? data.write(to: cacheURL(server), options: .atomic)
            apply(list)
            phase = .ready
            await reloadPlaylists()
            await reloadApplePlaylists()
            await reloadSettings()
            if let h = try? await API.shared.health(of: server) { lastScan = h.lastScan }
        } catch {
            guard server.id == self.server?.id else { return }
            let message = (error as? APIError)?.status == 503 ? "The server is still indexing its library" : error.localizedDescription
            phase = songs.isEmpty ? .failed(message) : .offline(message)
        }
    }

    /// The desktop polls `/health`'s `library.lastScan` to reload; the phone does it when it comes back to the app.
    func refreshIfChanged() async {
        guard let server, let h = try? await API.shared.health(of: server) else {
            if !songs.isEmpty, phase == .ready { phase = .offline("The server is out of reach") }
            return
        }
        if h.lastScan != lastScan || phase != .ready { await reload() }
        else { await reloadPlaylists() }
    }

    func reloadPlaylists() async {
        guard let server else { return }
        if let d = try? await API.shared.data("/api/v1/profiles/playlists/all", timeout: 15, server: server),
           let pls = try? JSONDecoder().decode([Playlist].self, from: d) {
            playlists = pls
            try? d.write(to: playlistsCacheURL(server), options: .atomic)
        }
    }

    /// Empty from a server without imports: the copy kept is then left as it is.
    func reloadApplePlaylists() async {
        guard let server else { return }
        if let d = try? await API.shared.data("/api/v1/apple-import", timeout: 60, server: server), server.id == self.server?.id {
            applePlaylists = Self.applePlaylists(d)
            try? d.write(to: appleCacheURL(server), options: .atomic)
        }
    }

    private static func applePlaylists(_ data: Data) -> [ApplePlaylist] {
        struct Answer: Decodable { var playlists: [ApplePlaylist] }
        let list = (try? JSONDecoder().decode(Answer.self, from: data))?.playlists ?? []
        return list.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
    }

    private func reloadSettings() async {
        guard let server else { return }
        if let d = try? await API.shared.data("/api/v1/app/settings", timeout: 15, server: server),
           let obj = try? JSONSerialization.jsonObject(with: d) as? [String: Any] {
            try? d.write(to: settingsCacheURL(server), options: .atomic)
            applySettings(obj)
        }
    }

    private func applySettings(_ obj: [String: Any]) {
        sharedSettings = obj
        favoritePaths = (obj["favorites"] as? [String]) ?? []
        favoriteSet = Set(favoritePaths.map { $0.lowercased() })
    }

    private static func decode(_ data: Data) -> [Song]? {
        struct Wrapper: Decodable { var items: [Song] }
        return (try? JSONDecoder().decode(Wrapper.self, from: data))?.items
    }

    private func cacheURL(_ s: Server) -> URL { Storage.serverFolder(s).appendingPathComponent("library.json") }
    private func playlistsCacheURL(_ s: Server) -> URL { Storage.serverFolder(s).appendingPathComponent("playlists.json") }
    private func appleCacheURL(_ s: Server) -> URL { Storage.serverFolder(s).appendingPathComponent("apple.json") }
    private func settingsCacheURL(_ s: Server) -> URL { Storage.serverFolder(s).appendingPathComponent("settings.json") }

    private func apply(_ list: [Song]) {
        songs = list.sorted { $0.title.localizedStandardCompare($1.title) == .orderedAscending }
        index(songs)
    }

    private func index(_ list: [Song]) {
        byId = Dictionary(list.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        byVw = Dictionary(list.compactMap { s in s.vwId.map { ($0, s) } }, uniquingKeysWith: { a, _ in a })
        byPath = Dictionary(list.map { ($0.path.lowercased(), $0) }, uniquingKeysWith: { a, _ in a })

        var groups: [String: [Song]] = [:]
        for s in list { groups[s.albumKey, default: []].append(s) }
        var albumList: [Album] = []
        for (key, items) in groups {
            let sorted = items.sorted {
                ($0.disc ?? 1, $0.track ?? 999, $0.title) < ($1.disc ?? 1, $1.track ?? 999, $1.title)
            }
            let first = sorted[0]
            // the most common album artist (a compilation's songs each name their own artist)
            let artist = Self.mostCommon(sorted.map(\.displayAlbumArtist)) ?? first.displayAlbumArtist
            albumList.append(Album(id: key, title: first.album, artist: artist,
                                   year: sorted.compactMap(\.year).max(), genre: Self.mostCommon(sorted.compactMap(\.genre)),
                                   songs: sorted, addedAt: sorted.compactMap(\.mtime).max() ?? 0))
        }
        albums = albumList.sorted { $0.title.localizedStandardCompare($1.title) == .orderedAscending }
        albumById = Dictionary(albums.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })

        var byArtist: [String: (names: [String], albums: [Album], count: Int)] = [:]
        for a in albums {
            let key = NameKey.of(a.artist)
            var e = byArtist[key] ?? (names: [], albums: [], count: 0)
            e.names.append(a.artist); e.albums.append(a); e.count += a.songs.count
            byArtist[key] = e
        }
        artists = byArtist.map { key, e in
            Artist(id: key, name: Self.mostCommon(e.names) ?? e.names[0],
                   albums: e.albums.sorted { ($0.year ?? 0) > ($1.year ?? 0) }, songCount: e.count)
        }.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
        artistById = Dictionary(artists.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })

        let genreCounts = Dictionary(grouping: list.compactMap { $0.genre?.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }, by: { $0 })
        genres = genreCounts.sorted { $0.value.count > $1.value.count }.prefix(24).map(\.key)
    }

    private static func mostCommon(_ list: [String]) -> String? {
        guard !list.isEmpty else { return nil }
        var counts: [String: Int] = [:]
        for s in list { counts[s, default: 0] += 1 }
        return counts.max { $0.value < $1.value || ($0.value == $1.value && $0.key > $1.key) }?.key
    }

    // MARK: - Favorites (shared settings, by path)

    func toggleFavorite(_ song: Song) async {
        guard !song.missing else { return }
        let was = isFavorite(song)
        var list = favoritePaths
        if was { list.removeAll { $0.lowercased() == song.path.lowercased() } } else { list.append(song.path) }
        favoritePaths = list
        favoriteSet = Set(list.map { $0.lowercased() })
        HistoryQueue.shared.log(was ? "unfavorite" : "favorite", song: song)
        do {
            _ = try await API.shared.data("/api/v1/app/settings", method: "PUT", body: ["favorites": list], timeout: 15)
        } catch {
            Toasts.shared.show("Favorites not saved: \(error.localizedDescription)", style: .error)
        }
    }

    // MARK: - Playlists

    @discardableResult
    func createPlaylist(named name: String, with songs: [Song] = []) async -> Playlist? {
        do {
            let d = try await API.shared.data("/api/v1/profiles/playlists", method: "POST",
                                              body: ["name": name, "trackIds": songs.filter { !$0.missing }.map(\.id)])
            let pl = try JSONDecoder().decode(Playlist.self, from: d)
            await reloadPlaylists()
            Toasts.shared.show("Playlist “\(name)” created", style: .success)
            return pl
        } catch {
            Toasts.shared.show("Could not create the playlist: \(error.localizedDescription)", style: .error)
            return nil
        }
    }

    /// Adds the songs a playlist does not hold yet (the server keeps one of each); says how many were there.
    func add(_ songs: [Song], to playlist: Playlist) async {
        let have = Set(playlist.trackIds)
        let todo = songs.filter { !$0.missing && !have.contains($0.id) }
        var added = 0
        var failure: Error?
        for s in todo {
            do {
                _ = try await API.shared.data("/api/v1/profiles/playlists/\(playlist.id)/tracks", method: "POST", body: ["trackId": s.id])
                HistoryQueue.shared.log("playlist_add", song: s, context: .playlist)
                added += 1
            } catch {
                failure = error
                break
            }
        }
        await reloadPlaylists()
        if let failure {
            let done = added == 0 ? "" : added == 1 ? " (1 song was added first)" : " (\(added) songs were added first)"
            Toasts.shared.show("Not added: \(failure.localizedDescription)\(done)", style: .error)
        } else if todo.isEmpty {
            Toasts.shared.show("Already in “\(playlist.name)”")
        } else {
            Toasts.shared.show(added == 1 ? "Added to “\(playlist.name)”" : "\(added) songs added to “\(playlist.name)”", style: .success)
        }
    }

    func remove(_ songs: [Song], from playlist: Playlist) async {
        for s in songs {
            _ = try? await API.shared.data("/api/v1/profiles/playlists/\(playlist.id)/tracks/\(s.id)", method: "DELETE")
            HistoryQueue.shared.log("playlist_remove", song: s, context: .playlist)
        }
        await reloadPlaylists()
    }

    /// A new order for the songs the phone shows (`visibleOrder`: the ids of `songs(of:)`, moved). The server keeps
    /// the whole list, songs this copy of the library can't match included, so they keep their places: only the
    /// shown songs' slots are refilled, in the new order. The list is read fresh first, so songs another device added
    /// or removed meanwhile are kept or left out.
    func reorder(_ playlist: Playlist, visibleOrder: [String]) async {
        let local = Self.merge(visibleOrder, into: playlist.trackIds)
        if let i = playlists.firstIndex(where: { $0.id == playlist.id }) { playlists[i].trackIds = local }
        var base = playlist.trackIds
        if let d = try? await API.shared.data("/api/v1/profiles/playlists/\(playlist.id)", timeout: 15),
           let fresh = try? JSONDecoder().decode(Playlist.self, from: d), fresh.id == playlist.id {
            base = fresh.trackIds
        }
        let merged = Self.merge(visibleOrder, into: base)
        do {
            _ = try await API.shared.data("/api/v1/profiles/playlists/\(playlist.id)", method: "PUT", body: ["trackIds": merged])
        } catch {
            Toasts.shared.show("New order not saved: \(error.localizedDescription)", style: .error)
        }
        await reloadPlaylists()
    }

    /// `full` with the ids of `visibleOrder` it holds put in that order, in the slots they held; every other id stays.
    nonisolated static func merge(_ visibleOrder: [String], into full: [String]) -> [String] {
        let shown = Set(visibleOrder)
        let slots = full.indices.filter { shown.contains(full[$0]) }
        let present = Set(slots.map { full[$0] })
        let ordered = visibleOrder.filter { present.contains($0) }
        guard ordered.count == slots.count else { return full }   // duplicates: leave the list as it is
        var out = full
        for (slot, id) in zip(slots, ordered) { out[slot] = id }
        return out
    }

    func rename(_ playlist: Playlist, to name: String) async {
        _ = try? await API.shared.data("/api/v1/profiles/playlists/\(playlist.id)", method: "PUT", body: ["name": name])
        await reloadPlaylists()
    }

    func delete(_ playlist: Playlist) async {
        _ = try? await API.shared.data("/api/v1/profiles/playlists/\(playlist.id)", method: "DELETE")
        await reloadPlaylists()
        Toasts.shared.show("Playlist “\(playlist.name)” deleted")
    }

    // MARK: - Requests and Keep

    /// Asks for a song (kind track) or an album. A song already here as an extra or a taste-pages song becomes
    /// yours at once, with no download (`inLibrary`, request-service `promoteInLibrary`).
    func request(kind: String, artist: String, title: String? = nil, album: String? = nil) async {
        var body: [String: Any] = ["kind": kind, "artist": artist, "source": "vault-music-ios"]
        if let title, !title.isEmpty { body["title"] = title }
        if let album, !album.isEmpty { body["album"] = album }
        let name = title ?? album ?? artist
        do {
            let r = try await API.shared.json("/api/v1/requests", method: "POST", body: body)
            Haptics.success()
            if r["inLibrary"] as? Bool == true {
                Toasts.shared.show("“\(name)” was already here: it is yours now", style: .success)
                await reload()
            } else if r["duplicate"] as? Bool == true {
                Toasts.shared.show("“\(name)” is already requested")
            } else {
                Toasts.shared.show("Requested “\(name)”", style: .success)
            }
        } catch {
            Toasts.shared.show("Not requested: \(error.localizedDescription)", style: .error)
        }
    }

    func keep(_ songs: [Song]) async {
        for s in songs { await request(kind: "track", artist: s.artist, title: s.title, album: s.album) }
    }

    /// Not for me: a history event with a target; vault-raggae keeps the mark and leaves the item out of the
    /// generated pages (a later play lifts it).
    func notForMe(_ song: Song, target: String) {
        HistoryQueue.shared.log("not_for_me", song: song, target: target)
        Haptics.soft()
        let what = target == "song" ? "“\(song.title)”" : target == "album" ? "the album “\(song.album)”" : song.artist
        Toasts.shared.show("Less of \(what) in For You and Discover")
    }
}
