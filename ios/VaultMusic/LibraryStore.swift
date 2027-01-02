import Foundation
import Observation

/// The user's library on the phone: their own songs (`GET /api/v1/app/library?mine=1`), grouped into albums and
/// artists. The other songs of the server are like the catalog's, except that they play: `here` holds the ones an
/// answer named (a taste page, a search, an album), found by id, vw_id, path and album, and in no list. Also the
/// playlists (`/api/v1/profiles/playlists`) and favorites (the shared settings' `favorites`, by path).
/// A copy of the last answer is kept per server, so the app opens at once and plays downloads when the server is
/// out of reach.
@MainActor
@Observable
final class LibraryStore {
    /// The app's one store, for what is not a view (TasteStore hands it the songs its answers name).
    static weak var current: LibraryStore?

    enum Phase: Equatable { case idle, loading, ready, offline(String), failed(String) }

    private(set) var server: Server?
    private(set) var phase: Phase = .idle
    private(set) var songs: [Song] = []
    /// On the server, not in the user's library, by id.
    private(set) var here: [String: Song] = [:]
    private(set) var albums: [Album] = []
    private(set) var artists: [Artist] = []
    private(set) var playlists: [Playlist] = []
    /// This device's Apple Music import (AppleImport.swift).
    private(set) var applePlaylists: [ApplePlaylist] = []
    private(set) var favoritePaths: [String] = []
    private(set) var lastScan: String?

    private var byId: [String: Song] = [:]
    private var byVw: [String: Song] = [:]
    private var byPath: [String: Song] = [:]
    private var albumById: [String: Album] = [:]          // with the album's songs that are only on the server
    private var albumByName: [String: String] = [:]       // "artist|title" -> id
    /// Songs and albums asked for since the app opened (their button says Requested).
    private var requested: Set<String> = []
    private var trackLists: [String: AlbumTrackList] = [:]
    @ObservationIgnored private var searchKeys: SearchKeys?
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
    /// The artist's page: the user's own albums by them, else the catalog's.
    func artistRoute(_ name: String) -> Route { artist(named: name).map { Route.artist($0.id) } ?? Route.catalogArtist(name) }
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
        guard let title = item.squareTitle, let artist = item.artist, !artist.isEmpty else { return nil }
        return album(titled: title, by: artist)
    }

    /// An album of the server by its names: the user's, or one that is only there.
    func album(titled title: String, by artist: String) -> Album? {
        albumByName[Self.albumName(artist, title)].flatMap { albumById[$0] }
    }

    /// Some of its songs are the user's own.
    func isMine(_ album: Album) -> Bool { album.songs.contains { $0.notMine == nil } }

    private static func albumName(_ artist: String, _ title: String) -> String { "\(NameKey.of(artist))|\(NameKey.of(title))" }

    /// The library's words, folded once and kept until the library changes: a search reads them at every letter.
    struct SearchKeys {
        var artists: [(key: String, value: Artist)]
        var albums: [(key: String, value: Album)]
        var songs: [(key: String, title: String, value: Song)]
    }

    func searchable() -> SearchKeys {
        if let searchKeys { return searchKeys }
        let k = SearchKeys(artists: artists.map { (NameKey.of($0.name), $0) },
                           albums: albums.map { (NameKey.of("\($0.title) \($0.artist)"), $0) },
                           songs: songs.map { (NameKey.of("\($0.title) \($0.artist) \($0.album)"), NameKey.of($0.title), $0) })
        searchKeys = k
        return k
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
        songs = []; here = [:]; playlists = []; applePlaylists = []; favoritePaths = []; favoriteSet = []
        requested = []; trackLists = [:]
        index()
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
            let data = try await API.shared.data("/api/v1/app/library?mine=1", timeout: 120, server: server)
            guard server.id == self.server?.id else { return }
            guard let list = Self.decode(data) else { throw APIError(message: String(localized: "The library could not be read"), status: nil) }
            try? data.write(to: cacheURL(server), options: .atomic)
            apply(list)
            phase = .ready
            await reloadPlaylists()
            await reloadApplePlaylists()
            await reloadSettings()
            if let h = try? await API.shared.health(of: server) { lastScan = h.lastScan }
        } catch {
            guard server.id == self.server?.id else { return }
            let message = (error as? APIError)?.status == 503 ? String(localized: "The server is still indexing its library") : error.localizedDescription
            phase = songs.isEmpty ? .failed(message) : .offline(message)
        }
    }

    /// The desktop polls `/health`'s `library.lastScan` to reload; the phone does it when it comes back to the app.
    func refreshIfChanged() async {
        guard let server, let h = try? await API.shared.health(of: server) else {
            if !songs.isEmpty, phase == .ready { phase = .offline(String(localized: "The server is out of reach")) }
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

    /// `items`: the user's songs. `here`: others they played or that a shared playlist holds. A server from before
    /// 1.54.0 answers with every song in `items`, and no `here`.
    private struct Answer: Decodable {
        var items: [Song]
        var here: [Song]?
    }

    private static func decode(_ data: Data) -> Answer? { try? JSONDecoder().decode(Answer.self, from: data) }

    private func cacheURL(_ s: Server) -> URL { Storage.serverFolder(s).appendingPathComponent("library.json") }
    private func playlistsCacheURL(_ s: Server) -> URL { Storage.serverFolder(s).appendingPathComponent("playlists.json") }
    private func appleCacheURL(_ s: Server) -> URL { Storage.serverFolder(s).appendingPathComponent("apple.json") }
    private func settingsCacheURL(_ s: Server) -> URL { Storage.serverFolder(s).appendingPathComponent("settings.json") }

    private func apply(_ answer: Answer) {
        songs = Self.byTitle(answer.items)
        let own = Set(songs.map(\.id))
        // what the screens in view were given stays known
        here = here.filter { !own.contains($0.key) }
        for s in answer.here ?? [] where !own.contains(s.id) { here[s.id] = s }
        trackLists = [:]
        index()
    }

    private static func byTitle(_ list: [Song]) -> [Song] {
        list.sorted { $0.title.localizedStandardCompare($1.title) == .orderedAscending }
    }

    /// Songs an answer named that are on the server and not the user's: known from now on, in no list.
    func adopt(_ list: [Song]) {
        let new = list.filter { $0.mine == false && (byId[$0.id] == nil || here[$0.id] != nil) && here[$0.id] != $0 }
        guard !new.isEmpty else { return }
        for s in new {
            here[s.id] = s
            byId[s.id] = s
            byPath[s.path.lowercased()] = s
            if let vw = s.vwId, byVw[vw]?.mine != true { byVw[vw] = s }
        }
        indexAlbums(Set(new.map(\.albumKey)))
    }

    /// Kept, favourited or put in a playlist: the user's own from now on.
    private func becomeMine(_ ids: [String]) {
        let moved = ids.compactMap { here[$0] }
        guard !moved.isEmpty else { return }
        for var s in moved {
            here[s.id] = nil
            s.mine = true
            songs.append(s)
        }
        songs = Self.byTitle(songs)
        index()
    }

    /// The albums that hold songs which are only on the server, whole (`keys` nil: all of them).
    private func indexAlbums(_ keys: Set<String>? = nil) {
        let others = Dictionary(grouping: here.values, by: \.albumKey)
        let own = Dictionary(albums.map { ($0.id, $0.songs) }, uniquingKeysWith: { a, _ in a })
        for (key, list) in others where keys?.contains(key) ?? true {
            let album = Self.album(key, (own[key] ?? []) + list)
            albumById[key] = album
            let name = Self.albumName(album.artist, album.title)
            if albumByName[name] == nil { albumByName[name] = key }
        }
    }

    private static func album(_ key: String, _ items: [Song]) -> Album {
        let sorted = items.sorted {
            ($0.disc ?? 1, $0.track ?? 999, $0.title) < ($1.disc ?? 1, $1.track ?? 999, $1.title)
        }
        let first = sorted[0]
        // the most common album artist (a compilation's songs each name their own artist)
        let artist = mostCommon(sorted.map(\.displayAlbumArtist)) ?? first.displayAlbumArtist
        return Album(id: key, title: first.album, artist: artist,
                     year: sorted.compactMap(\.year).max(), genre: mostCommon(sorted.compactMap(\.genre)),
                     songs: sorted, addedAt: sorted.compactMap(\.mtime).max() ?? 0)
    }

    private func index() {
        searchKeys = nil
        let known = songs + Array(here.values)              // the user's first: they win a shared key
        byId = Dictionary(known.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        byVw = Dictionary(known.compactMap { s in s.vwId.map { ($0, s) } }, uniquingKeysWith: { a, _ in a })
        byPath = Dictionary(known.map { ($0.path.lowercased(), $0) }, uniquingKeysWith: { a, _ in a })

        albums = Dictionary(grouping: songs, by: \.albumKey).map { Self.album($0.key, $0.value) }
            .sorted { $0.title.localizedStandardCompare($1.title) == .orderedAscending }
        albumById = Dictionary(albums.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        albumByName = Dictionary(albums.map { (Self.albumName($0.artist, $0.title), $0.id) }, uniquingKeysWith: { a, _ in a })
        indexAlbums()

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
        if !was { becomeMine([song.id]) }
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
            becomeMine(songs.map(\.id))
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
        var held: [String] = []
        var failure: Error?
        for s in todo {
            do {
                _ = try await API.shared.data("/api/v1/profiles/playlists/\(playlist.id)/tracks", method: "POST", body: ["trackId": s.id])
                HistoryQueue.shared.log("playlist_add", song: s, context: .playlist)
                added += 1
                held.append(s.id)
            } catch {
                failure = error
                break
            }
        }
        becomeMine(held)
        await reloadPlaylists()
        if let failure {
            let done = added == 0 ? "" : added == 1 ? String(localized: " (1 song was added first)") : String(localized: " (\(added) songs were added first)")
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
    /// yours at once, with no download (`inLibrary`, request-service `promoteInLibrary`). `whole`: an album some of
    /// whose songs are here, for the missing ones.
    @discardableResult
    func request(kind: String, artist: String, title: String? = nil, album: String? = nil, mbid: String? = nil,
                 whole: Bool = false, quiet: Bool = false) async -> Bool {
        var body: [String: Any] = ["kind": kind, "artist": artist, "source": "vault-music-ios"]
        if let title, !title.isEmpty { body["title"] = title }
        if let album, !album.isEmpty { body["album"] = album }
        if let mbid, !mbid.isEmpty { body["mbid"] = mbid }
        if whole { body["whole"] = true }
        let name = title ?? album ?? artist
        do {
            let r = try await API.shared.json("/api/v1/requests", method: "POST", body: body)
            requested.insert(Self.requestKey(artist, title ?? album ?? ""))
            if r["inLibrary"] as? Bool == true {
                let ids = (r["promoted"] as? [[String: Any]] ?? []).compactMap { $0["id"] as? String }
                if ids.allSatisfy({ here[$0] != nil }) { becomeMine(ids) } else { await reload() }
            }
            if quiet { return true }
            Haptics.success()
            if r["inLibrary"] as? Bool == true {
                Toasts.shared.show("“\(name)” was already here: it is yours now", style: .success)
            } else if r["duplicate"] as? Bool == true {
                Toasts.shared.show("“\(name)” is already requested")
            } else {
                Toasts.shared.show("Requested “\(name)”", style: .success)
            }
            return true
        } catch {
            Toasts.shared.show("Not requested: \(error.localizedDescription)", style: .error)
            return false
        }
    }

    private static func requestKey(_ artist: String, _ name: String) -> String { "\(NameKey.of(artist))|\(NameKey.of(name))" }

    func isRequested(_ song: Song) -> Bool { requested.contains(Self.requestKey(song.artist, song.title)) }

    /// Songs that are not on the server, one request each (a playlist's). It stops at the first that fails.
    func request(_ songs: [Song]) async {
        var n = 0
        for s in songs where s.missing && !isRequested(s) {
            guard await request(kind: "track", artist: s.artist, title: s.title, album: s.album, quiet: true) else { return }
            n += 1
        }
        guard n > 0 else { return }
        Haptics.success()
        Toasts.shared.show(n == 1 ? "Requested 1 song" : "Requested \(n) songs", style: .success)
    }

    /// An album's songs that are not on the server: one request for the album.
    func requestRest(of album: Album, missing: [Song]) async {
        let list = trackLists[album.id]
        guard await request(kind: "album", artist: list?.artist ?? album.artist, album: list?.title ?? album.title,
                            mbid: list?.releaseGroup, whole: true) else { return }
        for s in missing { requested.insert(Self.requestKey(s.artist, s.title)) }
    }

    /// Add to Library: songs that are on the server become the user's own, in one request; nothing is downloaded.
    func keep(_ list: [Song]) async {
        let ids = list.filter { $0.notMine != nil }.map(\.id)
        guard !ids.isEmpty else { return }
        do {
            let r = try await API.shared.json("/api/v1/requests/keep", method: "POST", body: ["ids": ids])
            let kept = r["kept"] as? [String] ?? []
            if kept.allSatisfy({ here[$0] != nil }) { becomeMine(kept) } else { await reload() }
            Haptics.success()
            Toasts.shared.show(kept.count == 1 ? "Added to your library" : "\(kept.count) songs added to your library", style: .success)
        } catch {
            Toasts.shared.show("Not added: \(error.localizedDescription)", style: .error)
        }
    }

    // MARK: - An album, whole

    /// Asks for the album's whole song list, once. Without an answer the album shows its songs that are here.
    func loadTracks(of album: Album) async {
        guard trackLists[album.id] == nil, let server, !album.artist.isEmpty, NameKey.of(album.title) != "unknown album" else { return }
        let body: [String: Any] = ["title": album.title, "artist": album.artist, "ids": album.songs.map(\.id)]
        guard let d = try? await API.shared.data("/api/v1/album-tracks", method: "POST", body: body, timeout: 60, server: server),
              let list = try? JSONDecoder().decode(AlbumTrackList.self, from: d), server.id == self.server?.id else { return }
        adopt(list.here)
        trackLists[album.id] = list
    }

    func hasTracks(of album: Album) -> Bool { trackLists[album.id] != nil }

    /// The album's songs in its own order, the ones that are not on the server in their places (desktop albums.js
    /// `complete`): another version goes under the song it is a version of, songs the list does not know go last.
    func rows(of album: Album) -> [Song] {
        guard let list = trackLists[album.id] else { return album.songs }
        var rows: [Song] = []
        var have = Set<String>()
        for t in list.tracks {
            if let id = t.id, var s = byId[id], have.insert(id).inserted {
                s.disc = s.disc ?? t.disc           // a file without these goes under its own disc all the same
                s.track = s.track ?? t.number
                rows.append(s)
                continue
            }
            var s = Song(id: "missing:\(t.recordingMbid ?? NameKey.of(t.title)):\(t.disc ?? 1).\(t.number ?? 0)", title: t.title,
                         artist: t.artist ?? list.artist ?? album.artist, album: album.title)
            s.albumArtist = album.artist
            s.track = t.number
            s.disc = t.disc
            s.duration = t.length
            s.recordingMbid = t.recordingMbid
            s.missing = true
            rows.append(s)
        }
        for s in album.songs where have.insert(s.id).inserted {
            let key = NameKey.of(s.title)
            if let at = rows.firstIndex(where: { $0.missing && NameKey.of($0.title) == key }) { rows.insert(s, at: at + 1) } else { rows.append(s) }
        }
        return rows
    }

    /// Not for me: a history event with a target; vault-raggae keeps the mark and leaves the item out of the
    /// generated pages (a later play lifts it).
    func notForMe(_ song: Song, target: String) {
        HistoryQueue.shared.log("not_for_me", song: song, target: target)
        Haptics.soft()
        let what = target == "song" ? String(localized: "“\(song.title)”")
            : target == "album" ? String(localized: "the album “\(song.album.shownName)”") : song.artist.shownName
        Toasts.shared.show("Less of \(what) in For You and Discover")
    }
}
