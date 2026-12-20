import SwiftUI

/// Search, with the field at the bottom (iOS 26, the tab bar's search role): the library as you type (artists,
/// albums, songs), and on Return the songs whose lyrics hold the words and the songs whose sound is nearest them
/// (vault-raggae's CLaMP 3, `/api/v1/search/songs`). The Catalog scope searches every release MusicBrainz knows
/// (`/api/v1/search/catalog`), with Request. Empty, it browses the library's genres.
struct SearchView: View {
    enum Scope: String, CaseIterable, Identifiable {
        case library = "Your Library", catalog = "Catalog"
        var id: String { rawValue }
    }

    @Environment(LibraryStore.self) private var library
    @Environment(Player.self) private var player
    @Environment(Router.self) private var router
    @Environment(\.horizontalSizeClass) private var sizeClass
    @State private var query = ""
    @State private var scope: Scope = .library
    @State private var catalog: [CatalogRelease] = []
    @State private var catalogError: String?
    @State private var searchingCatalog = false
    @State private var lyricHits: [Song] = []
    @State private var soundHits: [Song] = []
    @State private var deepFor = ""
    @State private var searchingDeep = false

    var body: some View {
        Group {
            if query.trimmingCharacters(in: .whitespaces).isEmpty {
                browse
            } else if scope == .catalog {
                catalogResults
            } else {
                libraryResults
            }
        }
        .background(AppBackground())
        .navigationTitle("Search")
        .searchable(text: $query, prompt: scope == .library ? "Artists, Songs, Lyrics and More" : "Albums in the whole catalog")
        .searchScopes($scope, activation: .onSearchPresentation) {
            ForEach(Scope.allCases) { Text($0.rawValue).tag($0) }
        }
        .onSubmit(of: .search) {
            if scope == .library { Task { await deepSearch() } } else { Task { await searchCatalog() } }
        }
        .task(id: "\(scope.rawValue)|\(query)") {
            guard scope == .catalog, !query.trimmingCharacters(in: .whitespaces).isEmpty else { return }
            try? await Task.sleep(for: .milliseconds(450))
            guard !Task.isCancelled else { return }
            await searchCatalog()
        }
        .onChange(of: query) { _, q in
            if q != deepFor { lyricHits = []; soundHits = [] }
        }
    }

    // MARK: - Browse

    private var browse: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                Text("Browse Categories").font(.title2.bold()).padding(.horizontal, 20)
                LazyVGrid(columns: [GridItem(.adaptive(minimum: sizeClass == .regular ? 220 : 160), spacing: 14)], spacing: 14) {
                    tile("Recently Added", hue: "recent", icon: "clock.fill") { router.go(.recentlyAdded) }
                    tile("Favorite Songs", hue: "favorites", icon: "star.fill") { router.go(.favorites) }
                    tile("Downloaded", hue: "downloads", icon: "arrow.down.circle.fill") { router.go(.downloaded) }
                    ForEach(library.genres, id: \.self) { g in
                        tile(g, hue: g, icon: nil) { router.go(.genre(g)) }
                    }
                }
                .padding(.horizontal, 20)
            }
            .padding(.vertical, 12)
        }
    }

    private func tile(_ title: String, hue: String, icon: String?, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            ZStack(alignment: .bottomLeading) {
                LinearGradient(colors: [Color.hue(of: hue, saturation: 0.6, brightness: 0.62), Color.hue(of: hue + "·", saturation: 0.7, brightness: 0.32)],
                               startPoint: .topLeading, endPoint: .bottomTrailing)
                if let icon {
                    Image(systemName: icon)
                        .font(.system(size: 44, weight: .bold))
                        .foregroundStyle(.white.opacity(0.25))
                        .rotationEffect(.degrees(18))
                        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topTrailing)
                        .padding(12)
                }
                Text(title)
                    .font(.headline)
                    .foregroundStyle(.white)
                    .lineLimit(2)
                    .padding(12)
            }
            .frame(height: 104)
            .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
        }
        .buttonStyle(.plain)
    }

    // MARK: - The library

    private var matches: (artists: [Artist], albums: [Album], songs: [Song]) {
        let key = NameKey.of(query)
        guard !key.isEmpty else { return ([], [], []) }
        let words = key.split(separator: " ").map(String.init)
        func hit(_ text: String) -> Bool {
            let t = NameKey.of(text)
            return words.allSatisfy { t.contains($0) }
        }
        let artists = library.artists.filter { hit($0.name) }
            .sorted { NameKey.of($0.name).hasPrefix(key) && !NameKey.of($1.name).hasPrefix(key) }
        let albums = library.albums.filter { hit("\($0.title) \($0.artist)") }
        let songs = library.songs.filter { hit("\($0.title) \($0.artist) \($0.album)") }
            .sorted { NameKey.of($0.title).hasPrefix(key) && !NameKey.of($1.title).hasPrefix(key) }
        return (Array(artists.prefix(8)), Array(albums.prefix(20)), Array(songs.prefix(60)))
    }

    private var libraryResults: some View {
        let m = matches
        let width = CardMetrics(sizeClass: sizeClass).shelf
        return List {
            if !m.artists.isEmpty {
                Section("Artists") {
                    ForEach(m.artists) { a in
                        NavigationLink(value: Route.artist(a.id)) {
                            HStack(spacing: 12) {
                                ArtworkView(path: a.artworkPath, name: a.name).frame(width: 44, height: 44).clipShape(Circle())
                                Text(a.name)
                            }
                        }
                    }
                }
                .listRowBackground(Color.clear)
            }
            if !m.albums.isEmpty {
                Section("Albums") {
                    ScrollView(.horizontal, showsIndicators: false) {
                        LazyHStack(alignment: .top, spacing: 14) {
                            ForEach(m.albums) { AlbumCard(album: $0, width: width) }
                        }
                        .padding(.vertical, 4)
                    }
                    .listRowInsets(EdgeInsets(top: 0, leading: 20, bottom: 0, trailing: 0))
                }
                .listRowBackground(Color.clear)
                .listRowSeparator(.hidden)
            }
            if !m.songs.isEmpty {
                Section("Songs") {
                    SongList(songs: m.songs, context: .search, name: "“\(query)”")
                }
            }
            if !lyricHits.isEmpty {
                Section("In the Lyrics") {
                    SongList(songs: lyricHits, context: .search, name: "Lyrics: “\(query)”")
                }
            }
            if !soundHits.isEmpty {
                Section("Sounds Like “\(deepFor)”") {
                    SongList(songs: soundHits, context: .search, name: "Sounds like “\(deepFor)”")
                }
            }
            if deepFor != query && !searchingDeep {
                Button {
                    Task { await deepSearch() }
                } label: {
                    Label("Search lyrics and sound for “\(query)”", systemImage: "waveform.and.magnifyingglass")
                        .foregroundStyle(Theme.accent)
                }
                .listRowBackground(Color.clear)
            }
            if searchingDeep {
                HStack(spacing: 10) { ProgressView(); Text("Listening for “\(query)”…").foregroundStyle(.secondary) }
                    .listRowBackground(Color.clear)
            }
            if m.artists.isEmpty && m.albums.isEmpty && m.songs.isEmpty && lyricHits.isEmpty && soundHits.isEmpty && !searchingDeep {
                Button {
                    scope = .catalog
                } label: {
                    Label("Nothing here: search the catalog for “\(query)”", systemImage: "globe")
                        .foregroundStyle(Theme.accent)
                }
                .listRowBackground(Color.clear)
            }
        }
        .listStyle(.plain)
        .scrollContentBackground(.hidden)
        .scrollDismissesKeyboard(.immediately)
    }

    /// Lyrics (vault-raggae's stored lyrics) and sound (CLaMP 3) for the words: the server's own searches.
    private func deepSearch() async {
        let q = query.trimmingCharacters(in: .whitespaces)
        guard !q.isEmpty else { return }
        searchingDeep = true
        deepFor = q
        defer { searchingDeep = false }
        var lyrics: [Song] = []
        var sound: [Song] = []
        let enc = q.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? q
        if let obj = try? await API.shared.json("/api/v1/search/lyrics?q=\(enc)&exact=0", timeout: 30),
           let hits = obj["hits"] as? [[String: Any]] {
            lyrics = hits.compactMap { library.song(vwId: $0["vw_id"] as? String) }
        }
        if let obj = try? await API.shared.json("/api/v1/search/songs?q=\(enc)&k=60", timeout: 130),
           let hits = obj["hits"] as? [[String: Any]] {
            sound = hits.compactMap { library.song(vwId: $0["vw_id"] as? String) }
        }
        guard deepFor == q else { return }
        lyricHits = Array(lyrics.prefix(40))
        soundHits = Array(sound.prefix(40))
        if lyrics.isEmpty && sound.isEmpty { Toasts.shared.show("No lyrics or sound match “\(q)”") }
    }

    // MARK: - The catalog

    private var catalogResults: some View {
        ScrollView {
            if searchingCatalog && catalog.isEmpty {
                ProgressView("Searching the catalog…").padding(60)
            } else if let catalogError, catalog.isEmpty {
                EmptyState(title: "The catalog did not answer", systemImage: "wifi.slash", message: catalogError)
            } else if catalog.isEmpty {
                EmptyState(title: "No Results", systemImage: "magnifyingglass", message: "Nothing in the catalog matches “\(query)”.")
            } else {
                LazyVGrid(columns: CardMetrics(sizeClass: sizeClass).columns, spacing: 22) {
                    ForEach(catalog) { r in
                        Button { router.catalogRelease = r } label: {
                            VStack(alignment: .leading, spacing: 6) {
                                ArtworkView(path: r.coverURL?.absoluteString, name: r.title, cornerRadius: 10)
                                    .overlay(alignment: .topTrailing) {
                                        if inLibrary(r) {
                                            Image(systemName: "checkmark.circle.fill").foregroundStyle(.white, Theme.accent).padding(6)
                                        }
                                    }
                                Text(r.title).font(.subheadline.weight(.medium)).lineLimit(1)
                                Text([r.artist, r.year.map(String.init)].compactMap { $0 }.joined(separator: " · "))
                                    .font(.subheadline).foregroundStyle(.secondary).lineLimit(1)
                            }
                        }
                        .buttonStyle(.plain)
                        .contextMenu {
                            Button { Task { await library.request(kind: "album", artist: r.artist, album: r.title) } } label: {
                                Label("Request Album", systemImage: "icloud.and.arrow.down")
                            }
                        }
                    }
                }
                .padding(20)
            }
        }
        .scrollDismissesKeyboard(.immediately)
    }

    private func inLibrary(_ r: CatalogRelease) -> Bool {
        let t = NameKey.of(r.title), a = NameKey.of(r.artist)
        return library.albums.contains { NameKey.of($0.title) == t && NameKey.of($0.artist) == a }
    }

    private func searchCatalog() async {
        let q = query.trimmingCharacters(in: .whitespaces)
        guard !q.isEmpty else { return }
        searchingCatalog = true
        defer { searchingCatalog = false }
        struct Answer: Decodable {
            var results: [CatalogRelease]
            init(from decoder: Decoder) throws {
                let c = try decoder.container(keyedBy: AnyKey.self)
                results = (try? c.decodeIfPresent([CatalogRelease].self, forKey: AnyKey("results")))
                    ?? (try? c.decodeIfPresent([CatalogRelease].self, forKey: AnyKey("items"))) ?? []
            }
        }
        let enc = q.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? q
        do {
            let a = try await API.shared.get(Answer.self, "/api/v1/search/catalog?q=\(enc)&mode=hybrid&limit=60", timeout: 70)
            guard q == query.trimmingCharacters(in: .whitespaces) else { return }
            catalog = a.results
            catalogError = nil
        } catch {
            catalog = []
            catalogError = error.localizedDescription
        }
    }
}
