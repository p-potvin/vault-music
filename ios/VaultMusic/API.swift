import Foundation

struct APIError: LocalizedError {
    let message: String
    let status: Int?
    var errorDescription: String? { message }
}

/// vault-music's HTTP API on the active server. Every route the app uses is loopback / tailnet only
/// (src/middleware/tailnet-only.js): the phone reaches it over Tailscale, there is no token.
final class API {
    static let shared = API()

    private let session: URLSession = {
        let cfg = URLSessionConfiguration.default
        cfg.timeoutIntervalForRequest = 30
        cfg.timeoutIntervalForResource = 300
        cfg.waitsForConnectivity = false
        cfg.requestCachePolicy = .reloadIgnoringLocalCacheData
        return URLSession(configuration: cfg)
    }()

    var server: Server? { AppConfig.activeServer }

    /// A server path ("/api/v1/…") as a URL; a full URL is kept as it is.
    func url(_ path: String, on server: Server? = nil) -> URL? {
        if let u = URL(string: path), u.scheme != nil { return u }
        guard let base = (server ?? self.server)?.baseURL else { return nil }
        return URL(string: base.absoluteString + (path.hasPrefix("/") ? path : "/" + path))
    }

    var headers: [String: String] {
        ["x-device-id": AppConfig.deviceId, "User-Agent": AppConfig.userAgent]
    }

    @discardableResult
    func data(_ path: String, method: String = "GET", body: Any? = nil, timeout: TimeInterval = 30,
              server: Server? = nil) async throws -> Data {
        guard let url = url(path, on: server) else { throw APIError(message: String(localized: "No server set"), status: nil) }
        var req = URLRequest(url: url, timeoutInterval: timeout)
        req.httpMethod = method
        for (k, v) in headers { req.setValue(v, forHTTPHeaderField: k) }
        if let body {
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.httpBody = try JSONSerialization.data(withJSONObject: body)
        }
        let (data, response) = try await session.data(for: req)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(status) else {
            let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
            var message = ((obj?["error"] as? String) ?? (obj?["detail"] as? String)).map(ServerText.line) ?? String(localized: "The server answered \(status)")
            if status == 403 {
                // tailnet-only.js judges the caller by the address the proxy forwards: through a public address
                // (music.vaultwares.ca) that is the phone's public one, even with Tailscale on
                message = String(localized: "The server only answers tailnet devices, and it sees this \(DeviceKind.name) from outside the tailnet. Use the server's tailnet address (100.x.x.x:8733) with Tailscale on.")
            }
            throw APIError(message: message, status: status)
        }
        return data
    }

    func get<T: Decodable>(_ type: T.Type, _ path: String, timeout: TimeInterval = 30) async throws -> T {
        let d = try await data(path, timeout: timeout)
        return try JSONDecoder().decode(T.self, from: d)
    }

    func json(_ path: String, method: String = "GET", body: Any? = nil, timeout: TimeInterval = 30) async throws -> [String: Any] {
        let d = try await data(path, method: method, body: body, timeout: timeout)
        return (try? JSONSerialization.jsonObject(with: d) as? [String: Any]) ?? [:]
    }

    // MARK: - Checks

    struct Health {
        var tracks: Int
        var lastScan: String?
        var mode: String?
    }

    func health(of server: Server) async throws -> Health {
        let d = try await data("/health", timeout: 8, server: server)
        let obj = (try? JSONSerialization.jsonObject(with: d) as? [String: Any]) ?? [:]
        guard (obj["service"] as? String) == "vault-music" else {
            throw APIError(message: String(localized: "That address answers, but it is not a vault-music server"), status: nil)
        }
        let lib = obj["library"] as? [String: Any] ?? [:]
        let scan: String?
        if let s = lib["lastScan"] as? String { scan = s } else if let n = lib["lastScan"] as? Double { scan = String(n) } else { scan = nil }
        return Health(tracks: lib["tracks"] as? Int ?? 0, lastScan: scan, mode: lib["mode"] as? String)
    }

    /// `/health` answers anyone; the app's library routes (`/api/v1/app/*`) answer tailnet devices only. A server is ready to use when one
    /// of those answers too (`/api/v1/app/info` with no path is the cheapest), so a public address that is refused
    /// is caught when it is added, and not on the first screen.
    func check(_ server: Server) async throws -> Health {
        let h = try await health(of: server)
        _ = try await data("/api/v1/app/info", timeout: 8, server: server)
        return h
    }

    // MARK: - Lyrics and credits

    func lyrics(for song: Song) async -> [LyricsLine] {
        var plain: String?
        if let vw = song.vwId,
           let obj = try? await json("/api/v1/lyrics/\(vw)", timeout: 15) {
            let lines = LRC.parse(obj["synced"] as? String)
            if !lines.isEmpty { return lines }
            plain = obj["plain"] as? String
        }
        if !song.missing, let obj = try? await json("/api/v1/tracks/\(song.id)/tags", timeout: 30),
           let text = obj["lyrics"] as? String, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            let lines = LRC.parse(text)
            if !lines.isEmpty { return lines }
            plain = text
        }
        return LRC.plain(plain)
    }

    func credits(for song: Song) async -> Credits? {
        guard !song.missing else { return nil }
        return try? await get(Credits.self, "/api/v1/tracks/\(song.id)/credits", timeout: 60)
    }
}

/// LRC ("[01:02.34] words"): the line stamps; several stamps on one line repeat it.
enum LRC {
    static func parse(_ text: String?) -> [LyricsLine] {
        guard let text, !text.isEmpty else { return [] }
        var out: [(Double, String)] = []
        let stamp = try! NSRegularExpression(pattern: "\\[(\\d{1,3}):(\\d{1,2}(?:[.:]\\d{1,3})?)\\]")
        for raw in text.components(separatedBy: .newlines) {
            let ns = raw as NSString
            let matches = stamp.matches(in: raw, range: NSRange(location: 0, length: ns.length))
            guard let last = matches.last else { continue }
            let words = ns.substring(from: last.range.location + last.range.length).trimmingCharacters(in: .whitespaces)
            for m in matches {
                let min = Double(ns.substring(with: m.range(at: 1))) ?? 0
                let sec = Double(ns.substring(with: m.range(at: 2)).replacingOccurrences(of: ":", with: ".")) ?? 0
                out.append((min * 60 + sec, words))
            }
        }
        return out.sorted { $0.0 < $1.0 }.enumerated().map { LyricsLine(id: $0.offset, time: $0.element.0, text: $0.element.1) }
    }

    static func plain(_ text: String?) -> [LyricsLine] {
        guard let text else { return [] }
        let stripped = text.replacingOccurrences(of: "\\[[^\\]]*\\]", with: "", options: .regularExpression)
        return stripped.components(separatedBy: .newlines).enumerated()
            .map { LyricsLine(id: $0.offset, time: nil, text: $0.element.trimmingCharacters(in: .whitespaces)) }
    }
}
