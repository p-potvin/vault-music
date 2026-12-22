import Foundation

/// One vault-music server: a device on the tailnet with its own library, playlists, taste and anti-taste profile
/// (Clopeux-Desktop, the laptop, …). The app keeps a list and plays from one at a time; what it keeps on the phone
/// (the library copy, downloads, the play queue) is kept per server.
struct Server: Codable, Identifiable, Hashable {
    var id: UUID = UUID()
    var name: String
    var address: String

    var baseURL: URL? { AppConfig.normalise(address) }
}

enum AppConfig {
    static let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "1.0.0"
    static let userAgent = "VaultMusic-iOS/\(version) (VaultWares; \(DeviceKind.name))"

    /// Clopeux-Desktop on the tailnet (AGENTS.md: the API and the web app on port 8733). music.vaultwares.ca is not
    /// offered: its nginx reaches the server from outside the tailnet as far as the server can tell (the forwarded
    /// address is the phone's public one), so the routes behind tailnet-only.js, the app's library first, refuse it.
    static let suggested: [Server] = [
        Server(name: "Clopeux-Desktop", address: "http://100.71.101.21:8733"),
    ]

    private static let serversKey = "vm_servers"
    private static let activeKey = "vm_active_server"
    private static let deviceIdKey = "vm_device_id"
    private static let deviceNameKey = "vm_device_name"

    static var servers: [Server] {
        get {
            guard let data = UserDefaults.standard.data(forKey: serversKey),
                  let list = try? JSONDecoder().decode([Server].self, from: data) else { return [] }
            return list
        }
        set {
            UserDefaults.standard.set(try? JSONEncoder().encode(newValue), forKey: serversKey)
        }
    }

    static var activeServerID: UUID? {
        get { UserDefaults.standard.string(forKey: activeKey).flatMap(UUID.init(uuidString:)) }
        set { UserDefaults.standard.set(newValue?.uuidString, forKey: activeKey) }
    }

    static var activeServer: Server? {
        let list = servers
        if let id = activeServerID, let s = list.first(where: { $0.id == id }) { return s }
        return list.first
    }

    /// Sent as `x-device-id`: vault-music's profiles (src/services/profile-service.js) know this install by it, so its
    /// playlists' owner is this phone and not "ts-<hash of the address>", which changes with the network.
    static var deviceId: String {
        if let id = UserDefaults.standard.string(forKey: deviceIdKey), !id.isEmpty { return id }
        let id = "ios-\(UUID().uuidString.lowercased())"
        UserDefaults.standard.set(id, forKey: deviceIdKey)
        return id
    }

    static var deviceName: String {
        get {
            if let n = UserDefaults.standard.string(forKey: deviceNameKey), !n.isEmpty { return n }
            return DeviceKind.name
        }
        set { UserDefaults.standard.set(newValue, forKey: deviceNameKey) }
    }

    /// "100.71.101.21:8733" -> "http://100.71.101.21:8733"; a host name without a scheme is taken as https.
    static func normalise(_ raw: String) -> URL? {
        var text = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return nil }
        if !text.contains("://") {
            let host = text.split(separator: "/").first.map(String.init) ?? text
            let isAddress = host.first?.isNumber == true || host.hasPrefix("localhost") || host.contains(":")
            text = (isAddress ? "http://" : "https://") + text
        }
        while text.hasSuffix("/") { text.removeLast() }
        return URL(string: text)
    }

    // MARK: - Settings kept on this phone

    static func bool(_ key: String, default value: Bool) -> Bool {
        UserDefaults.standard.object(forKey: key) == nil ? value : UserDefaults.standard.bool(forKey: key)
    }
}

extension Notification.Name {
    static let vaultMusicServerChanged = Notification.Name("VaultMusicServerChanged")
}
