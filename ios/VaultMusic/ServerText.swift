import Foundation

/// Text the server writes in English (the taste pages' titles, a song's credits, why a request failed), in the phone's
/// language. The translations are in Server.xcstrings; what is not there is shown as it came. A name inside a sentence
/// ("More Like Radiohead") is a `%@` in its key: a new title in vault-raggae's sections.py / song_rows.py needs one there
/// and, when it holds a name, one in `templates`.
enum ServerText {
    /// Tried in order. `language`: the name is a language in English ("French Picks").
    private static let templates: [(key: String, language: Bool)] = [
        ("More Like %@", false), ("If You Like %@", false), ("Songs that sound like %@, by other artists.", false),
        ("Because You Listened To %@", false), ("Songs close to %@ by %@.", false),
        ("Classics From The '%@s", false), ("'%@s Classics", false),
        ("Best-known songs of the %@s in the genres you like.", false),
        ("Deep Cuts From %@", false), ("Lesser-Known %@", false), ("The %@ songs that were never singles.", false),
        ("Songs sung in %@.", true), ("Your %@ In Music", false), ("Your Top Songs %@", false),
        ("What you played most in %@.", false), ("Fans Of %@ Also Like", false), ("What %@ fans play too.", false),
        ("New To You In %@", false), ("%@ Discoveries", false), ("%@ by artists you never played.", false),
        ("Favorites In %@", false), ("Your most played songs released in %@.", false), ("New In %@", false),
        ("%@ Picks", true), ("%@ Mix", true),
    ]

    private static func lookup(_ key: String) -> String {
        Bundle.main.localizedString(forKey: key, value: key, table: "Server")
    }

    static func line(_ text: String) -> String {
        let whole = lookup(text)
        if whole != text { return whole }
        for t in templates {
            let format = lookup(t.key)
            guard format != t.key, let found = names(in: text, like: t.key) else { continue }
            return String(format: format, arguments: found.map { t.language ? language($0) : $0 } as [CVarArg])
        }
        return text
    }

    /// What stands where the key has its `%@`s; nil when the text is another sentence.
    private static func names(in text: String, like key: String) -> [String]? {
        let pattern = key.components(separatedBy: "%@").map(NSRegularExpression.escapedPattern(for:)).joined(separator: "(.+)")
        guard let re = try? NSRegularExpression(pattern: "^" + pattern + "$"),
              let m = re.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)) else { return nil }
        return (1..<m.numberOfRanges).compactMap { Range(m.range(at: $0), in: text).map { String(text[$0]) } }
    }

    private static func language(_ english: String) -> String {
        let en = Locale(identifier: "en")
        guard let code = Locale.LanguageCode.isoLanguageCodes.first(where: {
            en.localizedString(forLanguageCode: $0.identifier)?.caseInsensitiveCompare(english) == .orderedSame
        }) else { return english }
        // the app's language, not the region's formats: the sentence around it is in that one
        let app = Locale(identifier: Bundle.main.preferredLocalizations.first ?? "en")
        return app.localizedString(forLanguageCode: code.identifier) ?? english
    }

    /// "Written by" over the names of a song's credits.
    static func role(_ role: String) -> String {
        let shown = lookup(role)
        return shown == role ? role.capitalized : shown
    }

    /// MusicBrainz's release type: "Album", "Single", "EP".
    static func releaseType(_ type: String) -> String { lookup(type.capitalized) }

    static func requestKind(_ kind: String) -> String { lookup(kind.capitalized) }

    static func requestStatus(_ status: String) -> String { lookup(status.replacingOccurrences(of: "-", with: " ")) }
}

extension String {
    /// An artist's or album's name on screen: the two that stand for "no tag" in the phone's language. Only for display:
    /// the English ones are data, which the app and the server compare (library-service.js, album-tracks.js).
    var shownName: String {
        switch self {
        case "Unknown Artist": return String(localized: "Unknown Artist")
        case "Unknown Album": return String(localized: "Unknown Album")
        default: return self
        }
    }
}
