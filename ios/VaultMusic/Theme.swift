import SwiftUI
import UIKit

/// Vault Music's colours (desktop/renderer/style.css `:root`), used over the system's own materials: the app is
/// always dark, the accent is the VaultWares violet, and the glass (tab bar, mini player, buttons) is iOS 26's.
enum Theme {
    static let background = Color(hex: 0x0E0B16)          // --vault-bg
    static let surface = Color(hex: 0x13101C)             // --vault-console-surface
    static let raised = Color(hex: 0x2A2340)              // --vault-console-raised
    static let accent = Color(hex: 0xB07CFF)              // --vault-accent
    static let accentDeep = Color(hex: 0x8A6CFF)          // the sidebar's active gradient
    static let accentLight = Color(hex: 0xC9A6FF)
    static let cyan = Color(hex: 0x4DEEEA)                // --vault-cyan
    static let gold = Color(hex: 0xF0B94B)                // --vault-gold
    static let danger = Color(hex: 0xFF4D4F)
    static let ok = Color(hex: 0x5FD38D)
    static let text = Color.white
    static let slate = Color(red: 226 / 255, green: 220 / 255, blue: 242 / 255).opacity(0.62)   // --vault-slate
    static let border = Color.white.opacity(0.08)

    static let accentGradient = LinearGradient(colors: [accentDeep, accentLight], startPoint: .leading, endPoint: .trailing)

    /// Corner radius of album art by its side (Apple Music: small art ~6 pt, big art ~10-12 pt).
    static func artRadius(_ side: CGFloat) -> CGFloat {
        side <= 60 ? 6 : side <= 140 ? 8 : 12
    }
}

extension Color {
    init(hex: UInt, alpha: Double = 1) {
        self.init(.sRGB,
                  red: Double((hex >> 16) & 0xFF) / 255,
                  green: Double((hex >> 8) & 0xFF) / 255,
                  blue: Double(hex & 0xFF) / 255,
                  opacity: alpha)
    }

    /// A colour from a name, the abstract covers' hue (desktop tracks.js: a hue from the name).
    static func hue(of name: String, saturation: Double = 0.55, brightness: Double = 0.55) -> Color {
        var h: UInt32 = 2166136261
        for b in name.lowercased().utf8 { h = (h ^ UInt32(b)) &* 16777619 }
        return Color(hue: Double(h % 360) / 360, saturation: saturation, brightness: brightness)
    }
}

@MainActor
enum Haptics {
    static func tap() { UIImpactFeedbackGenerator(style: .light).impactOccurred() }
    static func soft() { UIImpactFeedbackGenerator(style: .soft).impactOccurred() }
    static func success() { UINotificationFeedbackGenerator().notificationOccurred(.success) }
    static func warning() { UINotificationFeedbackGenerator().notificationOccurred(.warning) }
}

enum Format {
    static func time(_ seconds: Double?) -> String {
        guard let s = seconds, s.isFinite, s >= 0 else { return "--:--" }
        let total = Int(s.rounded(.down))
        let h = total / 3600, m = (total % 3600) / 60, sec = total % 60
        return h > 0 ? String(format: "%d:%02d:%02d", h, m, sec) : String(format: "%d:%02d", m, sec)
    }

    /// "12 songs, 48 minutes" (Apple Music's album footer).
    static func songsAndLength(_ songs: [Song]) -> String {
        let n = songs.count
        let minutes = Int((songs.compactMap(\.duration).reduce(0, +) / 60).rounded())
        let count = Format.songs(n)
        if minutes >= 120 { return "\(count), " + String(localized: "\(minutes / 60) hours") + " " + String(localized: "\(minutes % 60) minutes") }
        return minutes > 0 ? "\(count), " + String(localized: "\(minutes) minutes") : count
    }

    static func songs(_ n: Int) -> String { String(localized: "\(n) songs") }
    static func albums(_ n: Int) -> String { String(localized: "\(n) albums") }

    static func bytes(_ n: Int64) -> String {
        ByteCountFormatter.string(fromByteCount: n, countStyle: .file)
    }
}
