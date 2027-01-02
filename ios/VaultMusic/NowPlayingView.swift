import SwiftUI
import AVKit
import MediaPlayer

/// Now Playing, full screen (Apple Music's): the art over a moving mesh of its own colours, the scrubber, the
/// controls, the system volume and AirPlay; the lyrics (synced, a tap seeks) and the queue replace the art. On iPad,
/// the lyrics and the queue open beside the art.
struct NowPlayingView: View {
    enum Mode { case art, lyrics, queue }

    @Environment(Player.self) private var player
    @Environment(LibraryStore.self) private var library
    @Environment(Router.self) private var router
    @Environment(\.dismiss) private var dismiss
    @Environment(\.horizontalSizeClass) private var sizeClass
    @State private var mode: Mode = .art
    @State private var lyrics: [LyricsLine] = []
    @State private var lyricsLoading = false
    @State private var credits: Credits?

    var body: some View {
        ZStack {
            NowPlayingBackground(colors: player.palette, animating: player.isPlaying)
            if let song = player.current {
                if sizeClass == .regular {
                    regularLayout(song)
                } else {
                    compactLayout(song)
                }
            } else {
                EmptyState(title: String(localized: "Not Playing"), systemImage: "music.note")
            }
        }
        .preferredColorScheme(.dark)
        .statusBarHidden(false)
        .task(id: player.current?.id) { await loadLyrics() }
    }

    // MARK: - iPhone

    private func compactLayout(_ song: Song) -> some View {
        VStack(spacing: 0) {
            grabber
            if mode == .art {
                Spacer(minLength: 12)
                bigArtwork(song)
                Spacer(minLength: 20)
                titleRow(song)
            } else {
                smallHeader(song).padding(.top, 8)
                Group {
                    if mode == .lyrics {
                        LyricsView(lines: lyrics, loading: lyricsLoading, instrumental: song.instrumental, credits: credits)
                    } else {
                        QueueView()
                    }
                }
                .frame(maxHeight: .infinity)
                .mask(LinearGradient(stops: [.init(color: .clear, location: 0), .init(color: .black, location: 0.06),
                                             .init(color: .black, location: 0.9), .init(color: .clear, location: 1)],
                                     startPoint: .top, endPoint: .bottom))
            }
            ScrubberView().padding(.top, 18)
            TransportControls().padding(.vertical, 14)
            VolumeRow()
            bottomBar.padding(.top, 14).padding(.bottom, 4)
        }
        .padding(.horizontal, 28)
        .animation(.spring(response: 0.45, dampingFraction: 0.86), value: mode)
    }

    // MARK: - iPad

    private func regularLayout(_ song: Song) -> some View {
        HStack(spacing: 48) {
            VStack(spacing: 0) {
                grabber
                Spacer(minLength: 12)
                bigArtwork(song).frame(maxWidth: 480)
                Spacer(minLength: 24)
                titleRow(song)
                ScrubberView().padding(.top, 18)
                TransportControls().padding(.vertical, 16)
                VolumeRow()
                bottomBar.padding(.top, 16).padding(.bottom, 12)
            }
            .frame(maxWidth: 520)
            if mode != .art {
                Group {
                    if mode == .lyrics {
                        LyricsView(lines: lyrics, loading: lyricsLoading, instrumental: song.instrumental, credits: credits)
                    } else {
                        QueueView()
                    }
                }
                .frame(maxWidth: 560, maxHeight: .infinity)
                .transition(.move(edge: .trailing).combined(with: .opacity))
            }
        }
        .padding(.horizontal, 48)
        .animation(.spring(response: 0.5, dampingFraction: 0.88), value: mode)
    }

    // MARK: - Pieces

    private var grabber: some View {
        Button { dismiss() } label: {
            Capsule().fill(.white.opacity(0.4)).frame(width: 40, height: 5)
                .frame(maxWidth: .infinity).padding(.vertical, 10)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Close Now Playing")
    }

    private func bigArtwork(_ song: Song) -> some View {
        Group {
            if let img = player.artwork {
                Image(uiImage: img).resizable().scaledToFill()
            } else {
                AbstractCover(name: song.album)
            }
        }
        .aspectRatio(1, contentMode: .fit)
        .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
        .shadow(color: .black.opacity(0.45), radius: player.isPlaying ? 30 : 14, y: player.isPlaying ? 18 : 8)
        // Apple Music shrinks the art while paused
        .scaleEffect(player.isPlaying ? 1 : 0.82)
        .animation(.spring(response: 0.55, dampingFraction: 0.72), value: player.isPlaying)
        .gesture(DragGesture(minimumDistance: 30).onEnded { v in
            if v.translation.width < -60 { player.next() } else if v.translation.width > 60 { player.previous() }
            else if v.translation.height > 80 { dismiss() }
        })
        .accessibilityLabel("Artwork for \(song.album.shownName)")
    }

    private func titleRow(_ song: Song) -> some View {
        HStack(alignment: .center, spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text(song.title)
                    .font(.title3.bold())
                    .lineLimit(1)
                Button { goToArtist(song) } label: {
                    Text(song.artist.shownName).font(.title3).foregroundStyle(.white.opacity(0.65)).lineLimit(1)
                }
                .buttonStyle(.plain)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            favoriteButton(song)
            moreMenu(song)
        }
    }

    private func smallHeader(_ song: Song) -> some View {
        HStack(spacing: 12) {
            Group {
                if let img = player.artwork { Image(uiImage: img).resizable().scaledToFill() } else { AbstractCover(name: song.album) }
            }
            .frame(width: 60, height: 60)
            .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
            .onTapGesture { mode = .art }
            VStack(alignment: .leading, spacing: 2) {
                Text(song.title).font(.headline).lineLimit(1)
                Text(song.artist.shownName).font(.subheadline).foregroundStyle(.white.opacity(0.65)).lineLimit(1)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            favoriteButton(song)
            moreMenu(song)
        }
    }

    private func favoriteButton(_ song: Song) -> some View {
        let fav = library.isFavorite(song)
        return Button {
            Task { await library.toggleFavorite(song) }
        } label: {
            Image(systemName: fav ? "star.fill" : "star")
                .font(.body.weight(.semibold))
                .foregroundStyle(fav ? Theme.gold : .white)
                .contentTransition(.symbolEffect(.replace))
                .frame(width: 34, height: 34)
        }
        .buttonStyle(.glass)
        .buttonBorderShape(.circle)
        .sensoryFeedback(.selection, trigger: fav)
        .accessibilityLabel(fav ? "Undo Favorite" : "Favorite")
    }

    private func moreMenu(_ song: Song) -> some View {
        Menu {
            SongMenuItems(song: song, inNowPlaying: true)
        } label: {
            Image(systemName: "ellipsis")
                .font(.body.weight(.semibold))
                .frame(width: 34, height: 34)
        }
        .buttonStyle(.glass)
        .buttonBorderShape(.circle)
        .accessibilityLabel("More")
    }

    private var bottomBar: some View {
        HStack {
            Button {
                mode = mode == .lyrics ? .art : .lyrics
            } label: {
                Image(systemName: mode == .lyrics ? "quote.bubble.fill" : "quote.bubble")
                    .font(.title3)
                    .foregroundStyle(mode == .lyrics ? Theme.accentLight : .white.opacity(lyrics.isEmpty && !lyricsLoading ? 0.35 : 0.8))
                    .frame(width: 44, height: 44)
            }
            .accessibilityLabel("Lyrics")
            Spacer()
            RoutePicker().frame(width: 44, height: 44).accessibilityLabel("AirPlay")
            Spacer()
            Button {
                mode = mode == .queue ? .art : .queue
            } label: {
                Image(systemName: "list.bullet")
                    .font(.title3)
                    .foregroundStyle(mode == .queue ? Theme.accentLight : .white.opacity(0.8))
                    .frame(width: 44, height: 44)
            }
            .accessibilityLabel("Playing Next")
        }
        .buttonStyle(.plain)
        .padding(.horizontal, 16)
    }

    private func goToArtist(_ song: Song) {
        router.go(library.artistRoute(library.artist(named: song.displayAlbumArtist)?.name ?? song.artist))
    }

    private func loadLyrics() async {
        guard let song = player.current else { lyrics = []; return }
        lyrics = []
        credits = nil
        lyricsLoading = true
        var lines: [LyricsLine] = []
        if !song.instrumental { lines = await API.shared.lyrics(for: song) }
        guard player.current?.id == song.id else { return }
        lyrics = lines
        lyricsLoading = false
        credits = await API.shared.credits(for: song)
    }
}

// MARK: - The background

/// A slow mesh of the art's colours (iOS 18's MeshGradient), still while paused.
struct NowPlayingBackground: View {
    var colors: [Color]
    var animating: Bool

    var body: some View {
        let c = colors.count >= 5 ? colors : [Theme.accentDeep.opacity(0.7), Theme.raised, Theme.surface, Theme.accent.opacity(0.4), Theme.background]
        TimelineView(.animation(minimumInterval: 1.0 / 24, paused: !animating)) { ctx in
            let t = ctx.date.timeIntervalSinceReferenceDate / 6
            let a = Float(sin(t)), b = Float(cos(t * 0.8)), d = Float(sin(t * 1.3))
            let e = Float(cos(t)), f = Float(sin(t * 0.7)), g = Float(cos(t * 1.1))
            let points: [SIMD2<Float>] = [
                SIMD2(0, 0), SIMD2(0.5 + 0.12 * a, 0), SIMD2(1, 0),
                SIMD2(0, 0.5 + 0.1 * b), SIMD2(0.5 + 0.15 * d, 0.5 + 0.12 * e), SIMD2(1, 0.5 + 0.1 * f),
                SIMD2(0, 1), SIMD2(0.5 + 0.12 * g, 1), SIMD2(1, 1),
            ]
            let mesh: [Color] = [c[0], c[4], c[1], c[4], c[0], c[4], c[2], c[4], c[3]]
            MeshGradient(width: 3, height: 3, points: points, colors: mesh)
        }
        .overlay(Color.black.opacity(0.28))
        .ignoresSafeArea()
        .animation(.easeInOut(duration: 0.8), value: colors.count)
    }
}

// MARK: - The scrubber

struct ScrubberView: View {
    @Environment(Player.self) private var player
    @State private var dragging: Double?

    var body: some View {
        let duration = max(player.duration, 1)
        let time = dragging ?? player.currentTime
        VStack(spacing: 6) {
            GeometryReader { g in
                let p = CGFloat(min(max(time / duration, 0), 1))
                ZStack(alignment: .leading) {
                    Capsule().fill(.white.opacity(0.22))
                    Capsule().fill(.white.opacity(dragging == nil ? 0.75 : 1)).frame(width: g.size.width * p)
                }
                .frame(height: dragging == nil ? 7 : 12)
                .frame(maxHeight: .infinity)
                .contentShape(Rectangle())
                .gesture(DragGesture(minimumDistance: 0)
                    .onChanged { v in
                        let x = min(max(v.location.x / g.size.width, 0), 1)
                        if dragging == nil { Haptics.soft() }
                        dragging = Double(x) * duration
                        player.scrubbing = dragging
                    }
                    .onEnded { _ in
                        if let d = dragging { player.seek(to: d) }
                        dragging = nil
                        player.scrubbing = nil
                    })
                .animation(.spring(response: 0.3, dampingFraction: 0.8), value: dragging == nil)
            }
            .frame(height: 22)
            HStack {
                Text(Format.time(time))
                Spacer()
                if let q = player.current?.codec?.uppercased(), !q.isEmpty {
                    Text(["FLAC", "ALAC", "WAV"].contains(q) ? String(localized: "Lossless") : q)
                        .font(.caption2.weight(.semibold))
                        .padding(.horizontal, 6).padding(.vertical, 2)
                        .background(Color.white.opacity(0.12), in: .capsule)
                }
                Spacer()
                Text("-" + Format.time(max(0, duration - time)))
            }
            .font(.caption.monospacedDigit().weight(.medium))
            .foregroundStyle(.white.opacity(0.6))
        }
        .accessibilityElement()
        .accessibilityLabel("Position")
        .accessibilityValue("\(Format.time(time)) of \(Format.time(duration))")
        .accessibilityAdjustableAction { dir in
            player.skip(by: dir == .increment ? 15 : -15)
        }
    }
}

// MARK: - The controls

struct TransportControls: View {
    @Environment(Player.self) private var player

    var body: some View {
        HStack {
            Spacer()
            Button { player.previous() } label: {
                Image(systemName: "backward.fill").font(.system(size: 34))
            }
            .accessibilityLabel("Previous")
            Spacer()
            Button { player.togglePlay() } label: {
                ZStack {
                    if player.isBuffering && player.isPlaying {
                        ProgressView().controlSize(.large).tint(.white)
                    } else {
                        Image(systemName: player.isPlaying ? "pause.fill" : "play.fill")
                            .font(.system(size: 50))
                            .contentTransition(.symbolEffect(.replace.downUp))
                    }
                }
                .frame(width: 72, height: 72)
            }
            .accessibilityLabel(player.isPlaying ? "Pause" : "Play")
            Spacer()
            Button { player.next() } label: {
                Image(systemName: "forward.fill").font(.system(size: 34))
            }
            .disabled(!player.hasNext)
            .accessibilityLabel("Next")
            Spacer()
        }
        .buttonStyle(PressableStyle())
        .foregroundStyle(.white)
        .sensoryFeedback(.impact(weight: .light), trigger: player.isPlaying)
    }
}

/// The controls shrink a little under the finger, as Apple Music's do.
struct PressableStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .scaleEffect(configuration.isPressed ? 0.86 : 1)
            .opacity(configuration.isPressed ? 0.7 : 1)
            .animation(.spring(response: 0.25, dampingFraction: 0.6), value: configuration.isPressed)
    }
}

struct VolumeRow: View {
    var body: some View {
        HStack(spacing: 12) {
            Image(systemName: "speaker.fill").font(.caption)
            SystemVolume().frame(height: 34)
            Image(systemName: "speaker.wave.3.fill").font(.caption)
        }
        .foregroundStyle(.white.opacity(0.6))
    }
}

/// The phone's own volume (MPVolumeView: the hardware buttons move it too).
struct SystemVolume: UIViewRepresentable {
    func makeUIView(context: Context) -> MPVolumeView {
        let v = MPVolumeView(frame: .zero)
        v.tintColor = .white
        v.setVolumeThumbImage(Self.thumb, for: .normal)
        for sub in v.subviews {
            if let slider = sub as? UISlider {
                slider.minimumTrackTintColor = .white
                slider.maximumTrackTintColor = UIColor.white.withAlphaComponent(0.22)
            }
        }
        return v
    }

    func updateUIView(_ uiView: MPVolumeView, context: Context) {}

    private static let thumb: UIImage = {
        let size = CGSize(width: 14, height: 14)
        return UIGraphicsImageRenderer(size: size).image { ctx in
            UIColor.white.setFill()
            ctx.cgContext.fillEllipse(in: CGRect(origin: .zero, size: size))
        }
    }()
}

/// AirPlay (and Bluetooth, the HomePods) picker.
struct RoutePicker: UIViewRepresentable {
    func makeUIView(context: Context) -> AVRoutePickerView {
        let v = AVRoutePickerView()
        v.tintColor = UIColor.white.withAlphaComponent(0.8)
        v.activeTintColor = UIColor(Theme.accentLight)
        v.prioritizesVideoDevices = false
        return v
    }

    func updateUIView(_ uiView: AVRoutePickerView, context: Context) {}
}

// MARK: - Lyrics

/// The lyrics: the sung line lit and filled as it goes, the others dimmer and blurred with their distance; the list
/// follows the song unless you scroll it yourself; a tap on a line seeks there. The credits end the list.
struct LyricsView: View {
    let lines: [LyricsLine]
    let loading: Bool
    let instrumental: Bool
    let credits: Credits?
    @Environment(Player.self) private var player
    @State private var userScrolledAt: Date = .distantPast

    private var synced: Bool { lines.contains { $0.time != nil } }

    private func activeIndex(at t: Double) -> Int? {
        guard synced else { return nil }
        let lead = t + 0.1
        var found: Int?
        for (i, l) in lines.enumerated() {
            if let lt = l.time, lt <= lead { found = i } else if l.time != nil { break }
        }
        return found
    }

    var body: some View {
        if loading {
            ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
        } else if lines.isEmpty {
            VStack(spacing: 10) {
                Image(systemName: instrumental ? "pianokeys" : "quote.bubble").font(.largeTitle)
                Text(instrumental ? "Instrumental" : "No lyrics for this song").font(.title3.bold())
            }
            .foregroundStyle(.white.opacity(0.6))
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        } else {
            let t = player.scrubbing ?? player.currentTime
            let active = activeIndex(at: t)
            ScrollViewReader { proxy in
                ScrollView(showsIndicators: false) {
                    LazyVStack(alignment: .leading, spacing: 26) {
                        ForEach(lines) { line in
                            lineView(line, active: active, t: t)
                                .id(line.id)
                                .onTapGesture {
                                    if let time = line.time {
                                        Haptics.tap()
                                        player.seek(to: time)
                                        userScrolledAt = .distantPast
                                    }
                                }
                        }
                        if let credits, !credits.sections.isEmpty { CreditsBlock(credits: credits).padding(.top, 30) }
                    }
                    .padding(.vertical, 120)
                }
                .onScrollPhaseChange { _, phase in
                    if phase == .interacting { userScrolledAt = Date() }
                }
                .onChange(of: active) { _, idx in
                    guard let idx, Date().timeIntervalSince(userScrolledAt) > 4 else { return }
                    withAnimation(.spring(response: 0.7, dampingFraction: 0.9)) {
                        proxy.scrollTo(lines[idx].id, anchor: UnitPoint(x: 0, y: 0.32))
                    }
                }
                .onAppear {
                    if let active { proxy.scrollTo(lines[active].id, anchor: UnitPoint(x: 0, y: 0.32)) }
                }
            }
        }
    }

    @ViewBuilder
    private func lineView(_ line: LyricsLine, active: Int?, t: Double) -> some View {
        let text = line.text.isEmpty ? "♪" : line.text
        if !synced {
            Text(text).font(.system(size: 24, weight: .bold)).foregroundStyle(.white.opacity(0.85))
        } else {
            let isActive = line.id == active
            let distance = active.map { abs(line.id - $0) } ?? 3
            let fill = isActive ? progress(of: line, at: t) : (active.map { line.id < $0 } ?? false ? 1 : 0)
            Text(text)
                .font(.system(size: 30, weight: .heavy))
                .foregroundStyle(LinearGradient(stops: [
                    .init(color: .white, location: 0),
                    .init(color: .white, location: fill),
                    .init(color: .white.opacity(0.32), location: min(1, fill + 0.04)),
                    .init(color: .white.opacity(0.32), location: 1),
                ], startPoint: .leading, endPoint: .trailing))
                .opacity(isActive ? 1 : max(0.35, 1 - Double(distance) * 0.18))
                .blur(radius: isActive ? 0 : min(3, Double(distance) * 0.7))
                .scaleEffect(isActive ? 1.0 : 0.96, anchor: .leading)
                .animation(.spring(response: 0.5, dampingFraction: 0.85), value: isActive)
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityAddTraits(isActive ? .isSelected : [])
        }
    }

    /// How far into its line the song is: up to the next line's start (LRC gives no line ends).
    private func progress(of line: LyricsLine, at t: Double) -> Double {
        guard let start = line.time else { return 1 }
        let next = lines.first { ($0.time ?? 0) > start }?.time ?? (start + 5)
        let len = max(0.8, min(next - start, 8))
        return min(max((t + 0.1 - start) / len, 0), 1)
    }
}

struct CreditsBlock: View {
    let credits: Credits
    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text("Credits").font(.title3.bold())
            ForEach(credits.sections) { s in
                VStack(alignment: .leading, spacing: 2) {
                    Text(ServerText.role(s.role)).font(.caption.weight(.semibold)).foregroundStyle(.white.opacity(0.5))
                    Text(s.people.map(\.name).joined(separator: ", ")).font(.subheadline)
                }
            }
            let foot = [credits.year.map { "℗ \($0)" }, credits.label, credits.copyright.map { "© \($0.replacingOccurrences(of: "©", with: "").trimmingCharacters(in: .whitespaces))" }]
                .compactMap { $0 }.joined(separator: " · ")
            if !foot.isEmpty { Text(foot).font(.caption).foregroundStyle(.white.opacity(0.5)) }
            Text("With the help of MusicBrainz & LRCLIB").font(.caption2).foregroundStyle(.white.opacity(0.4))
        }
        .foregroundStyle(.white.opacity(0.85))
    }
}

// MARK: - Playing Next

struct QueueView: View {
    @Environment(Player.self) private var player

    var body: some View {
        List {
            HStack {
                Text("Playing Next").font(.headline)
                Spacer()
                GlassEffectContainer(spacing: 8) {
                    HStack(spacing: 8) {
                        Button { player.toggleShuffle() } label: {
                            Image(systemName: "shuffle").frame(width: 30, height: 30)
                        }
                        .buttonStyle(.glass)
                        .tint(player.shuffle ? Theme.accent : nil)
                        .foregroundStyle(player.shuffle ? .white : .white.opacity(0.7))
                        .accessibilityLabel(player.shuffle ? "Shuffle on" : "Shuffle off")
                        Button { player.cycleRepeat() } label: {
                            Image(systemName: player.repeatMode == .one ? "repeat.1" : "repeat").frame(width: 30, height: 30)
                        }
                        .buttonStyle(.glass)
                        .tint(player.repeatMode != .off ? Theme.accent : nil)
                        .foregroundStyle(player.repeatMode != .off ? .white : .white.opacity(0.7))
                        .accessibilityLabel(player.repeatMode == .one ? "Repeat one" : player.repeatMode == .all ? "Repeat all" : "Repeat off")
                    }
                }
            }
            .listRowBackground(Color.clear)
            .listRowSeparator(.hidden)

            if !player.userQueue.isEmpty {
                Section {
                    ForEach(Array(player.userQueue.enumerated()), id: \.offset) { i, s in
                        queueRow(s).onTapGesture { player.jumpToQueued(i) }
                    }
                    .onMove { player.moveQueued(from: $0, to: $1) }
                    .onDelete { player.removeQueued(at: $0) }
                } header: {
                    HStack {
                        Text("Queue")
                        Spacer()
                        Button("Clear") { player.clearQueue() }.font(.subheadline)
                    }
                    .foregroundStyle(.white.opacity(0.6))
                }
            }

            let upcoming = player.upcomingFromList
            if !upcoming.isEmpty {
                Section {
                    ForEach(Array(upcoming.enumerated()), id: \.offset) { i, s in
                        queueRow(s).onTapGesture { player.jumpToUpcoming(i) }
                    }
                } header: {
                    Text(player.contextName.isEmpty ? "Continue Playing" : "Continue Playing from \(player.contextName.shownName)")
                        .foregroundStyle(.white.opacity(0.6))
                }
            }
            if upcoming.isEmpty && player.userQueue.isEmpty {
                Text("Nothing next. Add songs with Play Next or Play Last.")
                    .font(.subheadline).foregroundStyle(.white.opacity(0.5))
                    .listRowBackground(Color.clear)
            }
        }
        .listStyle(.plain)
        .scrollContentBackground(.hidden)
    }

    private func queueRow(_ s: Song) -> some View {
        HStack(spacing: 12) {
            ArtworkView(path: s.artworkPath, name: s.album, cornerRadius: 5).frame(width: 42, height: 42)
            VStack(alignment: .leading, spacing: 1) {
                Text(s.title).font(.subheadline.weight(.medium)).lineLimit(1)
                Text(s.artist.shownName).font(.caption).foregroundStyle(.white.opacity(0.6)).lineLimit(1)
            }
            Spacer()
        }
        .contentShape(Rectangle())
        .listRowBackground(Color.clear)
        .listRowSeparatorTint(.white.opacity(0.1))
    }
}
