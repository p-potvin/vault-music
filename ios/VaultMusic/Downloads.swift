import Foundation
import Observation
import UIKit

/// Songs saved on the phone (Apple Music's Download), per server: the file from `/api/v1/stream/<id>` in
/// Application Support/<server>/Downloads, and the song's fields beside it, so they play with the server away.
@MainActor
@Observable
final class DownloadStore {
    private(set) var saved: [String: Song] = [:]          // song id -> song
    private(set) var active: [String: Double] = [:]       // song id -> progress 0…1
    private(set) var totalBytes: Int64 = 0
    @ObservationIgnored private var server: Server?
    @ObservationIgnored private var queue: [Song] = []
    @ObservationIgnored private var running = false

    func switchTo(_ server: Server?) {
        // the same server, edited in Settings: its downloads stay, the ones under way go on from the new address
        if let server, server.id == self.server?.id {
            self.server = server
            return
        }
        self.server = server
        queue = []
        active = [:]
        saved = [:]
        guard let server, let d = try? Data(contentsOf: indexURL(server)),
              let list = try? JSONDecoder().decode([Song].self, from: d) else { totalBytes = 0; return }
        let folder = Storage.downloadsFolder(server)
        saved = Dictionary(list.filter { FileManager.default.fileExists(atPath: folder.appendingPathComponent(fileName($0)).path) }
            .map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        recount()
    }

    func isSaved(_ song: Song) -> Bool { saved[song.id] != nil }
    func progress(_ song: Song) -> Double? { active[song.id] }
    var songs: [Song] { saved.values.sorted { $0.title.localizedStandardCompare($1.title) == .orderedAscending } }

    /// The file to play, when the song is on the phone.
    func localURL(for song: Song) -> URL? {
        guard let server, saved[song.id] != nil else { return nil }
        let u = Storage.downloadsFolder(server).appendingPathComponent(fileName(song))
        return FileManager.default.fileExists(atPath: u.path) ? u : nil
    }

    func download(_ songs: [Song]) {
        let todo = songs.filter { !$0.missing && saved[$0.id] == nil && active[$0.id] == nil }
        guard !todo.isEmpty else {
            Toasts.shared.show(songs.count == 1 ? "Already downloaded" : "Already on this \(DeviceKind.name)")
            return
        }
        for s in todo { active[s.id] = 0 }
        queue.append(contentsOf: todo)
        if todo.count > 1 { Toasts.shared.show("Downloading \(todo.count) songs") }
        Task { await run() }
    }

    func remove(_ songs: [Song]) {
        guard let server else { return }
        let folder = Storage.downloadsFolder(server)
        var n = 0
        for s in songs where saved[s.id] != nil {
            try? FileManager.default.removeItem(at: folder.appendingPathComponent(fileName(s)))
            saved[s.id] = nil
            n += 1
        }
        queue.removeAll { s in songs.contains { $0.id == s.id } }
        for s in songs { active[s.id] = nil }
        writeIndex()
        recount()
        if n > 0 { Toasts.shared.show(n == 1 ? "Removed from this \(DeviceKind.name)" : "\(n) songs removed from this \(DeviceKind.name)") }
    }

    func removeAll() { remove(Array(saved.values)) }

    private func run() async {
        guard !running else { return }
        running = true
        defer { running = false }
        var done = 0
        while !queue.isEmpty {
            let song = queue.removeFirst()
            guard let server, let url = API.shared.url(song.streamPath, on: server) else { active[song.id] = nil; continue }
            do {
                var req = URLRequest(url: url, timeoutInterval: 120)
                for (k, v) in API.shared.headers { req.setValue(v, forHTTPHeaderField: k) }
                let delegate = ProgressDelegate(expected: song.size ?? 0) { [weak self] p in
                    Task { @MainActor in if self?.server?.id == server.id, self?.active[song.id] != nil { self?.active[song.id] = p } }
                }
                let (tmp, response) = try await URLSession.shared.download(for: req, delegate: delegate)
                guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode) else {
                    try? FileManager.default.removeItem(at: tmp)
                    throw APIError(message: String(localized: "The server answered \((response as? HTTPURLResponse)?.statusCode ?? 0)"), status: nil)
                }
                // Another server was picked meanwhile: this file is the old one's. The loop goes on, since the
                // queue now holds the new server's songs (a `return` here left them at 0% for good).
                guard server.id == self.server?.id else {
                    try? FileManager.default.removeItem(at: tmp)
                    continue
                }
                let dest = Storage.downloadsFolder(server).appendingPathComponent(fileName(song))
                try? FileManager.default.removeItem(at: dest)
                try FileManager.default.moveItem(at: tmp, to: dest)
                saved[song.id] = song
                active[song.id] = nil
                done += 1
                writeIndex()
                recount()
            } catch {
                guard server.id == self.server?.id else { continue }
                active[song.id] = nil
                Toasts.shared.show("“\(song.title)” was not downloaded: \(error.localizedDescription)", style: .error)
            }
        }
        if done > 1 { Toasts.shared.show("\(done) songs downloaded", style: .success) }
        else if done == 1 { Haptics.success() }
    }

    private func fileName(_ s: Song) -> String {
        let safe = s.id.replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: ":", with: "_")
        return "\(safe).\(s.fileExtension)"
    }

    private func indexURL(_ server: Server) -> URL { Storage.serverFolder(server).appendingPathComponent("downloads.json") }

    private func writeIndex() {
        guard let server else { return }
        if let d = try? JSONEncoder().encode(Array(saved.values)) { try? d.write(to: indexURL(server), options: .atomic) }
    }

    private func recount() {
        guard let server else { totalBytes = 0; return }
        let folder = Storage.downloadsFolder(server)
        var n: Int64 = 0
        for s in saved.values {
            let attrs = try? FileManager.default.attributesOfItem(atPath: folder.appendingPathComponent(fileName(s)).path)
            n += (attrs?[.size] as? NSNumber)?.int64Value ?? 0
        }
        totalBytes = n
    }
}

/// Progress of one download. The async `download(for:delegate:)` is not sure to send `didWriteData` to a task's own
/// delegate, so the task's byte count is watched as well (`didCreateTask`). A stream without a length (no
/// Content-Length) is measured against the song's size from the library.
private final class ProgressDelegate: NSObject, URLSessionDownloadDelegate, @unchecked Sendable {
    let onProgress: (Double) -> Void
    let expected: Int64
    private let lock = NSLock()
    private var observation: NSKeyValueObservation?
    private var last: Double = -1

    init(expected: Int64, _ onProgress: @escaping (Double) -> Void) {
        self.expected = expected
        self.onProgress = onProgress
    }

    private func report(_ written: Int64, _ total: Int64) {
        let whole = total > 0 ? total : expected
        guard whole > 0 else { return }
        let p = min(1, max(0, Double(written) / Double(whole)))
        lock.lock()
        let send = p - last >= 0.01 || (p >= 1 && last < 1)     // at most ~100 updates a song
        if send { last = p }
        lock.unlock()
        if send { onProgress(p) }
    }

    func urlSession(_ session: URLSession, didCreateTask task: URLSessionTask) {
        let o = task.observe(\.countOfBytesReceived, options: [.new]) { [weak self] t, _ in
            self?.report(t.countOfBytesReceived, t.countOfBytesExpectedToReceive)
        }
        lock.lock(); observation = o; lock.unlock()
    }

    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didWriteData bytesWritten: Int64,
                    totalBytesWritten: Int64, totalBytesExpectedToWrite: Int64) {
        report(totalBytesWritten, totalBytesExpectedToWrite)
    }

    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didFinishDownloadingTo location: URL) {}

    deinit { observation?.invalidate() }
}

/// iPhone or iPad, from the hardware model ("iPad13,4"), so any thread can ask (UIDevice is the main actor's).
enum DeviceKind {
    static let model: String = {
        if let sim = ProcessInfo.processInfo.environment["SIMULATOR_MODEL_IDENTIFIER"] { return sim }
        var u = utsname()
        uname(&u)
        return withUnsafeBytes(of: &u.machine) { raw in
            String(decoding: raw.prefix { $0 != 0 }, as: UTF8.self)
        }
    }()
    static let isPad = model.hasPrefix("iPad")
    static var name: String { isPad ? "iPad" : "iPhone" }
}

/// Short messages over the app (Apple Music's "Added to Library" bubble), in glass.
@MainActor
@Observable
final class Toasts {
    static let shared = Toasts()
    enum Style { case info, success, error }
    struct Toast: Identifiable, Equatable {
        let id = UUID()
        let text: String
        let style: Style
    }
    private(set) var current: Toast?

    func show(_ text: LocalizedStringResource, style: Style = .info) {
        let t = Toast(text: String(localized: text), style: style)
        current = t
        if style == .error { Haptics.warning() }
        Task {
            try? await Task.sleep(for: .seconds(style == .error ? 4 : 2.4))
            if current?.id == t.id { current = nil }
        }
    }

    func dismiss() { current = nil }
}
