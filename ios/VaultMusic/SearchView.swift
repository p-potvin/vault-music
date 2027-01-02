import SwiftUI
import Observation

/// Search. The tab opens on this screen with the cursor in the field: the whole catalog (every release MusicBrainz
/// knows, `/api/v1/search/catalog`), or the user's library. Both answer as you type; Return looks further: the catalog
/// by meaning too, the library in the lyrics (`/api/v1/search/lyrics`) and by sound (`/api/v1/search/songs`). With
/// nothing typed it lists what was opened or searched for last. Artists are round, everything else is a rounded square.
struct SearchView: View {
    enum Scope: String, CaseIterable, Identifiable {
        case catalog = "Catalog", library = "Library"
        var id: String { rawValue }
    }

    @Environment(LibraryStore.self) private var library
    @Environment(Player.self) private var player
    @Environment(Router.self) private var router
    @FocusState private var focused: Bool
    @State private var focusedFor = 0          // the opening of Search the cursor was last put in the field for
    @State private var query = ""
    @State private var scope: Scope = .catalog
    @State private var recents = RecentSearches.shared
    @State private var catalog: [CatalogRelease] = []
    @State private var catalogFor = ""
    @State private var catalogError: String?
    @State private var lyricHits: [Song] = []
    @State private var soundHits: [Song] = []
    @State private var deepFor = ""
    @State private var searchingDeep = false

    private var words: String { query.trimmingCharacters(in: .whitespacesAndNewlines) }

    var body: some View {
        List {
            if words.isEmpty {
                recentRows
            } else if scope == .catalog {
                catalogRows
            } else {
                libraryRows
            }
        }
        .listStyle(.plain)
        .scrollContentBackground(.hidden)
        .scrollDismissesKeyboard(.immediately)
        .background(AppBackground())
        .safeAreaBar(edge: .top) { bar }
        .toolbarVisibility(.hidden, for: .navigationBar)
        .task(id: router.searchOpened) { await focusField() }
        .task(id: library.server?.id) { recents.load(library.server) }
        .task(id: "\(scope.rawValue)|\(words)") {
            guard scope == .catalog, !words.isEmpty, catalogFor != words else { return }
            try? await Task.sleep(for: .milliseconds(250))
            guard !Task.isCancelled else { return }
            await searchCatalog(words, mode: "words")
        }
        .onChange(of: words) { _, w in
            if w != deepFor { lyricHits = []; soundHits = [] }
            if w.isEmpty { catalog = []; catalogFor = "" }
        }
    }

    // MARK: - The field

    private var bar: some View {
        VStack(spacing: 12) {
            HStack(spacing: 10) {
                HStack(spacing: 8) {
                    Image(systemName: "magnifyingglass").foregroundStyle(.secondary)
                    TextField(scope == .catalog ? "Artists & Albums" : "Artists, Songs, Lyrics & More", text: $query)
                        .focused($focused)
                        .submitLabel(.search)
                        .autocorrectionDisabled()
                        .textInputAutocapitalization(.never)
                        .onSubmit(submit)
                    if !query.isEmpty {
                        Button {
                            query = ""
                            focused = true
                        } label: {
                            Image(systemName: "xmark.circle.fill").foregroundStyle(.secondary)
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("Clear")
                    }
                }
                .padding(.horizontal, 14)
                .frame(height: 46)
                .contentShape(Capsule())
                .onTapGesture { focused = true }
                .glassEffect(.regular.interactive(), in: .capsule)

                Button {
                    query = ""
                    focused = false
                    router.select(router.lastTab)
                } label: {
                    Image(systemName: "xmark").font(.body.weight(.semibold)).frame(width: 46, height: 46).contentShape(Circle())
                }
                .buttonStyle(.plain)
                .glassEffect(.regular.interactive(), in: .circle)
                .accessibilityLabel("Close Search")
            }
            Picker("Search in", selection: $scope) {
                ForEach(Scope.allCases) { Text(LocalizedStringKey($0.rawValue)).tag($0) }
            }
            .pickerStyle(.segmented)
            .labelsHidden()
        }
        .padding(.horizontal, 20)
        .padding(.top, 6)
        .padding(.bottom, 10)
    }

    /// The field takes the cursor only once the tab's change is over: asked again until it does. Once for each opening:
    /// coming back from an album leaves the keyboard down.
    private func focusField() async {
        let opening = router.searchOpened
        guard opening != focusedFor else { return }
        for wait in [50, 150, 350, 600] {
            try? await Task.sleep(for: .milliseconds(wait))
            if Task.isCancelled { return }
            if focused { break }
            focused = true
        }
        focusedFor = opening
    }

    private func submit() {
        guard !words.isEmpty else { return }
        recents.add(RecentSearch(kind: .words, key: NameKey.of(words), title: words))
        let q = words
        Task { if scope == .catalog { await searchCatalog(q, mode: "hybrid") } else { await deepSearch(q) } }
    }

    /// Opened from the results: kept in the list, in the place of the words typed to find it.
    private func remember(_ r: RecentSearch) {
        if !words.isEmpty { recents.remove(RecentSearch(kind: .words, key: NameKey.of(words), title: words)) }
        recents.add(r)
    }

    // MARK: - What was searched for last

    @ViewBuilder private var recentRows: some View {
        if recents.items.isEmpty {
            Text("What you search for shows here.")
                .foregroundStyle(.secondary)
                .frame(maxWidth: .infinity)
                .padding(.vertical, 40)
                .listRowBackground(Color.clear)
                .listRowSeparator(.hidden)
        } else {
            HStack {
                Text("Recently Searched").font(.title3.bold())
                Spacer()
                Button("Clear") { withAnimation { recents.clear() } }
                    .buttonStyle(.plain)
                    .foregroundStyle(Theme.accent)
            }
            .listRowBackground(Color.clear)
            .listRowInsets(EdgeInsets(top: 8, leading: 20, bottom: 8, trailing: 20))
            ForEach(recents.items) { r in
                ResultRow(title: r.title, lines: r.lines, art: r.kind == .words ? .words : r.kind.isArtist ? .artist(r.art) : cover(of: r)) { open(r) }
                    .swipeActions(edge: .trailing) {
                        Button(role: .destructive) { recents.remove(r) } label: { Label("Remove", systemImage: "trash") }
                    }
            }
        }
    }

    private func cover(of r: RecentSearch) -> ResultRow.Art {
        if r.kind == .playlist, let pl = library.playlist(id: r.key) { return .playlist(pl) }
        return .square(r.art)
    }

    private func open(_ r: RecentSearch) {
        focused = false
        recents.add(r)          // back to the top
        switch r.kind {
        case .words:
            query = r.title
            if scope == .catalog { catalogFor = "" }
        case .artist: router.go(library.artistRoute(r.title))
        case .catalogArtist: router.go(.catalogArtist(r.title))
        case .album:
            if library.album(id: r.key) != nil { router.go(.album(r.key)) } else { openRelease(r.release) }
        case .release: openRelease(r.release)
        case .playlist: router.go(.playlist(r.key))
        case .applePlaylist: router.go(.applePlaylist(r.key))
        case .song:
            if let s = library.song(id: r.key) { player.play([s], context: .search, name: s.title) }
            else { Toasts.shared.show("“\(r.title)” is not in the library any more") }
        }
    }

    // MARK: - The catalog

    /// The artists of the releases found, where the words are in the name.
    private struct FoundArtist: Identifiable {
        let name: String
        let cover: String?
        var id: String { name }
    }

    private var catalogArtists: [FoundArtist] {
        let parts = NameKey.of(words).split(separator: " ").map(String.init)
        guard !parts.isEmpty else { return [] }
        var seen = Set<String>()
        var out: [FoundArtist] = []
        for r in catalog {
            let key = NameKey.of(r.artist)
            guard parts.allSatisfy({ key.contains($0) }), seen.insert(key).inserted else { continue }
            out.append(FoundArtist(name: r.artist, cover: library.artist(named: r.artist)?.artworkPath ?? r.coverURL?.absoluteString))
        }
        let whole = NameKey.of(words)
        return Array((out.filter { NameKey.of($0.name) == whole } + out.filter { NameKey.of($0.name) != whole }).prefix(4))
    }

    @ViewBuilder private var catalogRows: some View {
        ForEach(catalogArtists) { a in
            ResultRow(title: a.name, lines: [String(localized: "Artist")], art: .artist(a.cover)) {
                remember(RecentSearch(kind: .catalogArtist, key: NameKey.of(a.name), title: a.name, art: a.cover))
                focused = false
                router.go(.catalogArtist(a.name))
            }
        }
        ForEach(catalog) { r in
            ReleaseRow(release: r) {
                remember(RecentSearch(r))
                openRelease(r)
            }
        }
        if catalog.isEmpty {
            Group {
                if catalogFor != words { ProgressView() }
                else if let catalogError { EmptyState(title: String(localized: "The catalog did not answer"), systemImage: "wifi.slash", message: catalogError) }
                else { EmptyState(title: String(localized: "No Results"), systemImage: "magnifyingglass", message: String(localized: "Nothing in the catalog matches “\(words)”.")) }
            }
            .frame(maxWidth: .infinity)
            .padding(.vertical, 40)
            .listRowBackground(Color.clear)
            .listRowSeparator(.hidden)
        }
    }

    private func openRelease(_ r: CatalogRelease) {
        focused = false
        if let album = library.album(titled: r.title, by: r.artist) { router.go(.album(album.id)) } else { router.catalogRelease = r }
    }

    private func searchCatalog(_ q: String, mode: String) async {
        do {
            let a = try await CatalogRelease.search(q, mode: mode, limit: 60)
            guard q == words else { return }
            library.adopt(a.here)
            catalog = a.results
            catalogError = nil
        } catch {
            guard q == words, !Task.isCancelled else { return }
            catalog = []
            catalogError = error.localizedDescription
        }
        catalogFor = q
    }

    // MARK: - The library

    private struct Matches {
        var artists: [Artist] = []
        var albums: [Album] = []
        var playlists: [Playlist] = []
        var apple: [ApplePlaylist] = []
        var songs: [Song] = []
        var isEmpty: Bool { artists.isEmpty && albums.isEmpty && playlists.isEmpty && apple.isEmpty && songs.isEmpty }
    }

    private var matches: Matches {
        let key = NameKey.of(words)
        let parts = key.split(separator: " ").map(String.init)
        guard !parts.isEmpty else { return Matches() }
        func hit(_ text: String) -> Bool { parts.allSatisfy { text.contains($0) } }
        let all = library.searchable()
        var m = Matches()
        let artists = all.artists.filter { hit($0.key) }
        m.artists = (artists.filter { $0.key.hasPrefix(key) } + artists.filter { !$0.key.hasPrefix(key) }).prefix(6).map { $0.value }
        m.albums = all.albums.filter { hit($0.key) }.prefix(12).map { $0.value }
        m.playlists = Array(library.playlists.filter { hit(NameKey.of($0.name)) }.prefix(6))
        m.apple = Array(library.applePlaylists.filter { hit(NameKey.of($0.name)) }.prefix(6))
        let songs = all.songs.filter { hit($0.key) }
        m.songs = (songs.filter { $0.title.hasPrefix(key) } + songs.filter { !$0.title.hasPrefix(key) }).prefix(60).map { $0.value }
        return m
    }

    @ViewBuilder private var libraryRows: some View {
        let m = matches
        ForEach(m.artists) { a in
            ResultRow(title: a.name, lines: [String(localized: "Artist")], art: .artist(a.artworkPath)) {
                remember(RecentSearch(kind: .artist, key: a.id, title: a.name, art: a.artworkPath, mine: true))
                focused = false
                router.go(.artist(a.id))
            }
        }
        ForEach(m.albums) { a in
            ResultRow(title: a.title, lines: [String(localized: "Album · \(a.artist.shownName)")], art: .square(a.artworkPath ?? a.fallbackArtworkPath)) {
                remember(RecentSearch(kind: .album, key: a.id, title: a.title, artist: a.artist, art: a.artworkPath ?? a.fallbackArtworkPath, year: a.year, mine: true))
                focused = false
                router.go(.album(a.id))
            }
        }
        ForEach(m.playlists) { p in
            ResultRow(title: p.name, lines: [String(localized: "Playlist")], art: .playlist(p)) {
                remember(RecentSearch(kind: .playlist, key: p.id, title: p.name, mine: true))
                focused = false
                router.go(.playlist(p.id))
            }
        }
        ForEach(m.apple) { p in
            ResultRow(title: p.name, lines: [String(localized: "Apple Music Playlist")], art: .square(nil)) {
                remember(RecentSearch(kind: .applePlaylist, key: p.id, title: p.name, mine: true))
                focused = false
                router.go(.applePlaylist(p.id))
            }
        }
        if !m.songs.isEmpty {
            heading("Songs")
            SongList(songs: m.songs, context: .search, name: String(localized: "“\(words)”"), tapped: rememberSong)
        }
        if !lyricHits.isEmpty {
            heading("In the Lyrics")
            SongList(songs: lyricHits, context: .search, name: String(localized: "Lyrics: “\(deepFor)”"), tapped: rememberSong)
        }
        if !soundHits.isEmpty {
            heading("Sounds Like “\(deepFor)”")
            SongList(songs: soundHits, context: .search, name: String(localized: "Sounds like “\(deepFor)”"), tapped: rememberSong)
        }
        if searchingDeep {
            HStack(spacing: 10) { ProgressView(); Text("Listening for “\(deepFor)”…").foregroundStyle(.secondary) }
                .listRowBackground(Color.clear)
        } else if deepFor != words {
            action("Search lyrics and sound for “\(words)”", "waveform.and.magnifyingglass", submit)
        }
        if m.isEmpty && lyricHits.isEmpty && soundHits.isEmpty && !searchingDeep {
            action("Search the catalog for “\(words)”", "globe") { scope = .catalog }
        }
    }

    private func heading(_ text: LocalizedStringKey) -> some View {
        Text(text).font(.title3.bold())
            .padding(.top, 10)
            .listRowBackground(Color.clear)
            .listRowSeparator(.hidden)
            .listRowInsets(EdgeInsets(top: 8, leading: 20, bottom: 4, trailing: 20))
            .accessibilityAddTraits(.isHeader)
    }

    private func action(_ text: LocalizedStringKey, _ icon: String, _ run: @escaping () -> Void) -> some View {
        Button(action: run) { Label(text, systemImage: icon).foregroundStyle(Theme.accent) }
            .listRowBackground(Color.clear)
    }

    private func rememberSong(_ s: Song) {
        focused = false
        remember(RecentSearch(kind: .song, key: s.id, title: s.title, artist: s.artist, art: s.artworkPath, mine: s.notMine == nil))
    }

    /// Lyrics (vault-raggae's stored lyrics) and sound (CLaMP 3) for the words: the server's own searches.
    private func deepSearch(_ q: String) async {
        searchingDeep = true
        deepFor = q
        let enc = q.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? q
        async let lyrics = try? API.shared.get(SongHits.self, "/api/v1/search/lyrics?q=\(enc)&exact=0", timeout: 30)
        async let sound = try? API.shared.get(SongHits.self, "/api/v1/search/songs?q=\(enc)&k=60", timeout: 130)
        let found = await (lyrics, sound)
        guard deepFor == q else { return }
        searchingDeep = false
        guard words == q else { return }
        library.adopt((found.0?.here ?? []) + (found.1?.here ?? []))
        func songs(_ hits: SongHits?) -> [Song] { Array((hits?.hits ?? []).compactMap { library.song(vwId: $0.vwId) }.prefix(40)) }
        lyricHits = songs(found.0)
        soundHits = songs(found.1)
        if lyricHits.isEmpty && soundHits.isEmpty { Toasts.shared.show("No lyrics or sound match “\(q)”") }
    }
}

// MARK: - Rows

/// One line of a search: the picture (round for an artist), the name, what it is.
struct ResultRow: View {
    enum Art {
        case artist(String?), square(String?), playlist(Playlist), words
    }
    let title: String
    let lines: [String]
    let art: Art
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 14) {
                picture.frame(width: 56, height: 56)
                VStack(alignment: .leading, spacing: 2) {
                    Text(title.shownName).font(.body).lineLimit(1)
                    ForEach(lines, id: \.self) { Text($0).font(.subheadline).foregroundStyle(.secondary).lineLimit(1) }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(.tertiary)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .listRowBackground(Color.clear)
        .listRowInsets(EdgeInsets(top: 9, leading: 20, bottom: 9, trailing: 20))
    }

    @ViewBuilder private var picture: some View {
        switch art {
        case .artist(let path): ArtworkView(path: path, name: title, cornerRadius: 28).clipShape(Circle())
        case .square(let path): ArtworkView(path: path, name: title, cornerRadius: 6)
        case .playlist(let p): PlaylistCover(playlist: p, cornerRadius: 6)
        case .words: Image(systemName: "magnifyingglass").font(.title3).foregroundStyle(.secondary)
        }
    }
}

/// A release of the catalog, and whether its songs are there.
struct ReleaseRow: View {
    let release: CatalogRelease
    let action: () -> Void
    @Environment(LibraryStore.self) private var library

    var body: some View {
        let album = library.album(titled: release.title, by: release.artist)
        let what = [release.genres.first ?? String(localized: "Album"), release.artist.shownName, release.year.map(String.init)].compactMap { $0 }.joined(separator: " · ")
        ResultRow(title: release.title, lines: [what] + (album.map { [library.isMine($0) ? String(localized: "In Your Library") : String(localized: "On the server")] } ?? []),
                  art: .square(album?.artworkPath ?? release.coverURL?.absoluteString), action: action)
            .contextMenu {
                if album == nil {
                    Button { Task { await library.request(kind: "album", artist: release.artist, album: release.title) } } label: {
                        Label("Request Album", systemImage: "icloud.and.arrow.down")
                    }
                }
            }
    }
}

extension CatalogRelease {
    /// `mode`: "words" answers in a few hundredths of a second, "hybrid" also looks by meaning.
    static func search(_ q: String, mode: String, limit: Int) async throws -> CatalogAnswer {
        let enc = q.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? q
        return try await API.shared.get(CatalogAnswer.self, "/api/v1/search/catalog?q=\(enc)&mode=\(mode)&limit=\(limit)", timeout: 70)
    }
}

// MARK: - An artist of the catalog

/// The catalog's releases by an artist, the ones that are on the server marked; the user's own page of them on top.
struct CatalogArtistView: View {
    let name: String
    @Environment(LibraryStore.self) private var library
    @Environment(Router.self) private var router
    @State private var releases: [CatalogRelease] = []
    @State private var error: String?
    @State private var loaded = false

    var body: some View {
        List {
            if let a = library.artist(named: name) {
                ResultRow(title: String(localized: "In Your Library"), lines: [Format.albums(a.albums.count) + " · " + Format.songs(a.songCount)],
                          art: .artist(a.artworkPath)) { router.go(.artist(a.id)) }
            }
            ForEach(releases) { r in
                ReleaseRow(release: r) {
                    if let album = library.album(titled: r.title, by: r.artist) { router.go(.album(album.id)) } else { router.catalogRelease = r }
                }
            }
        }
        .listStyle(.plain)
        .scrollContentBackground(.hidden)
        .background(AppBackground())
        .navigationTitle(name.shownName)
        .overlay {
            if !loaded { ProgressView() }
            else if let error, releases.isEmpty { EmptyState(title: String(localized: "The catalog did not answer"), systemImage: "wifi.slash", message: error) }
            else if releases.isEmpty { EmptyState(title: String(localized: "Nothing by \(name.shownName)"), systemImage: "music.microphone", message: String(localized: "The catalog has no release under this name.")) }
        }
        .task { if !loaded { await load() } }
    }

    /// The name as it is, then its first artist ("Post Malone, Doja Cat").
    private func load() async {
        let first = name.replacingOccurrences(of: ", | & | feat\\.? | ft\\.? ", with: "\n", options: [.regularExpression, .caseInsensitive])
            .components(separatedBy: "\n")[0]
        for who in first == name ? [name] : [name, first] {
            do {
                let a = try await CatalogRelease.search(who, mode: "words", limit: 100)
                library.adopt(a.here)
                let key = NameKey.of(who)
                var seen = Set<String>()
                releases = a.results.filter { NameKey.of($0.artist) == key && seen.insert(NameKey.of($0.title)).inserted }
                error = nil
                if !releases.isEmpty { break }
            } catch {
                if Task.isCancelled { return }
                self.error = error.localizedDescription
            }
        }
        loaded = true
    }
}

// MARK: - The list of recent searches

/// Something opened from a search, or the words of one.
struct RecentSearch: Codable, Identifiable, Hashable {
    enum Kind: String, Codable {
        case words, artist, catalogArtist, album, release, playlist, applePlaylist, song
        var isArtist: Bool { self == .artist || self == .catalogArtist }
    }
    var kind: Kind
    var key: String
    var title: String
    var artist: String?
    var art: String?
    var year: Int?
    var mine = false

    var id: String { "\(kind.rawValue):\(key)" }

    var lines: [String] {
        let what: String
        switch kind {
        case .words: return []
        case .artist, .catalogArtist: what = String(localized: "Artist")
        case .album, .release: what = String(localized: "Album")
        case .playlist, .applePlaylist: what = String(localized: "Playlist")
        case .song: what = String(localized: "Song")
        }
        return [[what, artist?.shownName].compactMap { $0 }.joined(separator: " · ")] + (mine ? [String(localized: "From Your Library")] : [])
    }

    var release: CatalogRelease {
        CatalogRelease(title: title, artist: artist ?? "", year: year, cover: art.flatMap { $0.hasPrefix("http") ? $0 : nil }, mbid: kind == .release ? key : nil)
    }

    init(kind: Kind, key: String, title: String, artist: String? = nil, art: String? = nil, year: Int? = nil, mine: Bool = false) {
        self.kind = kind
        self.key = key
        self.title = title
        self.artist = artist
        self.art = art
        self.year = year
        self.mine = mine
    }

    init(_ r: CatalogRelease) {
        self.init(kind: .release, key: r.id, title: r.title, artist: r.artist, art: r.coverURL?.absoluteString, year: r.year)
    }
}

/// The last 30, newest first, kept on the phone per server.
@MainActor
@Observable
final class RecentSearches {
    static let shared = RecentSearches()
    private(set) var items: [RecentSearch] = []
    @ObservationIgnored private var file: URL?

    func load(_ server: Server?) {
        file = server.map { Storage.serverFolder($0).appendingPathComponent("searches.json") }
        items = file.flatMap { try? Data(contentsOf: $0) }.flatMap { try? JSONDecoder().decode([RecentSearch].self, from: $0) } ?? []
    }

    func add(_ r: RecentSearch) {
        items = Array(([r] + items.filter { $0.id != r.id }).prefix(30))
        save()
    }

    func remove(_ r: RecentSearch) {
        items.removeAll { $0.id == r.id }
        save()
    }

    func clear() {
        items = []
        save()
    }

    private func save() {
        if let file, let d = try? JSONEncoder().encode(items) { try? d.write(to: file, options: .atomic) }
    }
}
