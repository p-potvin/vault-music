import SwiftUI

// MARK: - Song rows

/// One song in a list: its art (or its track number in an album), title, artist, and the "…" menu. A song not in the
/// library is greyed out (Request in its menu); one fetched for you, not asked for, is greyed with its mark.
struct SongRow: View {
    let song: Song
    var number: Int? = nil
    var showArtwork = true
    var subtitle: String? = nil
    var playlist: Playlist? = nil
    @Environment(Player.self) private var player
    @Environment(DownloadStore.self) private var downloads

    private var isCurrent: Bool { player.current?.id == song.id && !song.missing }
    private var dimmed: Bool { song.missing || song.notMine != nil }

    var body: some View {
        HStack(spacing: 12) {
            if showArtwork {
                ArtworkView(path: song.artworkPath, name: song.album, cornerRadius: 6)
                    .frame(width: 48, height: 48)
                    .overlay {
                        if isCurrent { NowPlayingBars(playing: player.isPlaying).padding(12).background(Color.black.opacity(0.45), in: .rect(cornerRadius: 6)) }
                    }
            } else {
                ZStack {
                    if isCurrent {
                        NowPlayingBars(playing: player.isPlaying).frame(width: 16, height: 14)
                    } else {
                        Text(number.map(String.init) ?? "").font(.body.monospacedDigit()).foregroundStyle(.secondary)
                    }
                }
                .frame(width: 26)
            }

            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 5) {
                    Text(song.title)
                        .font(.body)
                        .foregroundStyle(isCurrent ? Theme.accent : .primary)
                        .lineLimit(1)
                    if let m = song.notMine {
                        Image(systemName: m.icon).font(.caption2).foregroundStyle(Theme.gold.opacity(0.8))
                            .accessibilityLabel(m.why)
                    }
                }
                if let sub = subtitle ?? (showArtwork ? song.artist : nil) {
                    Text(sub.shownName).font(.subheadline).foregroundStyle(.secondary).lineLimit(1)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)

            if let p = downloads.progress(song) {
                ProgressView(value: p).progressViewStyle(.circular).controlSize(.mini).tint(Theme.accent)
            } else if downloads.isSaved(song) {
                Image(systemName: "arrow.down.circle.fill").font(.caption).foregroundStyle(.secondary)
                    .accessibilityLabel("Downloaded")
            }
            if song.missing {
                Image(systemName: "icloud.and.arrow.down").font(.subheadline).foregroundStyle(Theme.accent)
            }

            Menu {
                SongMenuItems(song: song, playlist: playlist)
            } label: {
                Image(systemName: "ellipsis")
                    .font(.body.weight(.semibold))
                    .foregroundStyle(.secondary)
                    .frame(width: 32, height: 40)
                    .contentShape(Rectangle())
            }
            .accessibilityLabel("More")
        }
        .opacity(dimmed ? 0.5 : 1)
        .contentShape(Rectangle())
    }
}

/// Three little bars that dance while the song plays (Apple Music's playing indicator).
struct NowPlayingBars: View {
    var playing: Bool
    var body: some View {
        Image(systemName: "waveform")
            .resizable()
            .scaledToFit()
            .foregroundStyle(Theme.accent)
            .symbolEffect(.variableColor.iterative, isActive: playing)
    }
}

/// A list of songs that plays from the row tapped, with swipe actions (Play Next / Play Later, Download) and the
/// context menu with a preview.
struct SongList: View {
    let songs: [Song]
    let context: PlayContext
    var name: String = ""
    var numbered = false
    var playlist: Playlist? = nil
    var tapped: ((Song) -> Void)? = nil
    @Environment(Player.self) private var player
    @Environment(DownloadStore.self) private var downloads
    @Environment(LibraryStore.self) private var library

    var body: some View {
        ForEach(Array(songs.enumerated()), id: \.element.id) { i, song in
            Button {
                Haptics.tap()
                tapped?(song)
                if song.missing {
                    Task { await library.request(kind: "track", artist: song.artist, title: song.title, album: song.album) }
                } else {
                    player.play(songs, from: i, context: context, name: name)
                }
            } label: {
                SongRow(song: song, number: numbered ? (song.track ?? i + 1) : nil, showArtwork: !numbered, playlist: playlist)
            }
            .buttonStyle(.plain)
            .swipeActions(edge: .leading, allowsFullSwipe: true) {
                if !song.missing {
                    Button { player.playNext([song]) } label: { Label("Play Next", systemImage: "text.line.first.and.arrowtriangle.forward") }
                        .tint(Theme.accentDeep)
                    Button { player.playLater([song]) } label: { Label("Play Later", systemImage: "text.line.last.and.arrowtriangle.forward") }
                        .tint(.orange)
                }
            }
            .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                if let playlist {
                    Button(role: .destructive) {
                        Task { await library.remove([song], from: playlist) }
                    } label: { Label("Remove", systemImage: "minus.circle") }
                }
                if !song.missing {
                    if downloads.isSaved(song) {
                        Button { downloads.remove([song]) } label: { Label("Remove Download", systemImage: "trash") }.tint(.gray)
                    } else {
                        Button { downloads.download([song]) } label: { Label("Download", systemImage: "arrow.down.circle") }.tint(.blue)
                    }
                }
            }
            .contextMenu {
                SongMenuItems(song: song, playlist: playlist)
            } preview: {
                SongPreview(song: song)
            }
            .listRowBackground(Color.clear)
            .listRowInsets(EdgeInsets(top: 6, leading: 20, bottom: 6, trailing: 12))
        }
    }
}

struct SongPreview: View {
    let song: Song
    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            ArtworkView(path: song.artworkPath, name: song.album, cornerRadius: 10)
                .frame(width: 260, height: 260)
            VStack(alignment: .leading, spacing: 2) {
                Text(song.title).font(.headline).lineLimit(2)
                Text(song.artist.shownName).foregroundStyle(Theme.accent).lineLimit(1)
                Text([song.album.shownName, song.year.map(String.init)].compactMap { $0 }.joined(separator: " · "))
                    .font(.caption).foregroundStyle(.secondary).lineLimit(1)
            }
        }
        .padding(16)
        .frame(width: 292)
        .background(Theme.surface)
    }
}

// MARK: - The song menu (Apple Music's long-press menu)

struct SongMenuItems: View {
    let song: Song
    var playlist: Playlist? = nil
    var inNowPlaying = false
    @Environment(Player.self) private var player
    @Environment(LibraryStore.self) private var library
    @Environment(DownloadStore.self) private var downloads
    @Environment(Router.self) private var router

    var body: some View {
        if song.missing {
            Button { Task { await library.request(kind: "track", artist: song.artist, title: song.title, album: song.album.isEmpty ? nil : song.album) } } label: {
                Label("Request Song", systemImage: "icloud.and.arrow.down")
            }
            if !song.album.isEmpty {
                Button { Task { await library.request(kind: "album", artist: song.artist, album: song.album) } } label: {
                    Label("Request Album", systemImage: "square.stack.3d.down.forward")
                }
            }
        } else {
            if !inNowPlaying {
                Section {
                    Button { player.playNext([song]) } label: { Label("Play Next", systemImage: "text.line.first.and.arrowtriangle.forward") }
                    Button { player.playLater([song]) } label: { Label("Play Last", systemImage: "text.line.last.and.arrowtriangle.forward") }
                }
            }
            Section {
                Button { router.addToPlaylist = SongBatch(songs: [song]) } label: { Label("Add to a Playlist…", systemImage: "text.badge.plus") }
                if let playlist {
                    Button(role: .destructive) { Task { await library.remove([song], from: playlist) } } label: {
                        Label("Remove from Playlist", systemImage: "minus.circle")
                    }
                }
                Button { Task { await library.toggleFavorite(song) } } label: {
                    library.isFavorite(song)
                        ? Label("Undo Favorite", systemImage: "star.slash")
                        : Label("Favorite", systemImage: "star")
                }
                if downloads.isSaved(song) {
                    Button(role: .destructive) { downloads.remove([song]) } label: { Label("Remove Download", systemImage: "trash") }
                } else {
                    Button { downloads.download([song]) } label: { Label("Download", systemImage: "arrow.down.circle") }
                }
                if song.notMine != nil {
                    Button { Task { await library.keep([song]) } } label: { Label("Add to Library", systemImage: "plus") }
                }
            }
            Section {
                if library.album(of: song) != nil {
                    Button { router.go(.album(song.albumKey)) } label: { Label("Go to Album", systemImage: "square.stack") }
                }
                Button { router.go(library.artistRoute(library.artist(named: song.displayAlbumArtist)?.name ?? song.artist)) } label: {
                    Label("Go to Artist", systemImage: "music.microphone")
                }
                Button { router.songInfo = song } label: { Label("Song Info", systemImage: "info.circle") }
            }
        }
        Menu {
            Button { library.notForMe(song, target: "song") } label: { Label("This Song", systemImage: "music.note") }
            if !song.album.isEmpty {
                Button { library.notForMe(song, target: "album") } label: { Label("This Album", systemImage: "square.stack") }
            }
            Button { library.notForMe(song, target: "artist") } label: { Label("This Artist", systemImage: "music.microphone") }
        } label: {
            Label("Not for Me", systemImage: "hand.thumbsdown")
        }
    }
}

// MARK: - Albums

struct AlbumCard: View {
    let album: Album
    var width: CGFloat? = nil
    var subtitle: String? = nil
    @Environment(Router.self) private var router

    var body: some View {
        // a button and not a link: links that share a list row (a shelf in a list) all open at once
        Button { router.go(.album(album.id)) } label: {
            VStack(alignment: .leading, spacing: 6) {
                ArtworkView(path: album.artworkPath, fallbackPath: album.fallbackArtworkPath, name: album.title, cornerRadius: 10)
                VStack(alignment: .leading, spacing: 1) {
                    Text(album.title.shownName).font(.subheadline.weight(.medium)).lineLimit(1).foregroundStyle(.primary)
                    Text(subtitle ?? album.artist.shownName).font(.subheadline).foregroundStyle(.secondary).lineLimit(1)
                }
            }
            .frame(width: width)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .contextMenu { AlbumMenuItems(songs: album.songs, album: album) } preview: { AlbumPreview(album: album) }
    }
}

struct AlbumPreview: View {
    let album: Album
    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            ArtworkView(path: album.artworkPath, fallbackPath: album.fallbackArtworkPath, name: album.title, cornerRadius: 10)
                .frame(width: 260, height: 260)
            Text(album.title.shownName).font(.headline).lineLimit(2)
            Text(album.artist.shownName).foregroundStyle(Theme.accent).lineLimit(1)
            Text(Format.songsAndLength(album.songs)).font(.caption).foregroundStyle(.secondary)
        }
        .padding(16)
        .frame(width: 292)
        .background(Theme.surface)
    }
}

/// The menu for a group of songs: an album, an artist, a playlist (desktop tracks.js `showGroupMenu`).
struct AlbumMenuItems: View {
    let songs: [Song]
    var album: Album? = nil
    var context: PlayContext = .album
    var name: String = ""
    @Environment(Player.self) private var player
    @Environment(LibraryStore.self) private var library
    @Environment(DownloadStore.self) private var downloads
    @Environment(Router.self) private var router

    var body: some View {
        Section {
            Button { player.play(songs, context: context, name: name.isEmpty ? (album?.title ?? "") : name, shuffle: false) } label: { Label("Play", systemImage: "play") }
            Button { player.play(songs, from: nil, context: context, name: name.isEmpty ? (album?.title ?? "") : name, shuffle: true) } label: { Label("Shuffle", systemImage: "shuffle") }
            Button { player.playNext(songs) } label: { Label("Play Next", systemImage: "text.line.first.and.arrowtriangle.forward") }
            Button { player.playLater(songs) } label: { Label("Play Last", systemImage: "text.line.last.and.arrowtriangle.forward") }
        }
        Section {
            Button { router.addToPlaylist = SongBatch(songs: songs) } label: { Label("Add to a Playlist…", systemImage: "text.badge.plus") }
            if songs.allSatisfy({ downloads.isSaved($0) }) {
                Button(role: .destructive) { downloads.remove(songs) } label: { Label("Remove Download", systemImage: "trash") }
            } else {
                Button { downloads.download(songs) } label: { Label("Download", systemImage: "arrow.down.circle") }
            }
            let notMine = songs.filter { $0.notMine != nil }
            if !notMine.isEmpty {
                Button { Task { await library.keep(notMine) } } label: { Label(notMine.count == songs.count ? "Add to Library" : "Add \(notMine.count) Songs to Library", systemImage: "plus") }
            }
        }
        if let album, let first = album.songs.first {
            Section {
                Button { router.go(library.artistRoute(album.artist)) } label: { Label("Go to Artist", systemImage: "music.microphone") }
                Button { library.notForMe(first, target: "album") } label: { Label("Not for Me", systemImage: "hand.thumbsdown") }
            }
        }
    }
}

// MARK: - Headers and shelves

/// An album's or a playlist's two buttons: Shuffle, and what its songs need. Add to Library when some are on the server
/// and not the user's; then Request when some are not there at all (an album in one request, a playlist's songs one by
/// one, asked first); In Library when all are theirs.
struct ShuffleAddButtons: View {
    let songs: [Song]
    let context: PlayContext
    var name: String = ""
    var album: Album? = nil
    @Environment(Player.self) private var player
    @Environment(LibraryStore.self) private var library
    @State private var working = false
    @State private var confirming = false

    private enum Need { case add, request, requested, none }

    var body: some View {
        let others = songs.filter { $0.notMine != nil }
        let missing = songs.filter { $0.missing }
        let wanted = missing.filter { !library.isRequested($0) }
        let need: Need = !others.isEmpty ? .add : !wanted.isEmpty ? .request : !missing.isEmpty ? .requested : .none
        GlassEffectContainer(spacing: 12) {
            HStack(spacing: 12) {
                Button {
                    Haptics.tap()
                    player.play(songs, from: nil, context: context, name: name, shuffle: true)
                } label: {
                    face("Shuffle", "shuffle")
                }
                .disabled(songs.allSatisfy(\.missing))

                Button {
                    Haptics.tap()
                    switch need {
                    case .add: run { await library.keep(others) }
                    case .request:
                        if let album { run { await library.requestRest(of: album, missing: wanted) } }
                        else if wanted.count == 1 { run { await library.request(wanted) } }
                        else { confirming = true }
                    case .requested, .none: break
                    }
                } label: {
                    switch need {
                    case .add: face("Add to Library", "plus")
                    case .request: face("Request", "icloud.and.arrow.down")
                    case .requested: face("Requested", "clock")
                    case .none: face("In Library", "checkmark")
                    }
                }
                .disabled(songs.isEmpty || working || need == .none || need == .requested)
            }
            .font(.headline)
            .foregroundStyle(Theme.accent)
            .buttonStyle(.glass)
            .controlSize(.large)
        }
        .confirmationDialog("Request the \(wanted.count) songs that are not on the server?", isPresented: $confirming, titleVisibility: .visible) {
            Button("Request \(wanted.count) Songs") { run { await library.request(wanted) } }
        }
    }

    private func face(_ title: LocalizedStringKey, _ icon: String) -> some View {
        Label(title, systemImage: icon)
            .lineLimit(1)
            .minimumScaleFactor(0.75)
            .frame(maxWidth: .infinity)
            .padding(.vertical, 6)
    }

    private func run(_ work: @escaping () async -> Void) {
        working = true
        Task {
            await work()
            working = false
        }
    }
}

/// Download in the bar over an album or a playlist; filled once every song is on the phone, when it removes them.
struct DownloadButton: View {
    let songs: [Song]
    @Environment(DownloadStore.self) private var downloads

    var body: some View {
        let playable = songs.filter { !$0.missing }
        let saved = !playable.isEmpty && playable.allSatisfy { downloads.isSaved($0) }
        let busy = playable.contains { downloads.progress($0) != nil }
        Button {
            if saved { downloads.remove(playable) } else { downloads.download(playable) }
        } label: {
            Image(systemName: saved ? "arrow.down.circle.fill" : "arrow.down.circle")
                .symbolEffect(.pulse, isActive: busy)
        }
        .disabled(playable.isEmpty)
        .accessibilityLabel(saved ? "Remove Download" : busy ? "Downloading" : "Download")
    }
}

/// Play and Shuffle side by side, in glass (Songs, Favorite Songs, Downloaded).
struct PlayShuffleButtons: View {
    let songs: [Song]
    let context: PlayContext
    var name: String = ""
    @Environment(Player.self) private var player

    var body: some View {
        GlassEffectContainer(spacing: 12) {
            HStack(spacing: 12) {
                Button {
                    Haptics.tap()
                    player.play(songs, context: context, name: name, shuffle: false)
                } label: {
                    Label("Play", systemImage: "play.fill").frame(maxWidth: .infinity).padding(.vertical, 6)
                }
                Button {
                    Haptics.tap()
                    player.play(songs, from: nil, context: context, name: name, shuffle: true)
                } label: {
                    Label("Shuffle", systemImage: "shuffle").frame(maxWidth: .infinity).padding(.vertical, 6)
                }
            }
            .font(.headline)
            .foregroundStyle(Theme.accent)
            .buttonStyle(.glass)
            .controlSize(.large)
        }
        .disabled(songs.allSatisfy(\.missing))
    }
}

struct ShelfHeader: View {
    let title: String
    var subtitle: String? = nil
    var route: Route? = nil

    var body: some View {
        HStack(alignment: .firstTextBaseline) {
            VStack(alignment: .leading, spacing: 1) {
                if let route {
                    NavigationLink(value: route) {
                        HStack(spacing: 4) {
                            Text(title).font(.title2.bold()).foregroundStyle(.primary)
                            Image(systemName: "chevron.right").font(.headline.bold()).foregroundStyle(.secondary)
                        }
                    }
                    .buttonStyle(.plain)
                } else {
                    Text(title).font(.title2.bold())
                }
                if let subtitle { Text(subtitle).font(.subheadline).foregroundStyle(.secondary) }
            }
            Spacer()
        }
        .padding(.horizontal, 20)
        .accessibilityAddTraits(.isHeader)
    }
}

/// A row of cards that scrolls sideways and snaps on each card.
struct Shelf<Item: Identifiable, Card: View>: View {
    let items: [Item]
    var spacing: CGFloat = 14
    @ViewBuilder let card: (Item) -> Card

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            LazyHStack(alignment: .top, spacing: spacing) {
                ForEach(items) { card($0) }
            }
            .scrollTargetLayout()
        }
        .scrollTargetBehavior(.viewAligned)
        .contentMargins(.horizontal, 20, for: .scrollContent)
        .scrollClipDisabled()
    }
}

/// Card sizes for the device: two to three cards across a phone, more on an iPad.
struct CardMetrics {
    let sizeClass: UserInterfaceSizeClass?
    var shelf: CGFloat { sizeClass == .regular ? 190 : 156 }
    var largeShelf: CGFloat { sizeClass == .regular ? 280 : 236 }
    var gridMin: CGFloat { sizeClass == .regular ? 170 : 150 }
    var columns: [GridItem] { [GridItem(.adaptive(minimum: gridMin, maximum: 260), spacing: 16, alignment: .top)] }
}

/// The round account button at the top right of Home, New and Library (Apple Music's): opens Settings.
struct AccountButton: View {
    @Environment(Router.self) private var router
    @Environment(LibraryStore.self) private var library

    var body: some View {
        Button { router.showSettings = true } label: {
            ZStack(alignment: .bottomTrailing) {
                Image(systemName: "person.crop.circle.fill")
                    .font(.title2)
                    .symbolRenderingMode(.hierarchical)
                    .foregroundStyle(Theme.accent)
                if library.isOffline {
                    Circle().fill(Theme.gold).frame(width: 8, height: 8)
                }
            }
        }
        .accessibilityLabel("Settings and servers")
    }
}

/// When there is nothing to show (an empty list, the server away).
struct EmptyState: View {
    let title: String
    let systemImage: String
    var message: String? = nil

    var body: some View {
        ContentUnavailableView {
            Label(title, systemImage: systemImage)
        } description: {
            if let message { Text(message) }
        }
        .foregroundStyle(.secondary)
    }
}

/// The server away, the library from the phone's copy: a gold strip at the top of the library screens.
struct OfflineBanner: View {
    @Environment(LibraryStore.self) private var library
    @Environment(DownloadStore.self) private var downloads

    var body: some View {
        if case .offline(let why) = library.phase {
            HStack(spacing: 10) {
                Image(systemName: "wifi.exclamationmark").foregroundStyle(Theme.gold)
                VStack(alignment: .leading, spacing: 1) {
                    Text("\(library.server?.name ?? String(localized: "The server")) is out of reach").font(.subheadline.weight(.semibold))
                    Text(verbatim: "\(why). " + String(localized: "The \(downloads.saved.count) downloaded songs play.")).font(.caption).foregroundStyle(.secondary)
                }
                Spacer()
                Button("Retry") { Task { await library.reload() } }.buttonStyle(.glass).controlSize(.small)
            }
            .padding(12)
            .glassEffect(.regular.tint(Theme.gold.opacity(0.12)), in: .rect(cornerRadius: 16))
            .padding(.horizontal, 16)
        }
    }
}
