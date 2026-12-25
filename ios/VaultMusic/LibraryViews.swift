import SwiftUI

// MARK: - Library (Apple Music's Library tab)

struct LibraryHomeView: View {
    @Environment(LibraryStore.self) private var library
    @Environment(DownloadStore.self) private var downloads
    @Environment(\.horizontalSizeClass) private var sizeClass

    var body: some View {
        List {
            OfflineBanner()
                .listRowBackground(Color.clear).listRowSeparator(.hidden)
                .listRowInsets(EdgeInsets())
            Section {
                row("Playlists", "music.note.list", .playlists, count: library.playlists.count)
                row("Artists", "music.microphone", .artists, count: library.artists.count)
                row("Albums", "square.stack", .albums, count: library.albums.count)
                row("Songs", "music.note", .songs, count: library.songs.count)
                row("Favorite Songs", "star", .favorites, count: library.favoritePaths.count)
                row("Downloaded", "arrow.down.circle", .downloaded, count: downloads.saved.count)
                row("Requests", "icloud.and.arrow.down", .requests, count: nil)
            }
            .listRowBackground(Color.clear)

            if !library.recentlyAdded.isEmpty {
                Section {
                    LazyVGrid(columns: [GridItem(.adaptive(minimum: sizeClass == .regular ? 170 : 150), spacing: 16, alignment: .top)], spacing: 20) {
                        ForEach(library.recentlyAdded.prefix(sizeClass == .regular ? 24 : 12)) { album in
                            AlbumCard(album: album)
                        }
                    }
                    .padding(.vertical, 8)
                    .listRowBackground(Color.clear)
                    .listRowSeparator(.hidden)
                } header: {
                    NavigationLink(value: Route.recentlyAdded) {
                        HStack(spacing: 4) {
                            Text("Recently Added").font(.title2.bold()).foregroundStyle(.primary)
                            Image(systemName: "chevron.right").font(.headline.bold()).foregroundStyle(.secondary)
                        }
                    }
                    .buttonStyle(.plain)
                    .textCase(nil)
                }
            }

            if case .failed(let why) = library.phase {
                EmptyState(title: "Library unavailable", systemImage: "wifi.slash", message: why)
                    .listRowBackground(Color.clear)
            } else if library.phase == .loading && library.songs.isEmpty {
                HStack { Spacer(); ProgressView("Loading the library…"); Spacer() }
                    .padding(40).listRowBackground(Color.clear)
            }
        }
        .listStyle(.plain)
        .scrollContentBackground(.hidden)
        .background(AppBackground())
        .navigationTitle("Library")
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) { AccountButton() }
        }
        .refreshable { await library.reload() }
    }

    private func row(_ title: String, _ icon: String, _ route: Route, count: Int?) -> some View {
        NavigationLink(value: route) {
            HStack(spacing: 14) {
                Image(systemName: icon)
                    .font(.title3)
                    .foregroundStyle(Theme.accent)
                    .frame(width: 30)
                Text(title).font(.title3)
                Spacer()
                if let count, count > 0 {
                    Text("\(count)").font(.subheadline.monospacedDigit()).foregroundStyle(.secondary)
                }
            }
            .padding(.vertical, 6)
        }
    }
}

// MARK: - Lists of the library

struct SongsView: View {
    enum Sort: String, CaseIterable, Identifiable {
        case title = "Title", artist = "Artist", album = "Album", recent = "Recently Added"
        var id: String { rawValue }
    }
    @Environment(LibraryStore.self) private var library
    @State private var query = ""
    @AppStorage("vm_songs_sort") private var sort: Sort = .title

    private var songs: [Song] {
        var list = library.songs
        let q = query.trimmingCharacters(in: .whitespaces)
        if !q.isEmpty {
            let key = NameKey.of(q)
            list = list.filter { NameKey.of("\($0.title) \($0.artist) \($0.album)").contains(key) }
        }
        switch sort {
        case .title: return list
        case .artist: return list.sorted { ($0.artist.lowercased(), $0.album.lowercased(), $0.track ?? 0) < ($1.artist.lowercased(), $1.album.lowercased(), $1.track ?? 0) }
        case .album: return list.sorted { ($0.album.lowercased(), $0.disc ?? 1, $0.track ?? 0) < ($1.album.lowercased(), $1.disc ?? 1, $1.track ?? 0) }
        case .recent: return list.sorted { ($0.mtime ?? 0) > ($1.mtime ?? 0) }
        }
    }

    var body: some View {
        let list = songs
        List {
            if query.isEmpty {
                PlayShuffleButtons(songs: list, context: .library, name: "Songs")
                    .listRowBackground(Color.clear).listRowSeparator(.hidden)
                    .listRowInsets(EdgeInsets(top: 4, leading: 20, bottom: 10, trailing: 20))
            }
            SongList(songs: list, context: .library, name: "Songs")
        }
        .listStyle(.plain)
        .scrollContentBackground(.hidden)
        .background(AppBackground())
        .navigationTitle("Songs")
        .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .automatic), prompt: "Find in Songs")
        .toolbar { SortMenu(selection: $sort) }
        .overlay { if library.songs.isEmpty { EmptyState(title: "No Songs", systemImage: "music.note") } }
    }
}

struct SortMenu<S: Hashable & Identifiable & RawRepresentable & CaseIterable>: ToolbarContent where S.RawValue == String, S.AllCases: RandomAccessCollection {
    @Binding var selection: S
    var body: some ToolbarContent {
        ToolbarItem(placement: .topBarTrailing) {
            Menu {
                Picker("Sort By", selection: $selection) {
                    ForEach(S.allCases) { Text($0.rawValue).tag($0) }
                }
            } label: {
                Image(systemName: "arrow.up.arrow.down")
            }
            .accessibilityLabel("Sort")
        }
    }
}

struct AlbumsView: View {
    enum Sort: String, CaseIterable, Identifiable {
        case title = "Title", artist = "Artist", year = "Release Date", recent = "Recently Added"
        var id: String { rawValue }
    }
    @Environment(LibraryStore.self) private var library
    @Environment(\.horizontalSizeClass) private var sizeClass
    @State private var query = ""
    @AppStorage("vm_albums_sort") private var sort: Sort = .title

    private var albums: [Album] {
        var list = library.albums
        if !query.isEmpty {
            let key = NameKey.of(query)
            list = list.filter { NameKey.of("\($0.title) \($0.artist)").contains(key) }
        }
        switch sort {
        case .title: return list
        case .artist: return list.sorted { ($0.artist.lowercased(), $0.year ?? 0) < ($1.artist.lowercased(), $1.year ?? 0) }
        case .year: return list.sorted { ($0.year ?? 0) > ($1.year ?? 0) }
        case .recent: return list.sorted { $0.addedAt > $1.addedAt }
        }
    }

    var body: some View {
        ScrollView {
            LazyVGrid(columns: CardMetrics(sizeClass: sizeClass).columns, spacing: 22) {
                ForEach(albums) { AlbumCard(album: $0) }
            }
            .padding(20)
        }
        .background(AppBackground())
        .navigationTitle("Albums")
        .searchable(text: $query, prompt: "Find in Albums")
        .toolbar { SortMenu(selection: $sort) }
        .overlay { if library.albums.isEmpty { EmptyState(title: "No Albums", systemImage: "square.stack") } }
    }
}

struct RecentlyAddedView: View {
    @Environment(LibraryStore.self) private var library
    @Environment(\.horizontalSizeClass) private var sizeClass

    var body: some View {
        ScrollView {
            LazyVGrid(columns: CardMetrics(sizeClass: sizeClass).columns, spacing: 22) {
                ForEach(library.recentlyAdded) { AlbumCard(album: $0) }
            }
            .padding(20)
        }
        .background(AppBackground())
        .navigationTitle("Recently Added")
    }
}

struct ArtistsView: View {
    @Environment(LibraryStore.self) private var library
    @State private var query = ""

    var body: some View {
        let list = query.isEmpty ? library.artists : library.artists.filter { NameKey.of($0.name).contains(NameKey.of(query)) }
        List(list) { artist in
            NavigationLink(value: Route.artist(artist.id)) {
                HStack(spacing: 14) {
                    ArtworkView(path: artist.artworkPath, name: artist.name, cornerRadius: 30)
                        .frame(width: 52, height: 52)
                        .clipShape(Circle())
                    VStack(alignment: .leading, spacing: 2) {
                        Text(artist.name).font(.body)
                        Text("\(artist.albums.count) album\(artist.albums.count == 1 ? "" : "s") · \(artist.songCount) songs")
                            .font(.caption).foregroundStyle(.secondary)
                    }
                }
            }
            .listRowBackground(Color.clear)
            .contextMenu { AlbumMenuItems(songs: artist.albums.flatMap(\.songs), context: .artist, name: artist.name) }
        }
        .listStyle(.plain)
        .scrollContentBackground(.hidden)
        .background(AppBackground())
        .navigationTitle("Artists")
        .searchable(text: $query, prompt: "Find in Artists")
        .overlay { if library.artists.isEmpty { EmptyState(title: "No Artists", systemImage: "music.microphone") } }
    }
}

struct FavoritesView: View {
    @Environment(LibraryStore.self) private var library

    var body: some View {
        let songs = library.favorites
        List {
            if !songs.isEmpty {
                PlayShuffleButtons(songs: songs, context: .favorites, name: "Favorite Songs")
                    .listRowBackground(Color.clear).listRowSeparator(.hidden)
                    .listRowInsets(EdgeInsets(top: 4, leading: 20, bottom: 10, trailing: 20))
            }
            SongList(songs: songs, context: .favorites, name: "Favorite Songs")
        }
        .listStyle(.plain)
        .scrollContentBackground(.hidden)
        .background(AppBackground())
        .navigationTitle("Favorite Songs")
        .overlay {
            if songs.isEmpty {
                EmptyState(title: "No Favorites", systemImage: "star", message: "Songs you favorite show here, on every device of this server.")
            }
        }
    }
}

struct DownloadedView: View {
    @Environment(DownloadStore.self) private var downloads
    @State private var confirmRemove = false

    var body: some View {
        let songs = downloads.songs
        List {
            if !songs.isEmpty {
                PlayShuffleButtons(songs: songs, context: .downloads, name: "Downloaded")
                    .listRowBackground(Color.clear).listRowSeparator(.hidden)
                    .listRowInsets(EdgeInsets(top: 4, leading: 20, bottom: 10, trailing: 20))
            }
            SongList(songs: songs, context: .downloads, name: "Downloaded")
            if !songs.isEmpty {
                Text("\(songs.count) songs · \(Format.bytes(downloads.totalBytes)) on this \(DeviceKind.name)")
                    .font(.footnote).foregroundStyle(.secondary)
                    .listRowBackground(Color.clear).listRowSeparator(.hidden)
            }
        }
        .listStyle(.plain)
        .scrollContentBackground(.hidden)
        .background(AppBackground())
        .navigationTitle("Downloaded")
        .toolbar {
            if !songs.isEmpty {
                ToolbarItem(placement: .topBarTrailing) {
                    Button(role: .destructive) { confirmRemove = true } label: { Image(systemName: "trash") }
                }
            }
        }
        .confirmationDialog("Remove every download from this \(DeviceKind.name)?", isPresented: $confirmRemove, titleVisibility: .visible) {
            Button("Remove \(songs.count) Downloads", role: .destructive) { downloads.removeAll() }
        }
        .overlay {
            if songs.isEmpty {
                EmptyState(title: "Nothing Downloaded", systemImage: "arrow.down.circle",
                           message: "Download songs, albums or playlists to play them when the server is out of reach.")
            }
        }
    }
}

struct GenreView: View {
    let genre: String
    @Environment(LibraryStore.self) private var library
    @Environment(\.horizontalSizeClass) private var sizeClass

    var body: some View {
        let albums = library.albums.filter { ($0.genre ?? "").localizedCaseInsensitiveCompare(genre) == .orderedSame }
        let songs = albums.flatMap(\.songs)
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                PlayShuffleButtons(songs: songs, context: .library, name: genre).padding(.horizontal, 20)
                LazyVGrid(columns: CardMetrics(sizeClass: sizeClass).columns, spacing: 22) {
                    ForEach(albums) { AlbumCard(album: $0) }
                }
                .padding(.horizontal, 20)
            }
            .padding(.vertical, 12)
        }
        .background(AppBackground())
        .navigationTitle(genre)
    }
}

// MARK: - An album

struct AlbumDetailView: View {
    let albumID: String
    @Environment(LibraryStore.self) private var library
    @Environment(DownloadStore.self) private var downloads
    @Environment(Router.self) private var router
    @Environment(\.horizontalSizeClass) private var sizeClass

    var body: some View {
        if let album = library.album(id: albumID) {
            content(album)
        } else {
            EmptyState(title: "Album not found", systemImage: "square.stack", message: "It may have been moved or deleted on the server.")
        }
    }

    private func content(_ album: Album) -> some View {
        let discs = Set(album.songs.compactMap(\.disc)).count > 1
        let allSaved = album.songs.allSatisfy { downloads.isSaved($0) }
        return List {
            VStack(spacing: 16) {
                ArtworkView(path: album.artworkPath, fallbackPath: album.fallbackArtworkPath, name: album.title, cornerRadius: 12, shadow: true)
                    .frame(width: sizeClass == .regular ? 320 : 270)
                    .padding(.top, 8)
                VStack(spacing: 4) {
                    Text(album.title).font(.title2.bold()).multilineTextAlignment(.center)
                    Button {
                        if let a = library.artist(named: album.artist) { router.go(.artist(a.id)) }
                    } label: {
                        Text(album.artist).font(.title3).foregroundStyle(Theme.accent)
                    }
                    .buttonStyle(.plain)
                    Text([album.genre, album.year.map(String.init)].compactMap { $0 }.joined(separator: " · "))
                        .font(.footnote.weight(.semibold)).foregroundStyle(.secondary)
                    if let q = album.songs.first?.qualityLabel {
                        Text(q).font(.caption2.monospaced()).foregroundStyle(.secondary)
                    }
                }
                PlayShuffleButtons(songs: album.songs, context: .album, name: album.title)
                    .frame(maxWidth: 420)
            }
            .frame(maxWidth: .infinity)
            .listRowBackground(Color.clear)
            .listRowSeparator(.hidden)
            .padding(.bottom, 6)

            if discs {
                let byDisc = Dictionary(grouping: album.songs, by: { $0.disc ?? 1 })
                ForEach(byDisc.keys.sorted(), id: \.self) { d in
                    Section {
                        SongList(songs: byDisc[d] ?? [], context: .album, name: album.title, numbered: true)
                    } header: {
                        Text("Disc \(d)").font(.headline).foregroundStyle(.secondary)
                    }
                }
            } else {
                SongList(songs: album.songs, context: .album, name: album.title, numbered: true)
            }

            VStack(alignment: .leading, spacing: 4) {
                Text(Format.songsAndLength(album.songs))
                if let y = album.year { Text("Released \(String(y))") }
            }
            .font(.footnote).foregroundStyle(.secondary)
            .listRowBackground(Color.clear).listRowSeparator(.hidden)
            .padding(.top, 6)

            if let artist = library.artist(named: album.artist), artist.albums.count > 1 {
                VStack(alignment: .leading, spacing: 12) {
                    Text("More by \(artist.name)").font(.title3.bold())
                    ScrollView(.horizontal, showsIndicators: false) {
                        LazyHStack(alignment: .top, spacing: 14) {
                            ForEach(artist.albums.filter { $0.id != album.id }) { AlbumCard(album: $0, width: 140) }
                        }
                    }
                }
                .listRowBackground(Color.clear).listRowSeparator(.hidden)
                .padding(.vertical, 8)
            }
        }
        .listStyle(.plain)
        .scrollContentBackground(.hidden)
        .background(AppBackground())
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItemGroup(placement: .topBarTrailing) {
                Button {
                    if allSaved { downloads.remove(album.songs) } else { downloads.download(album.songs) }
                } label: {
                    Image(systemName: allSaved ? "arrow.down.circle.fill" : "arrow.down.circle")
                }
                .accessibilityLabel(allSaved ? "Remove Download" : "Download")
                Menu { AlbumMenuItems(songs: album.songs, album: album, name: album.title) } label: { Image(systemName: "ellipsis") }
            }
        }
    }
}

// MARK: - An artist

struct ArtistDetailView: View {
    let artistID: String
    @Environment(LibraryStore.self) private var library
    @Environment(Player.self) private var player
    @Environment(\.horizontalSizeClass) private var sizeClass

    var body: some View {
        if let artist = library.artist(id: artistID) {
            content(artist)
        } else {
            EmptyState(title: "Artist not found", systemImage: "music.microphone")
        }
    }

    private func content(_ artist: Artist) -> some View {
        let songs = artist.albums.flatMap(\.songs)
        let m = CardMetrics(sizeClass: sizeClass)
        return ScrollView {
            VStack(alignment: .leading, spacing: 26) {
                // the header: the newest album's art, blurred, under the name (Apple Music's artist hero)
                ZStack(alignment: .bottomLeading) {
                    GeometryReader { g in
                        ArtworkView(path: artist.artworkPath, name: artist.name, cornerRadius: 0)
                            .frame(width: g.size.width, height: g.size.width)
                            .frame(width: g.size.width, height: g.size.height, alignment: .center)
                            .blur(radius: 2)
                            .clipped()
                    }
                        .frame(height: sizeClass == .regular ? 380 : 320)
                        .overlay(LinearGradient(colors: [.clear, Theme.background.opacity(0.4), Theme.background],
                                                startPoint: .top, endPoint: .bottom))
                    HStack(alignment: .bottom) {
                        Text(artist.name).font(.largeTitle.bold()).lineLimit(2).shadow(radius: 8)
                        Spacer()
                        Button {
                            Haptics.tap()
                            player.play(songs, from: nil, context: .artist, name: artist.name, shuffle: true)
                        } label: {
                            Image(systemName: "play.fill").font(.title2).frame(width: 52, height: 52)
                        }
                        .buttonStyle(.glassProminent)
                        .buttonBorderShape(.circle)
                        .accessibilityLabel("Shuffle \(artist.name)")
                    }
                    .padding(20)
                }

                VStack(alignment: .leading, spacing: 8) {
                    Text("Songs").font(.title2.bold()).padding(.horizontal, 20)
                    LazyVStack(spacing: 0) {
                        ForEach(Array(songs.prefix(5).enumerated()), id: \.element.id) { i, s in
                            Button { player.play(songs, from: i, context: .artist, name: artist.name) } label: {
                                SongRow(song: s, subtitle: s.album)
                            }
                            .buttonStyle(.plain)
                            .contextMenu { SongMenuItems(song: s) } preview: { SongPreview(song: s) }
                            .padding(.horizontal, 20).padding(.vertical, 6)
                        }
                    }
                }

                VStack(alignment: .leading, spacing: 12) {
                    Text("Albums").font(.title2.bold()).padding(.horizontal, 20)
                    Shelf(items: artist.albums) { album in
                        AlbumCard(album: album, width: m.shelf, subtitle: album.year.map(String.init) ?? "")
                    }
                }

                let genres = Array(Set(artist.albums.compactMap(\.genre))).sorted()
                if !genres.isEmpty {
                    VStack(alignment: .leading, spacing: 4) {
                        Text("About").font(.title2.bold())
                        Text("\(artist.albums.count) albums · \(artist.songCount) songs · \(genres.prefix(3).joined(separator: ", "))")
                            .foregroundStyle(.secondary)
                    }
                    .padding(.horizontal, 20)
                }
            }
            .padding(.bottom, 24)
        }
        .ignoresSafeArea(edges: .top)
        .background(Theme.background)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Menu { AlbumMenuItems(songs: songs, context: .artist, name: artist.name) } label: { Image(systemName: "ellipsis") }
            }
        }
    }
}

// MARK: - Playlists

struct PlaylistsView: View {
    @Environment(LibraryStore.self) private var library
    @State private var newName = ""
    @State private var asking = false

    var body: some View {
        List {
            Button { asking = true } label: {
                HStack(spacing: 14) {
                    Image(systemName: "plus")
                        .font(.title2)
                        .foregroundStyle(Theme.accent)
                        .frame(width: 56, height: 56)
                        .background(Theme.raised, in: .rect(cornerRadius: 8))
                    Text("New Playlist…").foregroundStyle(Theme.accent)
                }
            }
            .listRowBackground(Color.clear)
            ForEach(library.playlists) { pl in
                NavigationLink(value: Route.playlist(pl.id)) {
                    PlaylistRow(playlist: pl)
                }
                .listRowBackground(Color.clear)
                .contextMenu {
                    AlbumMenuItems(songs: library.songs(of: pl), context: .playlist, name: pl.name)
                }
            }
            if !library.applePlaylists.isEmpty {
                Section("Apple Music") {
                    ForEach(library.applePlaylists) { pl in
                        NavigationLink(value: Route.applePlaylist(pl.id)) {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(pl.name).lineLimit(1)
                                Text("\(pl.tracks.count) songs").font(.caption).foregroundStyle(.secondary)
                            }
                        }
                        .listRowBackground(Color.clear)
                    }
                }
            }
        }
        .listStyle(.plain)
        .scrollContentBackground(.hidden)
        .background(AppBackground())
        .navigationTitle("Playlists")
        .refreshable { await library.reloadPlaylists() }
        .alert("New Playlist", isPresented: $asking) {
            TextField("Name", text: $newName)
            Button("Cancel", role: .cancel) { newName = "" }
            Button("Create") {
                let name = newName.trimmingCharacters(in: .whitespaces)
                newName = ""
                guard !name.isEmpty else { return }
                Task { await library.createPlaylist(named: name) }
            }
        }
    }
}

struct PlaylistRow: View {
    let playlist: Playlist
    @Environment(LibraryStore.self) private var library

    var body: some View {
        let songs = library.songs(of: playlist)
        HStack(spacing: 14) {
            PlaylistCover(playlist: playlist).frame(width: 56, height: 56)
            VStack(alignment: .leading, spacing: 2) {
                Text(playlist.name).lineLimit(1)
                Text("\(songs.count) songs\(playlist.ownerName.map { " · \($0)" } ?? "")").font(.caption).foregroundStyle(.secondary).lineLimit(1)
            }
        }
    }
}

struct PlaylistCover: View {
    let playlist: Playlist
    var cornerRadius: CGFloat = 8
    @Environment(LibraryStore.self) private var library

    var body: some View {
        let songs = library.songs(of: playlist)
        let paths = Array((NSOrderedSet(array: songs.compactMap(\.artworkPath)).array as? [String] ?? []).prefix(4))
        CollageView(paths: paths, name: playlist.name, cornerRadius: cornerRadius)
    }
}

struct PlaylistDetailView: View {
    let playlistID: String
    @Environment(LibraryStore.self) private var library
    @Environment(DownloadStore.self) private var downloads
    @Environment(\.horizontalSizeClass) private var sizeClass
    @Environment(\.dismiss) private var dismiss
    @State private var renaming = false
    @State private var newName = ""
    @State private var confirmDelete = false
    @State private var editMode: EditMode = .inactive

    var body: some View {
        if let pl = library.playlist(id: playlistID) {
            content(pl)
        } else {
            EmptyState(title: "Playlist not found", systemImage: "music.note.list")
        }
    }

    private func content(_ pl: Playlist) -> some View {
        let songs = library.songs(of: pl)
        return List {
            VStack(spacing: 14) {
                PlaylistCover(playlist: pl, cornerRadius: 12)
                    .frame(width: sizeClass == .regular ? 300 : 250)
                    .shadow(color: .black.opacity(0.45), radius: 20, y: 10)
                VStack(spacing: 4) {
                    Text(pl.name).font(.title2.bold()).multilineTextAlignment(.center)
                    if let owner = pl.ownerName { Text(owner).font(.title3).foregroundStyle(Theme.accent) }
                }
                PlayShuffleButtons(songs: songs, context: .playlist, name: pl.name).frame(maxWidth: 420)
            }
            .frame(maxWidth: .infinity)
            .listRowBackground(Color.clear)
            .listRowSeparator(.hidden)

            if editMode.isEditing {
                ForEach(songs) { s in
                    SongRow(song: s).listRowBackground(Color.clear)
                }
                .onMove { from, to in
                    var ids = songs.map(\.id)
                    ids.move(fromOffsets: from, toOffset: to)
                    Task { await library.reorder(pl, visibleOrder: ids) }
                }
                .onDelete { offsets in
                    let gone = offsets.map { songs[$0] }
                    Task { await library.remove(gone, from: pl) }
                }
            } else {
                SongList(songs: songs, context: .playlist, name: pl.name, playlist: pl)
            }

            Text(Format.songsAndLength(songs))
                .font(.footnote).foregroundStyle(.secondary)
                .listRowBackground(Color.clear).listRowSeparator(.hidden)
        }
        .listStyle(.plain)
        .scrollContentBackground(.hidden)
        .background(AppBackground())
        .environment(\.editMode, $editMode)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItemGroup(placement: .topBarTrailing) {
                Button(editMode.isEditing ? "Done" : "Edit") {
                    withAnimation { editMode = editMode.isEditing ? .inactive : .active }
                }
                Menu {
                    AlbumMenuItems(songs: songs, context: .playlist, name: pl.name)
                    Section {
                        Button { newName = pl.name; renaming = true } label: { Label("Rename", systemImage: "pencil") }
                        Button(role: .destructive) { confirmDelete = true } label: { Label("Delete Playlist", systemImage: "trash") }
                    }
                } label: { Image(systemName: "ellipsis") }
            }
        }
        .alert("Rename Playlist", isPresented: $renaming) {
            TextField("Name", text: $newName)
            Button("Cancel", role: .cancel) {}
            Button("Save") {
                let name = newName.trimmingCharacters(in: .whitespaces)
                guard !name.isEmpty else { return }
                Task { await library.rename(pl, to: name) }
            }
        }
        .confirmationDialog("Delete “\(pl.name)”? Its songs stay in the library.", isPresented: $confirmDelete, titleVisibility: .visible) {
            Button("Delete Playlist", role: .destructive) {
                Task {
                    await library.delete(pl)
                    dismiss()
                }
            }
        }
    }
}

/// Add to a Playlist: the playlists, a new one first; a song already in a playlist is never added twice.
struct AddToPlaylistSheet: View {
    let songs: [Song]
    @Environment(LibraryStore.self) private var library
    @Environment(\.dismiss) private var dismiss
    @State private var newName = ""
    @State private var asking = false

    var body: some View {
        NavigationStack {
            List {
                Button { asking = true } label: {
                    Label("New Playlist…", systemImage: "plus").foregroundStyle(Theme.accent)
                }
                ForEach(library.playlists) { pl in
                    Button {
                        Task {
                            await library.add(songs, to: pl)
                            dismiss()
                        }
                    } label: {
                        PlaylistRow(playlist: pl)
                    }
                    .buttonStyle(.plain)
                }
            }
            .navigationTitle(songs.count == 1 ? "Add “\(songs[0].title)”" : "Add \(songs.count) Songs")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button { dismiss() } label: { Image(systemName: "xmark") }.accessibilityLabel("Close")
                }
            }
            .alert("New Playlist", isPresented: $asking) {
                TextField("Name", text: $newName)
                Button("Cancel", role: .cancel) {}
                Button("Create") {
                    let name = newName.trimmingCharacters(in: .whitespaces)
                    guard !name.isEmpty else { return }
                    Task {
                        await library.createPlaylist(named: name, with: songs)
                        dismiss()
                    }
                }
            }
        }
        .presentationDetents([.medium, .large])
    }
}

// MARK: - Requests

struct RequestsView: View {
    @State private var requests: [MusicRequest] = []
    @State private var error: String?
    @State private var loading = true

    var body: some View {
        List {
            ForEach(requests) { r in
                HStack(spacing: 12) {
                    Image(systemName: icon(r.status))
                        .foregroundStyle(color(r.status))
                        .font(.title3)
                        .frame(width: 28)
                        .symbolEffect(.pulse, isActive: r.status == "searching" || r.status == "downloading")
                    VStack(alignment: .leading, spacing: 2) {
                        Text(r.name).lineLimit(2)
                        Text([r.kind.capitalized, r.title != nil || r.album != nil ? r.artist : nil, r.status.replacingOccurrences(of: "-", with: " ")]
                            .compactMap { $0 }.joined(separator: " · "))
                            .font(.caption).foregroundStyle(.secondary)
                        if let e = r.error, !e.isEmpty, r.status == "failed" || r.status == "not-found" {
                            Text(e).font(.caption2).foregroundStyle(Theme.danger.opacity(0.85)).lineLimit(2)
                        }
                    }
                }
                .listRowBackground(Color.clear)
                .swipeActions {
                    if r.status == "queued" || r.status == "waiting" {
                        Button(role: .destructive) { Task { await cancel(r) } } label: { Label("Cancel", systemImage: "xmark") }
                    }
                }
            }
        }
        .listStyle(.plain)
        .scrollContentBackground(.hidden)
        .background(AppBackground())
        .navigationTitle("Requests")
        .overlay {
            if loading && requests.isEmpty { ProgressView() }
            else if let error, requests.isEmpty { EmptyState(title: "Requests unavailable", systemImage: "wifi.slash", message: error) }
            else if requests.isEmpty { EmptyState(title: "No Requests", systemImage: "icloud.and.arrow.down", message: "Albums and songs you ask for show here.") }
        }
        .refreshable { await load() }
        .task { await load() }
    }

    private func load() async {
        struct Page: Decodable { var requests: [MusicRequest] }
        do {
            requests = try await API.shared.get(Page.self, "/api/v1/requests?limit=100&offset=0").requests
            error = nil
        } catch {
            self.error = error.localizedDescription
        }
        loading = false
    }

    private func cancel(_ r: MusicRequest) async {
        _ = try? await API.shared.data("/api/v1/requests/\(r.id)", method: "DELETE")
        await load()
    }

    private func icon(_ s: String) -> String {
        switch s {
        case "done", "completed", "imported": return "checkmark.circle.fill"
        case "failed", "not-found": return "exclamationmark.circle.fill"
        case "cancelled": return "xmark.circle"
        case "downloading", "searching": return "arrow.down.circle"
        default: return "clock"
        }
    }

    private func color(_ s: String) -> Color {
        switch s {
        case "done", "completed", "imported": return Theme.ok
        case "failed", "not-found": return Theme.danger
        case "cancelled": return .secondary
        default: return Theme.accent
        }
    }
}
