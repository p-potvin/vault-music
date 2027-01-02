import MediaPlayer
import Observation
import SwiftUI
import UIKit

/// Import my Apple Music (server: src/services/people.js). iOS asks for access to the library already on the phone, the app
/// reads it with the MediaPlayer framework and sends titles, artists, albums, lengths, counts and playlists to the
/// server in parts. No Apple account, password, key or sign-in; nothing is downloaded and nothing in Apple Music changes.
///
/// What the system gives: play count, skip count, last play and the 0 to 5 star rating. MPMediaItem has no "favorite":
/// the heart / star of Apple Music only shows as the system's own Favorite Songs playlist, when the phone lists it.
struct AppleLibrary {
    var songs: [[String: Any]] = []
    var playlists: [[String: Any]] = []
    var plays = 0
    var favorites = 0
}

enum AppleLibraryReader {
    /// The system's favorites playlist by name, in the phone's language; its songs count as favorites (people.js has the same).
    private static let favoriteNames: Set<String> = ["favorite songs", "favourite songs", "chansons favorites", "morceaux favoris",
                                                      "chansons préférées", "morceaux préférés"]

    static func authorize() async -> MPMediaLibraryAuthorizationStatus {
        let status = MPMediaLibrary.authorizationStatus()
        guard status == .notDetermined else { return status }
        return await withCheckedContinuation { continuation in
            MPMediaLibrary.requestAuthorization { continuation.resume(returning: $0) }
        }
    }

    /// The whole library. Slow with thousands of songs: called off the main thread.
    static func read() -> AppleLibrary {
        var out = AppleLibrary()
        var index: [MPMediaEntityPersistentID: Int] = [:]
        let iso = ISO8601DateFormatter()

        func add(_ item: MPMediaItem) -> Int? {
            if let i = index[item.persistentID] { return i }
            guard item.mediaType.contains(.music), let title = item.title, !title.isEmpty else { return nil }
            var song: [String: Any] = [
                "id": String(item.persistentID),
                "title": title,
                "artist": item.artist ?? item.albumArtist ?? "",
                "album": item.albumTitle ?? "",
                "length": item.playbackDuration,
                "plays": item.playCount,
                "skips": item.skipCount,
                "rating": item.rating,
            ]
            if let last = item.lastPlayedDate { song["lastPlayed"] = iso.string(from: last) }
            out.songs.append(song)
            out.plays += item.playCount
            index[item.persistentID] = out.songs.count - 1
            return out.songs.count - 1
        }

        for item in MPMediaQuery.songs().items ?? [] { _ = add(item) }
        var favorites = Set<Int>()
        for collection in MPMediaQuery.playlists().collections ?? [] {
            guard let playlist = collection as? MPMediaPlaylist, let name = playlist.name, !name.isEmpty else { continue }
            let songs = playlist.items.compactMap(add)
            guard !songs.isEmpty else { continue }
            if favoriteNames.contains(name.lowercased()) { favorites.formUnion(songs) }
            out.playlists.append(["id": String(playlist.persistentID), "name": name, "songs": songs])
        }
        for i in favorites { out.songs[i]["favorite"] = true }
        out.favorites = out.songs.filter { ($0["favorite"] as? Bool) == true || (($0["rating"] as? Int) ?? 0) >= 4 }.count
        return out
    }
}

@MainActor
@Observable
final class AppleImporter {
    enum Phase {
        case start, asking, reading, ready, sending(Double), done(String)
        case refused, restricted, empty
        case failed(String)
    }

    private(set) var phase: Phase = .start
    private(set) var library = AppleLibrary()
    /// "owner", "person" or "unknown" (the server has no list of its owner's devices), and the last import's date.
    private(set) var role = "person"
    private(set) var lastImport: String?
    private(set) var hasImport = false

    func check() async {
        guard let state = try? await API.shared.json("/api/v1/apple-import", timeout: 60) else { return }
        role = state["role"] as? String ?? "person"
        let summary = state["import"] as? [String: Any]
        hasImport = summary != nil
        lastImport = summary?["at"] as? String
    }

    func read() async {
        phase = .asking
        switch await AppleLibraryReader.authorize() {
        case .authorized: break
        case .restricted: phase = .restricted; return
        default: phase = .refused; return
        }
        phase = .reading
        library = await Task.detached(priority: .userInitiated) { AppleLibraryReader.read() }.value
        phase = library.songs.isEmpty ? .empty : .ready
    }

    /// Sends the library in parts. The server says which part comes next, so an interrupted import goes on where it
    /// stopped, and the earlier import stays in place until the last part has arrived.
    func send(mine: Bool) async {
        phase = .sending(0)
        UIApplication.shared.isIdleTimerDisabled = true
        defer { UIApplication.shared.isIdleTimerDisabled = false }
        do {
            var state = try await call("/api/v1/apple-import", "POST", [
                "source": "apple-ios", "songs": library.songs.count, "playlists": library.playlists.count, "separate": !mine,
            ])
            guard let id = state["id"] as? String else { throw APIError(message: String(localized: "The server did not start the import"), status: nil) }
            let size = max(1, state["chunk"] as? Int ?? 500)
            let total = Double(library.songs.count + library.playlists.count)
            for (kind, items) in [("songs", library.songs), ("playlists", library.playlists)] {
                while let from = (state["next"] as? [String: Any])?[kind] as? Int, from < items.count {
                    let part = Array(items[from..<min(items.count, from + size)])
                    state = try await call("/api/v1/apple-import/\(id)/\(kind)/\(from)", "PUT", ["items": part])
                    let done = from + part.count + (kind == "playlists" ? library.songs.count : 0)
                    phase = .sending(Double(done) / total)
                }
            }
            let sum = try await call("/api/v1/apple-import/\(id)/finish", "POST", [:])
            let lists = sum["playlists"] as? Int ?? 0, here = sum["inLibrary"] as? Int ?? 0, songs = sum["songs"] as? Int ?? 0
            phase = .done(String(localized: "\(lists) playlists imported.") + " "
                + String(localized: "\(here) of \(songs) songs are in the library; the others can be requested from each playlist."))
            Haptics.success()
            await check()
        } catch {
            phase = .failed(error.localizedDescription)
        }
    }

    func remove() async {
        do {
            _ = try await API.shared.data("/api/v1/apple-import", method: "DELETE")
            await check()
            Toasts.shared.show("Import removed")
        } catch {
            Toasts.shared.show("Not removed: \(error.localizedDescription)", style: .error)
        }
    }

    /// One request, tried again after 1, 3 and 8 s when the server does not answer.
    private func call(_ path: String, _ method: String, _ body: [String: Any]) async throws -> [String: Any] {
        let waits: [Double] = [1, 3, 8]
        var tries = 0
        while true {
            do {
                return try await API.shared.json(path, method: method, body: body, timeout: 60)
            } catch {
                let status = (error as? APIError)?.status ?? 0
                if (400..<500).contains(status) || tries >= waits.count { throw error }
                try await Task.sleep(for: .seconds(waits[tries]))
                tries += 1
            }
        }
    }
}

struct AppleImportView: View {
    @Environment(LibraryStore.self) private var library
    @State private var importer = AppleImporter()
    @State private var mine = false
    @State private var confirmRemove = false

    var body: some View {
        Form {
            Section {
                content
            } footer: {
                Text("Reads the Apple Music library on this \(DeviceKind.name). No sign-in, and nothing is downloaded or changed in Apple Music. Playlists you made in Vault Music stay as they are.")
            }
            if importer.hasImport {
                Section {
                    Button("Remove the Import", role: .destructive) { confirmRemove = true }
                } footer: {
                    if let at = importer.lastImport { Text("Last import: \(String(at.prefix(10))).") }
                }
            }
        }
        .scrollContentBackground(.hidden)
        .background(Theme.surface)
        .navigationTitle("Apple Music")
        .navigationBarTitleDisplayMode(.inline)
        .task { await importer.check() }
        .confirmationDialog("Remove the imported playlists?", isPresented: $confirmRemove, titleVisibility: .visible) {
            Button("Remove", role: .destructive) {
                Task {
                    await importer.remove()
                    await library.reloadApplePlaylists()
                }
            }
        }
    }

    @ViewBuilder
    private var content: some View {
        switch importer.phase {
        case .start:
            Button(importer.hasImport ? "Import Again" : "Import My Apple Music") { Task { await importer.read() } }
        case .asking:
            LabeledContent("Waiting for your answer") { ProgressView() }
        case .reading:
            LabeledContent("Reading your library") { ProgressView() }
        case .ready:
            LabeledContent("Playlists", value: "\(importer.library.playlists.count)")
            LabeledContent("Songs", value: "\(importer.library.songs.count)")
            LabeledContent("Plays", value: "\(importer.library.plays)")
            LabeledContent("Favorites", value: "\(importer.library.favorites)")
            if importer.role == "unknown" {
                Toggle("This is my own server", isOn: $mine)
            } else if importer.role == "person" {
                Text("Your favorites, plays and taste stay yours, apart from the owner's.").font(.footnote).foregroundStyle(.secondary)
            }
            Button(importer.hasImport ? "Update" : "Import") { send() }.fontWeight(.semibold)
        case .sending(let part):
            ProgressView(value: part) { Text("Sending… keep the app open") }
        case .done(let text):
            Label(text, systemImage: "checkmark.circle.fill").foregroundStyle(Theme.ok)
        case .refused:
            Text("Vault Music may not read your music library. You can allow it in Settings, under Privacy & Security, Media & Apple Music.")
            Button("Open Settings") {
                if let url = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(url) }
            }
        case .restricted:
            Text("This \(DeviceKind.name) does not allow apps to read the music library (Screen Time or a management profile).")
        case .empty:
            Text("There is no music in this \(DeviceKind.name)'s library. Turn on Sync Library in Settings, Apps, Music, let it finish, then try again.")
            Button("Try Again") { Task { await importer.read() } }
        case .failed(let message):
            Label("The import stopped: \(message)", systemImage: "exclamationmark.triangle.fill").foregroundStyle(Theme.danger)
            Button("Go On") { send() }
        }
    }

    private func send() {
        Task {
            await importer.send(mine: mine)
            if case .done = importer.phase {
                await library.reloadApplePlaylists()
                await library.reload()
            }
        }
    }
}

// MARK: - The imported playlists

/// A playlist of the Apple Music import: not the user's own, read only. A song that is not in the library is kept, greyed
/// out, and a tap requests it.
struct ApplePlaylist: Identifiable, Hashable, Decodable {
    struct Track: Hashable, Decodable {
        var id: String?
        var title: String
        var artist: String
        var album: String

        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: AnyKey.self)
            id = c.str("id")
            title = c.str("title") ?? ""
            artist = c.str("artist") ?? ""
            album = c.str("album") ?? ""
        }
    }

    var id: String
    var name: String
    var tracks: [Track]

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: AnyKey.self)
        id = c.str("id") ?? UUID().uuidString
        name = c.str("name") ?? String(localized: "Playlist")
        tracks = (try? c.decodeIfPresent([Track].self, forKey: AnyKey("tracks"))) ?? []
    }
}

struct ApplePlaylistView: View {
    let playlistID: String
    @Environment(LibraryStore.self) private var library

    var body: some View {
        if let pl = library.applePlaylists.first(where: { $0.id == playlistID }) {
            let songs = library.songs(of: pl)
            let here = songs.filter { !$0.missing }
            List {
                VStack(spacing: 14) {
                    Text(pl.name).font(.title2.bold()).multilineTextAlignment(.center)
                    Text("Apple Music · \(here.count) of \(songs.count) songs in the library").font(.subheadline).foregroundStyle(.secondary)
                    ShuffleAddButtons(songs: songs, context: .playlist, name: pl.name).frame(maxWidth: 420)
                }
                .frame(maxWidth: .infinity)
                .listRowBackground(Color.clear)
                .listRowSeparator(.hidden)
                SongList(songs: songs, context: .playlist, name: pl.name)
            }
            .listStyle(.plain)
            .scrollContentBackground(.hidden)
            .background(AppBackground())
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) { DownloadButton(songs: here) }
            }
        } else {
            EmptyState(title: String(localized: "Playlist not found"), systemImage: "music.note.list")
        }
    }
}
