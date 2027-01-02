import Foundation
import AVFoundation
import MediaPlayer
import Observation
import SwiftUI
import UIKit

/// The player: AVPlayer on the server's stream (or the downloaded file), a queue like Apple Music's (the list it was
/// started from, and the songs added with Play Next / Play Later ahead of it), shuffle and repeat, the lock screen and
/// Control Center (MPNowPlayingInfoCenter, MPRemoteCommandCenter), background audio, and the listening history:
/// a song is a play once half of it (or 4 min) is heard, a skip when it is left in its first 20 s (player.js).
@MainActor
@Observable
final class Player {
    enum Repeat: String { case off, all, one }

    struct Entry: Codable {
        var song: Song
        var pos: Int?           // its place in `order` when it came from the list; nil from the queue
    }

    private(set) var current: Song?
    private(set) var isPlaying = false
    private(set) var isBuffering = false
    private(set) var currentTime: Double = 0
    private(set) var duration: Double = 0
    private(set) var shuffle = false
    private(set) var repeatMode: Repeat = .off
    private(set) var context: PlayContext = .library
    private(set) var contextName = ""
    private(set) var list: [Song] = []
    private(set) var order: [Int] = []
    private(set) var pos = 0
    private(set) var userQueue: [Song] = []
    private(set) var currentFromQueue = false
    private(set) var artwork: UIImage?
    private(set) var palette: [Color] = []
    /// Seconds into the song while the scrubber is dragged (the lyrics follow it).
    var scrubbing: Double?

    @ObservationIgnored private var history: [Entry] = []
    let avPlayer = AVPlayer()
    @ObservationIgnored private var timeObserver: Any?
    @ObservationIgnored private var endObserver: NSObjectProtocol?
    @ObservationIgnored private var statusObservation: NSKeyValueObservation?
    @ObservationIgnored private var controlObservation: NSKeyValueObservation?
    @ObservationIgnored private var countedFor: String?
    @ObservationIgnored private var pendingPlay: Song?
    @ObservationIgnored private var failures = 0
    @ObservationIgnored private var stopAt: Double = 0
    @ObservationIgnored private var startAt: Double = 0
    @ObservationIgnored private var lastSaved = Date.distantPast
    @ObservationIgnored weak var downloads: DownloadStore?
    @ObservationIgnored private var server: Server?

    init() {
        avPlayer.automaticallyWaitsToMinimizeStalling = true
        avPlayer.allowsExternalPlayback = true
        configureSession()
        configureRemoteCommands()
        timeObserver = avPlayer.addPeriodicTimeObserver(forInterval: CMTime(seconds: 0.25, preferredTimescale: 600), queue: .main) { [weak self] t in
            MainActor.assumeIsolated { self?.tick(t.seconds) }
        }
        controlObservation = avPlayer.observe(\.timeControlStatus, options: [.new]) { [weak self] p, _ in
            let status = p.timeControlStatus
            Task { @MainActor in
                self?.isPlaying = status != .paused
                self?.isBuffering = status == .waitingToPlayAtSpecifiedRate
                self?.updateNowPlayingRate()
            }
        }
        NotificationCenter.default.addObserver(forName: AVAudioSession.interruptionNotification, object: nil, queue: .main) { [weak self] n in
            let info = n.userInfo
            MainActor.assumeIsolated { self?.interrupted(info) }
        }
    }

    // MARK: - The upcoming songs

    /// The list's songs after the one playing, in play order.
    var upcomingFromList: [Song] {
        guard !order.isEmpty else { return [] }
        let start = max(pos + 1, 0)
        guard start < order.count else { return repeatMode == .all ? order.prefix(100).map { list[$0] } : [] }
        return order[start..<min(order.count, start + 300)].map { list[$0] }
    }

    var hasNext: Bool { !userQueue.isEmpty || pos + 1 < order.count || (repeatMode == .all && !order.isEmpty) }

    // MARK: - Starting

    /// Plays `songs` from `index` (nil with shuffle: a random first song). Songs not in the library are left out.
    func play(_ songs: [Song], from index: Int? = 0, context: PlayContext, name: String = "", shuffle: Bool? = nil) {
        let playable = songs.filter { !$0.missing }
        guard !playable.isEmpty else {
            Toasts.shared.show("None of these songs is in the library yet")
            return
        }
        var start = 0
        if let index, index < songs.count, let at = playable.firstIndex(where: { $0.id == songs[index].id }) { start = at }
        leaveCurrent(user: true)
        list = playable
        self.context = context
        contextName = name
        if let shuffle { self.shuffle = shuffle }
        if self.shuffle {
            var rest = Array(playable.indices)
            let first = index == nil ? rest.randomElement()! : start
            rest.removeAll { $0 == first }
            order = [first] + rest.shuffled()
        } else {
            order = Array(playable.indices)
        }
        pos = self.shuffle ? 0 : start
        history = []
        currentFromQueue = false
        load(list[order[pos]], autoplay: true)
    }

    func playNext(_ songs: [Song]) {
        let s = songs.filter { !$0.missing }
        guard !s.isEmpty else { return }
        if current == nil { play(s, context: .other); return }
        userQueue.insert(contentsOf: s, at: 0)
        Haptics.tap()
        Toasts.shared.show(s.count == 1 ? "“\(s[0].title)” plays next" : "\(s.count) songs play next")
        save()
    }

    func playLater(_ songs: [Song]) {
        let s = songs.filter { !$0.missing }
        guard !s.isEmpty else { return }
        if current == nil { play(s, context: .other); return }
        userQueue.append(contentsOf: s)
        Haptics.tap()
        Toasts.shared.show(s.count == 1 ? "“\(s[0].title)” plays later" : "\(s.count) songs play later")
        save()
    }

    // MARK: - Controls

    func togglePlay() {
        if isPlaying { pause() } else { resume() }
    }

    func pause() {
        avPlayer.pause()
        save(force: true)
    }

    func resume() {
        guard let current else { return }
        if avPlayer.currentItem == nil { load(current, autoplay: true, at: currentTime); return }
        activateSession()
        avPlayer.play()
    }

    func next() { advance(auto: false) }

    func previous() {
        if currentTime > 3 || history.isEmpty {
            seek(to: startAt)
            return
        }
        let h = history.removeLast()
        if let current {
            if currentFromQueue { userQueue.insert(current, at: 0) }
            else if h.pos == nil { pos -= 1 }       // back to a queued song: Next comes back to this one
        }
        if let p = h.pos { pos = p; currentFromQueue = false } else { currentFromQueue = true }
        commitPlay()
        load(h.song, autoplay: true)
    }

    func seek(to seconds: Double) {
        let t = max(0, min(seconds, duration > 0 ? duration - 0.5 : seconds))
        currentTime = t
        avPlayer.seek(to: CMTime(seconds: t, preferredTimescale: 600), toleranceBefore: .zero, toleranceAfter: .zero) { [weak self] _ in
            Task { @MainActor in self?.updateNowPlayingRate() }
        }
    }

    func skip(by seconds: Double) { seek(to: currentTime + seconds) }

    func toggleShuffle() {
        shuffle.toggle()
        Haptics.tap()
        guard !order.isEmpty else { return }
        if shuffle {
            let head = Array(order.prefix(max(pos + 1, 0)))
            let rest = Array(order.dropFirst(max(pos + 1, 0))).shuffled()
            order = head + rest
        } else {
            let at = (pos >= 0 && pos < order.count) ? order[pos] : 0
            order = Array(list.indices)
            pos = at
        }
        save()
    }

    func cycleRepeat() {
        repeatMode = repeatMode == .off ? .all : repeatMode == .all ? .one : .off
        Haptics.tap()
        save()
    }

    /// A tap on a row of the queue: the songs before it are passed over.
    func jumpToQueued(_ index: Int) {
        guard index < userQueue.count else { return }
        leaveCurrent(user: true)
        pushHistory()
        let s = userQueue[index]
        userQueue.removeFirst(index + 1)
        currentFromQueue = true
        load(s, autoplay: true)
    }

    /// A tap on a row of `upcomingFromList`: `offset` counts from the song after this one. On the last song with
    /// Repeat All, that list is the start of the list again, so the row is `order[offset]`.
    func jumpToUpcoming(_ offset: Int) {
        var target = pos + 1 + offset
        if pos + 1 >= order.count, repeatMode == .all { target = offset }
        guard target >= 0, target < order.count else { return }
        leaveCurrent(user: true)
        pushHistory()
        pos = target
        currentFromQueue = false
        load(list[order[pos]], autoplay: true)
    }

    func removeQueued(at offsets: IndexSet) {
        userQueue.remove(atOffsets: offsets)
        save()
    }

    func moveQueued(from: IndexSet, to: Int) {
        userQueue.move(fromOffsets: from, toOffset: to)
        save()
    }

    func clearQueue() {
        userQueue.removeAll()
        save()
    }

    /// Another server: nothing of this one plays on.
    func switchTo(_ server: Server?) {
        guard server?.id != self.server?.id else {
            self.server = server        // the same server, edited in Settings: the song playing goes on
            return
        }
        commitPlay()
        avPlayer.replaceCurrentItem(with: nil)
        current = nil; list = []; order = []; pos = 0; userQueue = []; history = []
        currentTime = 0; duration = 0; artwork = nil; palette = []
        self.server = server
        MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
        restore()
    }

    // MARK: - Moving on

    private func advance(auto: Bool) {
        if !auto { leaveCurrent(user: true) } else { commitPlay() }
        if repeatMode == .one && auto, let current {
            countedFor = nil
            load(current, autoplay: true)
            return
        }
        guard hasNext else {
            avPlayer.pause()
            seek(to: 0)
            if auto { countedFor = nil }
            return
        }
        pushHistory()
        if !userQueue.isEmpty {
            currentFromQueue = true
            load(userQueue.removeFirst(), autoplay: true)
        } else {
            currentFromQueue = false
            if pos + 1 < order.count {
                pos += 1
            } else {
                if shuffle { order.shuffle() }
                pos = 0
            }
            load(list[order[pos]], autoplay: true)
        }
    }

    private func pushHistory() {
        guard let current else { return }
        history.append(Entry(song: current, pos: currentFromQueue ? nil : pos))
        if history.count > 200 { history.removeFirst(history.count - 200) }
    }

    /// The song playing is left: a skip when it was in its first 20 s, and its play is counted on the server.
    private func leaveCurrent(user: Bool) {
        guard let current else { return }
        if user, countedFor != current.id, currentTime > startAt + 1, currentTime < startAt + 20 {
            HistoryQueue.shared.log("skip", song: current, listened: currentTime, context: context,
                                    shuffle: shuffle, repeatMode: repeatMode.rawValue)
            bump(current, kind: "skip")
        }
        commitPlay()
    }

    private func commitPlay() {
        guard let s = pendingPlay else { return }
        pendingPlay = nil
        bump(s, kind: "play")
    }

    private func bump(_ song: Song, kind: String) {
        guard !song.missing, !song.path.isEmpty else { return }
        Task { _ = try? await API.shared.data("/api/v1/app/plays", method: "POST", body: ["path": song.path, "kind": kind], timeout: 15) }
    }

    // MARK: - Loading a song

    private func load(_ song: Song, autoplay: Bool, at time: Double? = nil) {
        current = song
        countedFor = nil
        stopAt = 0
        startAt = 0
        currentTime = time ?? 0
        duration = song.duration ?? 0
        let url = downloads?.localURL(for: song) ?? API.shared.url(song.streamPath)
        guard let url else { return }
        let asset = AVURLAsset(url: url, options: ["AVURLAssetHTTPHeaderFieldsKey": API.shared.headers])
        let item = AVPlayerItem(asset: asset)
        item.preferredForwardBufferDuration = 30
        statusObservation = item.observe(\.status, options: [.new]) { [weak self] it, _ in
            let failed = it.status == .failed
            let message = it.error?.localizedDescription
            Task { @MainActor in if failed { self?.failed(song, message) } else if it.status == .readyToPlay { self?.failures = 0 } }
        }
        if let endObserver { NotificationCenter.default.removeObserver(endObserver) }
        endObserver = NotificationCenter.default.addObserver(forName: AVPlayerItem.didPlayToEndTimeNotification, object: item, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.advance(auto: true) }
        }
        avPlayer.replaceCurrentItem(with: item)
        if let time, time > 0 { avPlayer.seek(to: CMTime(seconds: time, preferredTimescale: 600)) }
        if autoplay {
            activateSession()
            avPlayer.play()
        }
        updateNowPlaying()
        loadArtwork(for: song)
        loadOptions(for: song)
        save(force: true)
    }

    private func failed(_ song: Song, _ message: String?) {
        guard current?.id == song.id else { return }
        failures += 1
        if let message {
            Toasts.shared.show("“\(song.title)” could not play: \(message)", style: .error)
        } else {
            Toasts.shared.show("“\(song.title)” could not play", style: .error)
        }
        if failures < 4 && hasNext {
            Task {
                try? await Task.sleep(for: .seconds(1))
                if self.current?.id == song.id { self.advance(auto: true) }
            }
        }
    }

    /// Song Info's options (the sidecar's `playback`): start / stop at, volume adjust (no boost above the file's).
    private func loadOptions(for song: Song) {
        avPlayer.volume = 1
        guard !song.missing, !song.path.isEmpty else { return }
        Task {
            guard let obj = try? await API.shared.json("/api/v1/app/listening", method: "POST", body: ["paths": [song.path]], timeout: 15),
                  self.current?.id == song.id,
                  let entry = obj[song.path] as? [String: Any],
                  let playback = entry["playback"] as? [String: Any] else { return }
            let start = (playback["startAt"] as? NSNumber)?.doubleValue ?? 0
            let stop = (playback["stopAt"] as? NSNumber)?.doubleValue ?? 0
            let adjust = (playback["volumeAdjust"] as? NSNumber)?.doubleValue ?? 0
            self.startAt = max(0, start)
            self.stopAt = max(0, stop)
            self.avPlayer.volume = Float(max(0, min(1, 1 + adjust)))
            if start > 0 && self.currentTime < start { self.seek(to: start) }
        }
    }

    private func tick(_ seconds: Double) {
        guard seconds.isFinite, scrubbing == nil else { return }
        currentTime = seconds
        if let d = avPlayer.currentItem?.duration.seconds, d.isFinite, d > 0, abs(d - duration) > 0.5 {
            duration = d
            updateNowPlaying()
        }
        guard let song = current else { return }
        if stopAt > 0, isPlaying, seconds >= stopAt { advance(auto: true); return }
        if countedFor != song.id, duration > 0, seconds >= min(duration / 2, 240) {
            countedFor = song.id
            HistoryQueue.shared.log("play", song: song, listened: seconds, context: context,
                                    shuffle: shuffle, repeatMode: repeatMode.rawValue)
            pendingPlay = song
        }
        if Date().timeIntervalSince(lastSaved) > 10 { save() }
    }

    // MARK: - Artwork and the lock screen

    private func loadArtwork(for song: Song) {
        Task {
            var img = await ArtworkLoader.shared.image(for: song.artworkPath)
            if img == nil, let albumId = song.albumId { img = await ArtworkLoader.shared.image(for: "/api/v1/art/\(albumId)") }
            guard self.current?.id == song.id else { return }
            let colors = img.map(Palette.colors(of:)) ?? []
            withAnimation(.easeInOut(duration: 0.6)) {
                self.artwork = img
                self.palette = colors
            }
            self.updateNowPlaying()
        }
    }

    private func updateNowPlaying() {
        guard let s = current else { MPNowPlayingInfoCenter.default().nowPlayingInfo = nil; return }
        var info: [String: Any] = [
            MPMediaItemPropertyTitle: s.title,
            MPMediaItemPropertyArtist: s.artist.shownName,
            MPMediaItemPropertyAlbumTitle: s.album.shownName,
            MPMediaItemPropertyPlaybackDuration: duration,
            MPNowPlayingInfoPropertyElapsedPlaybackTime: currentTime,
            MPNowPlayingInfoPropertyPlaybackRate: isPlaying ? 1.0 : 0.0,
            MPNowPlayingInfoPropertyMediaType: MPNowPlayingInfoMediaType.audio.rawValue,
        ]
        if let artwork {
            let image = artwork
            info[MPMediaItemPropertyArtwork] = MPMediaItemArtwork(boundsSize: image.size) { _ in image }
        }
        MPNowPlayingInfoCenter.default().nowPlayingInfo = info
    }

    private func updateNowPlayingRate() {
        guard var info = MPNowPlayingInfoCenter.default().nowPlayingInfo else { return }
        info[MPNowPlayingInfoPropertyElapsedPlaybackTime] = avPlayer.currentTime().seconds.isFinite ? avPlayer.currentTime().seconds : currentTime
        info[MPNowPlayingInfoPropertyPlaybackRate] = isPlaying ? 1.0 : 0.0
        MPNowPlayingInfoCenter.default().nowPlayingInfo = info
    }

    private func configureSession() {
        try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .default, policy: .longFormAudio)
    }

    private func activateSession() {
        try? AVAudioSession.sharedInstance().setActive(true)
    }

    private func interrupted(_ info: [AnyHashable: Any]?) {
        guard let raw = info?[AVAudioSessionInterruptionTypeKey] as? UInt,
              let type = AVAudioSession.InterruptionType(rawValue: raw) else { return }
        if type == .ended,
           let opts = info?[AVAudioSessionInterruptionOptionKey] as? UInt,
           AVAudioSession.InterruptionOptions(rawValue: opts).contains(.shouldResume) {
            resume()
        }
    }

    private func configureRemoteCommands() {
        let c = MPRemoteCommandCenter.shared()
        c.playCommand.addTarget { [weak self] _ in MainActor.assumeIsolated { self?.resume() }; return .success }
        c.pauseCommand.addTarget { [weak self] _ in MainActor.assumeIsolated { self?.pause() }; return .success }
        c.togglePlayPauseCommand.addTarget { [weak self] _ in MainActor.assumeIsolated { self?.togglePlay() }; return .success }
        c.nextTrackCommand.addTarget { [weak self] _ in MainActor.assumeIsolated { self?.next() }; return .success }
        c.previousTrackCommand.addTarget { [weak self] _ in MainActor.assumeIsolated { self?.previous() }; return .success }
        c.changePlaybackPositionCommand.addTarget { [weak self] e in
            guard let e = e as? MPChangePlaybackPositionCommandEvent else { return .commandFailed }
            let t = e.positionTime
            MainActor.assumeIsolated { self?.seek(to: t) }
            return .success
        }
    }

    // MARK: - Kept across launches (per server)

    private struct Saved: Codable {
        var list: [Song]
        var order: [Int]
        var pos: Int
        var queue: [Song]
        var current: Song?
        var fromQueue: Bool
        var time: Double
        var shuffle: Bool
        var repeatMode: String
        var context: String
        var name: String
    }

    private func stateURL(_ s: Server) -> URL { Storage.serverFolder(s).appendingPathComponent("player.json") }

    private func save(force: Bool = false) {
        guard let server else { return }
        lastSaved = Date()
        // the list around the song playing, at most 1500 songs
        let lo = max(0, pos - 500), hi = min(order.count, pos + 1000)
        let window = lo < hi ? Array(order[lo..<hi]) : []
        let state = Saved(list: window.map { list[$0] }, order: Array(window.indices), pos: max(-1, pos - lo),
                          queue: Array(userQueue.prefix(500)), current: current, fromQueue: currentFromQueue,
                          time: currentTime, shuffle: shuffle, repeatMode: repeatMode.rawValue,
                          context: context.historyContext, name: contextName)
        let url = stateURL(server)
        Task.detached(priority: .utility) {
            if let d = try? JSONEncoder().encode(state) { try? d.write(to: url, options: .atomic) }
        }
    }

    private func restore() {
        guard let server, let d = try? Data(contentsOf: stateURL(server)),
              let s = try? JSONDecoder().decode(Saved.self, from: d), let cur = s.current else { return }
        list = s.list
        order = s.order
        pos = s.pos
        userQueue = s.queue
        currentFromQueue = s.fromQueue
        shuffle = s.shuffle
        repeatMode = Repeat(rawValue: s.repeatMode) ?? .off
        context = PlayContext(history: s.context)
        contextName = s.name
        current = cur
        currentTime = s.time
        duration = cur.duration ?? 0
        loadArtwork(for: cur)
        updateNowPlaying()
    }
}

extension PlayContext {
    init(history: String) {
        switch history {
        case "library": self = .library
        case "album": self = .album
        case "artist": self = .artist
        case "playlist": self = .playlist
        case "search": self = .search
        case "for_you": self = .taste(.forYou)
        case "discover": self = .taste(.discover)
        case "new_releases": self = .taste(.newReleases)
        default: self = .other
        }
    }
}
