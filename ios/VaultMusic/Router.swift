import SwiftUI
import Observation

/// The tabs. On iPhone: Home, New, Library, Recents and Search in the glass tab bar; on iPad a sidebar
/// (`.sidebarAdaptable`) also lists the library's parts and the playlists, as Apple Music does.
enum AppTab: Hashable {
    case home, new, library, search
    case songs, albums, artists, playlists, favorites, downloaded, recentlyAdded
    case playlist(String)
}

/// What a tab's navigation stack can show.
enum Route: Hashable {
    case album(String)
    case artist(String)
    case playlist(String)
    case applePlaylist(String)
    case songs, albums, artists, playlists, favorites, downloaded, requests, recentlyAdded
    case catalogArtist(String)
    case tastePlaylist(TastePage, TasteItem)
    case tasteSection(TastePage, TasteSection)
}

struct SongBatch: Identifiable {
    let id = UUID()
    let songs: [Song]
}

@MainActor
@Observable
final class Router {
    private(set) var tab: AppTab = .home
    /// Where Search's close button goes back to.
    private(set) var lastTab: AppTab = .home
    /// Counts the times Search was opened on its first screen: each one puts the cursor in the field.
    private(set) var searchOpened = 0
    var paths: [AppTab: NavigationPath] = [:]
    var nowPlaying = false
    var addToPlaylist: SongBatch?
    var showSettings = false
    var release: TasteItem?
    var catalogRelease: CatalogRelease?
    var songInfo: Song?

    /// A tap on a tab; a second tap on the one in view goes back to its first screen.
    func select(_ new: AppTab) {
        if new == tab { popToRoot(new) } else if tab != .search { lastTab = tab }
        tab = new
        if new == .search, paths[.search]?.isEmpty ?? true { searchOpened += 1 }
    }

    /// Pushes `route` on the tab in view (closing Now Playing first, as Apple Music's "Go to Album" does).
    func go(_ route: Route) {
        nowPlaying = false
        // the root tabs of the iPad sidebar (Songs, Albums…) push on their own stack too
        paths[tab, default: NavigationPath()].append(route)
    }

    func path(_ tab: AppTab) -> Binding<NavigationPath> {
        Binding(get: { self.paths[tab] ?? NavigationPath() }, set: { self.paths[tab] = $0 })
    }

    func popToRoot(_ tab: AppTab) { paths[tab] = NavigationPath() }
}

extension View {
    /// Every screen a stack can push.
    func appRoutes() -> some View {
        navigationDestination(for: Route.self) { route in
            RouteView(route: route)
        }
    }
}

struct RouteView: View {
    let route: Route

    var body: some View {
        switch route {
        case .album(let id): AlbumDetailView(albumID: id)
        case .artist(let id): ArtistDetailView(artistID: id)
        case .playlist(let id): PlaylistDetailView(playlistID: id)
        case .applePlaylist(let id): ApplePlaylistView(playlistID: id)
        case .songs: SongsView()
        case .albums: AlbumsView()
        case .artists: ArtistsView()
        case .playlists: PlaylistsView()
        case .favorites: FavoritesView()
        case .downloaded: DownloadedView()
        case .recentlyAdded: RecentlyAddedView()
        case .requests: RequestsView()
        case .catalogArtist(let name): CatalogArtistView(name: name)
        case .tastePlaylist(let page, let item): TastePlaylistView(page: page, item: item)
        case .tasteSection(let page, let section): TasteSectionView(page: page, section: section)
        }
    }
}
