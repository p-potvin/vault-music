import SwiftUI

/// iOS 26: the Liquid Glass tab bar that shrinks as you scroll, the mini player riding above it as the tab bar's
/// bottom accessory, Search as its own round button (Apple Music's layout). On iPad the tabs turn into a sidebar with the
/// library's parts and the playlists. Those tabs exist on a wide iPad only: an iPhone's tab bar shows the first five tabs
/// there are and puts the rest, Search among them, behind "More" (`defaultVisibility(.hidden, for: .tabBar)` does not
/// keep them out of it).
struct MainTabView: View {
    @Environment(Router.self) private var router
    @Environment(LibraryStore.self) private var library
    @Environment(Player.self) private var player
    @Environment(\.horizontalSizeClass) private var sizeClass
    @Namespace private var playerNS

    private var hasSidebar: Bool { DeviceKind.isPad && sizeClass == .regular }

    var body: some View {
        TabView(selection: tabSelection) {
            Tab("Home", systemImage: "house.fill", value: AppTab.home) {
                stack(.home) { HomeView() }
            }
            Tab("New", systemImage: "square.grid.2x2.fill", value: AppTab.new) {
                stack(.new) { NewReleasesView() }
            }
            Tab("Library", systemImage: "square.stack.fill", value: AppTab.library) {
                stack(.library) { LibraryHomeView() }
            }
            .defaultVisibility(.hidden, for: .sidebar)

            if !hasSidebar {
                Tab("Recents", systemImage: "clock.fill", value: AppTab.recentlyAdded) {
                    stack(.recentlyAdded) { RecentlyAddedView() }
                }
            }

            if hasSidebar {
                TabSection("Library") {
                    Tab("Recents", systemImage: "clock", value: AppTab.recentlyAdded) {
                        stack(.recentlyAdded) { RecentlyAddedView() }
                    }
                    .defaultVisibility(.hidden, for: .tabBar)
                    Tab("Artists", systemImage: "music.microphone", value: AppTab.artists) {
                        stack(.artists) { ArtistsView() }
                    }
                    .defaultVisibility(.hidden, for: .tabBar)
                    Tab("Albums", systemImage: "square.stack", value: AppTab.albums) {
                        stack(.albums) { AlbumsView() }
                    }
                    .defaultVisibility(.hidden, for: .tabBar)
                    Tab("Songs", systemImage: "music.note", value: AppTab.songs) {
                        stack(.songs) { SongsView() }
                    }
                    .defaultVisibility(.hidden, for: .tabBar)
                    Tab("Favorite Songs", systemImage: "star", value: AppTab.favorites) {
                        stack(.favorites) { FavoritesView() }
                    }
                    .defaultVisibility(.hidden, for: .tabBar)
                    Tab("Downloaded", systemImage: "arrow.down.circle", value: AppTab.downloaded) {
                        stack(.downloaded) { DownloadedView() }
                    }
                    .defaultVisibility(.hidden, for: .tabBar)
                }

                TabSection("Playlists") {
                    Tab("All Playlists", systemImage: "music.note.list", value: AppTab.playlists) {
                        stack(.playlists) { PlaylistsView() }
                    }
                    .defaultVisibility(.hidden, for: .tabBar)
                    ForEach(library.playlists) { pl in
                        Tab(pl.name, systemImage: "music.note.list", value: AppTab.playlist(pl.id)) {
                            stack(.playlist(pl.id)) { PlaylistDetailView(playlistID: pl.id) }
                        }
                        .defaultVisibility(.hidden, for: .tabBar)
                    }
                }
            }

            Tab(value: AppTab.search, role: .search) {
                stack(.search) { SearchView() }
            }
        }
        .tabViewStyle(.sidebarAdaptable)
        .tabBarMinimizeBehavior(.onScrollDown)
        .tabViewBottomAccessory {
            MiniPlayer(namespace: playerNS)
        }
        .fullScreenCover(isPresented: nowPlayingShown) {
            NowPlayingView()
                .navigationTransition(.zoom(sourceID: "now-playing", in: playerNS))
        }
        .sheet(item: addToPlaylist) { batch in
            AddToPlaylistSheet(songs: batch.songs)
        }
        .sheet(isPresented: settingsShown) {
            SettingsView()
        }
        .sheet(item: releaseShown) { item in
            ReleaseSheet(item: item)
                .presentationDetents([.medium, .large])
                .presentationDragIndicator(.visible)
        }
        .sheet(item: catalogReleaseShown) { r in
            CatalogReleaseSheet(release: r)
                .presentationDetents([.medium, .large])
                .presentationDragIndicator(.visible)
        }
        .sheet(item: songInfoShown) { song in
            SongInfoSheet(song: song)
        }
        .overlay(alignment: .top) { ToastOverlay() }
        .onChange(of: hasSidebar) { _, sidebar in
            // a narrow iPad window has no Songs, Albums… tabs
            if !sidebar, ![.home, .new, .library, .recentlyAdded, .search].contains(router.tab) { router.select(.library) }
        }
    }

    private func stack<C: View>(_ tab: AppTab, @ViewBuilder _ content: () -> C) -> some View {
        NavigationStack(path: router.path(tab)) {
            content()
                .appRoutes()
        }
    }

    // MARK: - Bindings to the router

    private var tabSelection: Binding<AppTab> {
        Binding(get: { router.tab }, set: { router.select($0) })
    }
    private var nowPlayingShown: Binding<Bool> { Binding(get: { router.nowPlaying }, set: { router.nowPlaying = $0 }) }
    private var settingsShown: Binding<Bool> { Binding(get: { router.showSettings }, set: { router.showSettings = $0 }) }
    private var addToPlaylist: Binding<SongBatch?> { Binding(get: { router.addToPlaylist }, set: { router.addToPlaylist = $0 }) }
    private var releaseShown: Binding<TasteItem?> { Binding(get: { router.release }, set: { router.release = $0 }) }
    private var catalogReleaseShown: Binding<CatalogRelease?> { Binding(get: { router.catalogRelease }, set: { router.catalogRelease = $0 }) }
    private var songInfoShown: Binding<Song?> { Binding(get: { router.songInfo }, set: { router.songInfo = $0 }) }
}

/// The mini player: the song, play / pause and next, in the tab bar's accessory (glass, given by the system).
/// Compact beside the shrunken tab bar (`.inline`), full width above it (`.expanded`). A tap opens Now Playing.
struct MiniPlayer: View {
    var namespace: Namespace.ID
    @Environment(Player.self) private var player
    @Environment(Router.self) private var router
    @Environment(\.tabViewBottomAccessoryPlacement) private var placement

    var body: some View {
        HStack(spacing: 10) {
            Group {
                if let song = player.current {
                    ArtworkView(path: song.artworkPath, name: song.album, cornerRadius: 6)
                } else {
                    RoundedRectangle(cornerRadius: 6, style: .continuous).fill(Theme.raised)
                        .overlay(Image(systemName: "music.note").font(.caption).foregroundStyle(Theme.slate))
                }
            }
            .frame(width: 32, height: 32)

            VStack(alignment: .leading, spacing: 0) {
                Text(player.current?.title ?? "Not Playing")
                    .font(.subheadline.weight(.medium))
                    .lineLimit(1)
                if let s = player.current, placement != .inline {
                    Text(s.artist.shownName).font(.caption).foregroundStyle(.secondary).lineLimit(1)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)

            Button {
                player.togglePlay()
            } label: {
                Image(systemName: player.isPlaying ? "pause.fill" : "play.fill")
                    .font(.title3)
                    .contentTransition(.symbolEffect(.replace))
                    .frame(width: 34, height: 34)
            }
            .disabled(player.current == nil)
            .accessibilityLabel(player.isPlaying ? "Pause" : "Play")

            if placement != .inline {
                Button {
                    player.next()
                } label: {
                    Image(systemName: "forward.fill").font(.title3).frame(width: 34, height: 34)
                }
                .disabled(!player.hasNext)
                .accessibilityLabel("Next")
            }
        }
        .buttonStyle(.plain)
        .padding(.horizontal, 12)
        .contentShape(Rectangle())
        .onTapGesture {
            guard player.current != nil else { return }
            router.nowPlaying = true
        }
        .matchedTransitionSource(id: "now-playing", in: namespace)
        .contextMenu {
            if let s = player.current {
                SongMenuItems(song: s, inNowPlaying: true)
            }
        }
    }
}

/// The toasts, in glass at the top.
struct ToastOverlay: View {
    @State private var toasts = Toasts.shared

    var body: some View {
        ZStack {
            if let t = toasts.current {
                HStack(spacing: 8) {
                    Image(systemName: t.style == .error ? "exclamationmark.triangle.fill" : t.style == .success ? "checkmark.circle.fill" : "info.circle.fill")
                        .foregroundStyle(t.style == .error ? Theme.danger : t.style == .success ? Theme.ok : Theme.accent)
                    Text(t.text).font(.subheadline.weight(.medium)).lineLimit(3)
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 11)
                .glassEffect(.regular, in: .capsule)
                .padding(.horizontal, 24)
                .padding(.top, 6)
                .transition(.move(edge: .top).combined(with: .opacity))
                .id(t.id)
                .onTapGesture { withAnimation { toasts.dismiss() } }
            }
        }
        .animation(.spring(response: 0.4, dampingFraction: 0.85), value: toasts.current)
    }
}
