import SwiftUI
import Observation

/// For You, Discover and New Releases: the sections vault-raggae builds for this server's device from its own
/// listening history (`GET /api/v1/taste/pages/:page/view`: 5 drawn sections of 8 squares). A draw is kept 10
/// minutes, so going back shows the same rows; pulling down draws again.
@MainActor
@Observable
final class TasteStore {
    static let shared = TasteStore()
    private(set) var views: [TastePage: TasteView] = [:]
    private(set) var errors: [TastePage: String] = [:]
    private(set) var loading: Set<TastePage> = []
    @ObservationIgnored private var loadedAt: [TastePage: Date] = [:]
    @ObservationIgnored private var serverID: UUID?

    func load(_ page: TastePage, fresh: Bool = false) async {
        let server = AppConfig.activeServer
        if server?.id != serverID {
            serverID = server?.id
            views = [:]; errors = [:]; loadedAt = [:]
        }
        if !fresh, let at = loadedAt[page], Date().timeIntervalSince(at) < 600, views[page] != nil { return }
        guard !loading.contains(page) else { return }
        loading.insert(page)
        defer { loading.remove(page) }
        do {
            let v = try await API.shared.get(TasteView.self, "/api/v1/taste/pages/\(page.rawValue)/view", timeout: 60)
            LibraryStore.current?.adopt(v.here)
            views[page] = v
            errors[page] = nil
            loadedAt[page] = Date()
        } catch {
            if (error as? APIError)?.status == 404 { errors[page] = String(localized: "Nothing built for this page yet.") }
            else { errors[page] = error.localizedDescription }
        }
    }

    /// Why a page is empty, in words.
    func emptyReason(_ page: TastePage) -> String {
        if let e = errors[page] { return e }
        if views[page]?.remote == true { return String(localized: "The taste pages are built on the device that holds the library.") }
        return String(localized: "vault-raggae's Taste Pages Build makes them from the listening history.")
    }
}

// MARK: - Home

struct HomeView: View {
    @Environment(LibraryStore.self) private var library
    @Environment(\.horizontalSizeClass) private var sizeClass
    @State private var taste = TasteStore.shared

    var body: some View {
        let m = CardMetrics(sizeClass: sizeClass)
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 30) {
                OfflineBanner()
                if case .failed(let why) = library.phase {
                    EmptyState(title: String(localized: "Library unavailable"), systemImage: "wifi.slash", message: why)
                }

                let forYou = taste.views[.forYou]?.sections ?? []
                if let top = forYou.first {
                    VStack(alignment: .leading, spacing: 12) {
                        ShelfHeader(title: String(localized: "Top Picks for You"), subtitle: top.title, route: .tasteSection(.forYou, top))
                        Shelf(items: top.items) { item in
                            TasteCard(item: item, page: .forYou, width: m.largeShelf, large: true)
                        }
                    }
                }
                ForEach(forYou.dropFirst()) { section in
                    TasteShelf(page: .forYou, section: section, width: m.shelf)
                }
                if forYou.isEmpty && !taste.loading.contains(.forYou) && !library.songs.isEmpty {
                    TasteEmptyCard(page: .forYou)
                }

                if !library.recentlyAdded.isEmpty {
                    VStack(alignment: .leading, spacing: 12) {
                        ShelfHeader(title: String(localized: "Recents"), route: .recentlyAdded)
                        Shelf(items: Array(library.recentlyAdded.prefix(20))) { album in
                            AlbumCard(album: album, width: m.shelf)
                        }
                    }
                }

                let discover = taste.views[.discover]?.sections ?? []
                if !discover.isEmpty {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Discover").font(.largeTitle.bold()).padding(.horizontal, 20)
                        Text(TastePage.discover.blurb).font(.subheadline).foregroundStyle(.secondary).padding(.horizontal, 20)
                    }
                    .padding(.top, 8)
                }
                ForEach(discover) { section in
                    TasteShelf(page: .discover, section: section, width: m.shelf)
                }
                if taste.loading.contains(.forYou) && forYou.isEmpty {
                    ProgressView().frame(maxWidth: .infinity).padding(40)
                }
            }
            .padding(.vertical, 12)
        }
        .scrollIndicators(.hidden)
        .background(AppBackground())
        .navigationTitle("Home")
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) { AccountButton() }
        }
        .refreshable {
            await library.reload()
            await taste.load(.forYou, fresh: true)
            await taste.load(.discover, fresh: true)
        }
        .task {
            await taste.load(.forYou)
            await taste.load(.discover)
        }
    }
}

// MARK: - New

struct NewReleasesView: View {
    @Environment(LibraryStore.self) private var library
    @Environment(\.horizontalSizeClass) private var sizeClass
    @State private var taste = TasteStore.shared

    var body: some View {
        let m = CardMetrics(sizeClass: sizeClass)
        let sections = taste.views[.newReleases]?.sections ?? []
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 30) {
                OfflineBanner()
                Text(TastePage.newReleases.blurb).font(.subheadline).foregroundStyle(.secondary).padding(.horizontal, 20)
                if let top = sections.first {
                    Shelf(items: top.items) { item in
                        TasteCard(item: item, page: .newReleases, width: m.largeShelf, large: true)
                    }
                }
                ForEach(sections.dropFirst()) { section in
                    TasteShelf(page: .newReleases, section: section, width: m.shelf)
                }
                if sections.isEmpty {
                    if taste.loading.contains(.newReleases) {
                        ProgressView().frame(maxWidth: .infinity).padding(60)
                    } else {
                        TasteEmptyCard(page: .newReleases)
                    }
                }
            }
            .padding(.vertical, 12)
        }
        .scrollIndicators(.hidden)
        .background(AppBackground())
        .navigationTitle("New")
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) { AccountButton() }
        }
        .refreshable { await taste.load(.newReleases, fresh: true) }
        .task { await taste.load(.newReleases) }
    }
}

struct TasteEmptyCard: View {
    let page: TastePage
    @State private var taste = TasteStore.shared

    var body: some View {
        VStack(spacing: 10) {
            Image(systemName: "sparkles").font(.largeTitle).foregroundStyle(Theme.accent)
            Text("\(page.title) is not ready").font(.headline)
            Text(taste.emptyReason(page)).font(.subheadline).foregroundStyle(.secondary).multilineTextAlignment(.center)
            Button("Try Again") { Task { await taste.load(page, fresh: true) } }
                .buttonStyle(.glass)
        }
        .padding(24)
        .frame(maxWidth: .infinity)
        .glassEffect(.regular, in: .rect(cornerRadius: 24))
        .padding(.horizontal, 20)
    }
}

/// The app's backdrop: the VaultWares night with a violet glow at the top.
struct AppBackground: View {
    var body: some View {
        ZStack(alignment: .top) {
            Theme.background
            RadialGradient(colors: [Theme.accentDeep.opacity(0.22), .clear], center: .top, startRadius: 0, endRadius: 520)
                .frame(height: 520)
        }
        .ignoresSafeArea()
    }
}

struct TasteShelf: View {
    let page: TastePage
    let section: TasteSection
    let width: CGFloat

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            ShelfHeader(title: section.title, route: .tasteSection(page, section))
            Shelf(items: section.items) { item in
                TasteCard(item: item, page: page, width: width)
            }
        }
    }
}

// MARK: - A square

/// One square of a taste row (desktop views.js `tasteSquare`): a made-up playlist opens as a song list, an album
/// here opens the album, a release not here opens its card (Request, Not for me, MusicBrainz).
struct TasteCard: View {
    let item: TasteItem
    let page: TastePage
    var width: CGFloat? = nil
    var large = false
    @Environment(LibraryStore.self) private var library
    @Environment(Router.self) private var router

    var body: some View {
        if item.kind == "playlist" {
            NavigationLink(value: Route.tastePlaylist(page, item)) { card }
                .buttonStyle(.plain)
                .contextMenu { TastePlaylistMenu(item: item, page: page) }
        } else if let album = library.libraryAlbum(for: item) {
            NavigationLink(value: Route.album(album.id)) { card }
                .buttonStyle(.plain)
                .contextMenu { AlbumMenuItems(songs: album.songs, album: album, context: .taste(page), name: page.title) }
        } else {
            Button { router.release = item } label: { card }
                .buttonStyle(.plain)
                .contextMenu { ReleaseMenuItems(item: item) }
        }
    }

    private var title: String { item.squareTitle ?? String(localized: "Untitled") }

    private var subtitle: String {
        if item.kind == "playlist" {
            let n = item.songs.count
            let here = library.librarySongs(for: item).count
            return String(localized: "Playlist") + " · " + Format.songs(n) + (n > here ? " · " + String(localized: "\(n - here) coming") : "")
        }
        var parts = [(item.artist ?? "").shownName]
        if library.libraryAlbum(for: item) == nil, let type = item.type, !type.isEmpty { parts.append(ServerText.releaseType(type)) }
        return parts.filter { !$0.isEmpty }.joined(separator: " · ")
    }

    @ViewBuilder private var art: some View {
        if item.kind == "playlist" {
            let paths = Array(NSOrderedSet(array: library.librarySongs(for: item).compactMap(\.artworkPath)).array as? [String] ?? [])
            ZStack(alignment: .bottomLeading) {
                CollageView(paths: Array(paths.prefix(4)), name: title, cornerRadius: 12)
                LinearGradient(colors: [.clear, .black.opacity(0.65)], startPoint: .center, endPoint: .bottom)
                    .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                Text(title.shownName)
                    .font(large ? .title3.bold() : .headline)
                    .foregroundStyle(.white)
                    .lineLimit(2)
                    .padding(10)
            }
            .aspectRatio(1, contentMode: .fit)
        } else if let album = library.libraryAlbum(for: item) {
            ArtworkView(path: album.artworkPath, fallbackPath: album.fallbackArtworkPath, name: album.title, cornerRadius: 12)
                .overlay(alignment: .topTrailing) {
                    // a check: in the library; a play sign: on the server only
                    let mine = library.isMine(album)
                    Image(systemName: mine ? "checkmark.circle.fill" : "play.circle.fill")
                        .font(.caption)
                        .foregroundStyle(.white, mine ? Theme.accent : Theme.raised)
                        .padding(6)
                        .accessibilityLabel(mine ? "In the library" : "On the server")
                }
        } else {
            ArtworkView(path: item.coverPath, name: title, cornerRadius: 12)
        }
    }

    private var card: some View {
        VStack(alignment: .leading, spacing: 6) {
            art
                .shadow(color: .black.opacity(large ? 0.35 : 0), radius: 12, y: 6)
            VStack(alignment: .leading, spacing: 1) {
                if item.kind != "playlist" {
                    Text(title.shownName).font(.subheadline.weight(.medium)).lineLimit(1)
                }
                Text(subtitle).font(.subheadline).foregroundStyle(.secondary).lineLimit(item.kind == "playlist" && large ? 2 : 1)
                if large, item.kind == "playlist", let d = item.description, !d.isEmpty {
                    Text(d).font(.caption).foregroundStyle(.secondary).lineLimit(2)
                }
            }
        }
        .frame(width: width)
        .contentShape(Rectangle())
    }
}

struct ReleaseMenuItems: View {
    let item: TasteItem
    @Environment(LibraryStore.self) private var library

    var body: some View {
        Button {
            Task { await library.request(kind: "album", artist: item.artist ?? "", album: item.squareTitle) }
        } label: { Label("Request Album", systemImage: "icloud.and.arrow.down") }
        Button { library.notForMe(item.asMissingSong, target: "album") } label: { Label("Not for Me: This Album", systemImage: "hand.thumbsdown") }
        Button { library.notForMe(item.asMissingSong, target: "artist") } label: { Label("Not for Me: This Artist", systemImage: "music.microphone") }
        if let mbid = item.releaseMbid, let url = URL(string: "https://musicbrainz.org/release/\(mbid)") {
            Link(destination: url) { Label("Open in MusicBrainz", systemImage: "safari") }
        }
    }
}

struct TastePlaylistMenu: View {
    let item: TasteItem
    let page: TastePage
    @Environment(LibraryStore.self) private var library
    @Environment(Player.self) private var player

    var body: some View {
        let songs = library.librarySongs(for: item)
        Button { player.play(songs, context: .taste(page), name: item.title ?? page.title) } label: { Label("Play", systemImage: "play") }
        Button { player.play(songs, from: nil, context: .taste(page), name: item.title ?? page.title, shuffle: true) } label: { Label("Shuffle", systemImage: "shuffle") }
        Button { player.playNext(songs) } label: { Label("Play Next", systemImage: "text.line.first.and.arrowtriangle.forward") }
        Button { player.playLater(songs) } label: { Label("Play Last", systemImage: "text.line.last.and.arrowtriangle.forward") }
        Button {
            Task { await library.createPlaylist(named: item.title ?? String(localized: "\(page.title) mix"), with: songs) }
        } label: { Label("Save as Playlist", systemImage: "plus.square.on.square") }
    }
}

// MARK: - A section whole, a made-up playlist

struct TasteSectionView: View {
    let page: TastePage
    let section: TasteSection
    @Environment(\.horizontalSizeClass) private var sizeClass

    var body: some View {
        ScrollView {
            LazyVGrid(columns: CardMetrics(sizeClass: sizeClass).columns, spacing: 22) {
                ForEach(section.items) { item in
                    TasteCard(item: item, page: page)
                }
            }
            .padding(20)
        }
        .background(AppBackground())
        .navigationTitle(section.title)
        .navigationBarTitleDisplayMode(.large)
    }
}

struct TastePlaylistView: View {
    let page: TastePage
    let item: TasteItem
    @Environment(LibraryStore.self) private var library
    @Environment(\.horizontalSizeClass) private var sizeClass

    private var songs: [Song] {
        item.songs.map { s in library.song(vwId: s.vwId) ?? s.asMissingSong }
    }

    var body: some View {
        let list = songs
        let here = list.filter { !$0.missing }
        let paths = Array((NSOrderedSet(array: here.compactMap(\.artworkPath)).array as? [String] ?? []).prefix(4))
        List {
            VStack(spacing: 14) {
                CollageView(paths: paths, name: item.title ?? "", cornerRadius: 14)
                    .frame(width: sizeClass == .regular ? 300 : 250)
                    .shadow(color: .black.opacity(0.45), radius: 20, y: 10)
                VStack(spacing: 4) {
                    Text(item.title ?? String(localized: "Playlist")).font(.title2.bold()).multilineTextAlignment(.center)
                    Text(page.title).font(.title3).foregroundStyle(Theme.accent)
                    if let d = item.description, !d.isEmpty {
                        Text(d).font(.subheadline).foregroundStyle(.secondary).multilineTextAlignment(.center)
                    }
                    if list.count > here.count {
                        Text("\(list.count - here.count) of \(list.count) songs are being fetched").font(.caption).foregroundStyle(.secondary)
                    }
                }
                ShuffleAddButtons(songs: list, context: .taste(page), name: item.title ?? page.title).frame(maxWidth: 420)
            }
            .frame(maxWidth: .infinity)
            .listRowBackground(Color.clear)
            .listRowSeparator(.hidden)
            .padding(.bottom, 8)

            SongList(songs: list, context: .taste(page), name: item.title ?? page.title)

            Text(Format.songsAndLength(here))
                .font(.footnote).foregroundStyle(.secondary)
                .listRowBackground(Color.clear).listRowSeparator(.hidden)
        }
        .listStyle(.plain)
        .scrollContentBackground(.hidden)
        .background(AppBackground())
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItemGroup(placement: .topBarTrailing) {
                DownloadButton(songs: here)
                Menu { TastePlaylistMenu(item: item, page: page) } label: { Image(systemName: "ellipsis") }
            }
        }
    }
}

// MARK: - A release card (not in the library yet)

struct ReleaseSheet: View {
    let item: TasteItem
    @Environment(LibraryStore.self) private var library
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        ReleaseCard(title: item.squareTitle ?? String(localized: "Untitled"), artist: item.artist ?? "",
                    detail: [item.type.map(ServerText.releaseType), item.date.map { String($0.prefix(4)) }].compactMap { $0 }.joined(separator: " · "),
                    cover: item.coverPath, mbid: item.releaseMbid, album: library.libraryAlbum(for: item),
                    notForMe: { library.notForMe(item.asMissingSong, target: "album"); dismiss() })
    }
}

struct CatalogReleaseSheet: View {
    let release: CatalogRelease
    @Environment(LibraryStore.self) private var library

    var body: some View {
        ReleaseCard(title: release.title, artist: release.artist,
                    detail: ([release.year.map(String.init)] + release.genres.prefix(3).map { Optional($0) }).compactMap { $0 }.joined(separator: " · "),
                    cover: release.coverURL?.absoluteString, mbid: release.mbid, album: library.album(titled: release.title, by: release.artist))
    }
}

/// The card that comes up from the bottom for a release. Everything fits in its half height: the cover takes the room the
/// words and the buttons leave, and grows when the card is pulled up. Request (or Open) takes the row, Not for Me its end.
struct ReleaseCard: View {
    let title: String
    let artist: String
    let detail: String
    let cover: String?
    var mbid: String? = nil
    var album: Album? = nil
    var notForMe: (() -> Void)? = nil
    @Environment(LibraryStore.self) private var library
    @Environment(Router.self) private var router
    @Environment(\.dismiss) private var dismiss

    /// The height of everything but the cover: the room above it, two lines of title, artist, detail, the buttons.
    private let rest: CGFloat = 244

    var body: some View {
        GeometryReader { g in
            let side = min(240, max(96, g.size.height - rest))
            ScrollView {
                VStack(spacing: 14) {
                    ArtworkView(path: cover, name: title, cornerRadius: 12, shadow: true)
                        .frame(width: side, height: side)
                    VStack(spacing: 2) {
                        Text(title.shownName).font(.title3.bold()).multilineTextAlignment(.center).lineLimit(2).minimumScaleFactor(0.8)
                        Text(artist.shownName).font(.body).foregroundStyle(Theme.accent).lineLimit(1)
                        Text(detail).font(.footnote).foregroundStyle(.secondary).lineLimit(1)
                    }
                    buttons.frame(maxWidth: 420)
                }
                .frame(maxWidth: .infinity)
                .padding(.horizontal, 24)
                .padding(.top, 30)
                .padding(.bottom, 14)
            }
            .scrollBounceBehavior(.basedOnSize)
        }
        .overlay(alignment: .topTrailing) {
            Button { dismiss() } label: { corner("xmark") }
                .accessibilityLabel("Close")
                .modifier(CornerButton())
        }
        .overlay(alignment: .topLeading) {
            if let mbid, let url = URL(string: "https://musicbrainz.org/release/\(mbid)") {
                Link(destination: url) { corner("safari") }
                    .accessibilityLabel("Open in MusicBrainz")
                    .modifier(CornerButton())
            }
        }
    }

    private func corner(_ icon: String) -> some View {
        Image(systemName: icon).font(.body.weight(.semibold)).frame(width: 24, height: 24)
    }

    private struct CornerButton: ViewModifier {
        func body(content: Content) -> some View {
            content.buttonStyle(.glass).buttonBorderShape(.circle).padding(16)
        }
    }

    private var buttons: some View {
        HStack(spacing: 10) {
            if let album {
                Button {
                    dismiss()
                    router.go(.album(album.id))
                } label: { face(library.isMine(album) ? "Open in Your Library" : "Open Album", "square.stack") }
                .buttonStyle(.glassProminent)
            } else {
                Button {
                    Task {
                        await library.request(kind: "album", artist: artist, album: title)
                        dismiss()
                    }
                } label: { face("Request Album", "icloud.and.arrow.down") }
                .buttonStyle(.glassProminent)
            }
            if let notForMe {
                Button(action: notForMe) {
                    Image(systemName: "hand.thumbsdown").frame(width: 26, height: 30)
                }
                .buttonStyle(.glass)
                .accessibilityLabel("Not for Me")
            }
        }
        .controlSize(.large)
    }

    private func face(_ text: LocalizedStringKey, _ icon: String) -> some View {
        Label(text, systemImage: icon).lineLimit(1).minimumScaleFactor(0.8).frame(maxWidth: .infinity).frame(height: 30)
    }
}
