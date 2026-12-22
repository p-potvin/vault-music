import SwiftUI
import UIKit
import CryptoKit
import CoreImage

/// Album art: kept in memory and on disk (Caches), loaded from the server (`/api/v1/art/<album>`,
/// `/api/v1/app/art/<vw_id>`) or the Cover Art Archive.
actor ArtworkLoader {
    static let shared = ArtworkLoader()

    private let memory = NSCache<NSString, UIImage>()
    private var inflight: [String: Task<UIImage?, Never>] = [:]
    /// When a load failed, by key: tried again after `retryAfter` (a cover can fail because Tailscale was not up yet).
    private var failed: [String: Date] = [:]
    private let retryAfter: TimeInterval = 30

    init() { memory.countLimit = 500 }

    func image(for path: String?) async -> UIImage? {
        guard let path, let url = API.shared.url(path) else { return nil }
        let key = url.absoluteString
        if let hit = memory.object(forKey: key as NSString) { return hit }
        if let at = failed[key] {
            if Date().timeIntervalSince(at) < retryAfter { return nil }
            failed[key] = nil
        }
        if let task = inflight[key] { return await task.value }
        let task = Task<UIImage?, Never> {
            let file = Storage.artworkCache.appendingPathComponent(Self.hash(key))
            if let d = try? Data(contentsOf: file), let img = UIImage(data: d) { return await Self.decoded(img) }
            var req = URLRequest(url: url, timeoutInterval: 20)
            req.setValue(AppConfig.userAgent, forHTTPHeaderField: "User-Agent")
            guard let result = try? await URLSession.shared.data(for: req),
                  let http = result.1 as? HTTPURLResponse, (200..<300).contains(http.statusCode),
                  let img = UIImage(data: result.0) else { return nil }
            let d = result.0
            try? d.write(to: file, options: .atomic)
            return await Self.decoded(img)
        }
        inflight[key] = task
        let img = await task.value
        inflight[key] = nil
        if let img { memory.setObject(img, forKey: key as NSString) } else { failed[key] = Date() }
        return img
    }

    func forgetFailures() { failed.removeAll() }

    private static func hash(_ s: String) -> String {
        SHA256.hash(data: Data(s.utf8)).map { String(format: "%02x", $0) }.joined()
    }

    /// Decoded off the main thread, at most 1000 px, so scrolling never decodes a JPEG.
    private static func decoded(_ img: UIImage) async -> UIImage {
        let maxSide: CGFloat = 1000
        let side = max(img.size.width, img.size.height)
        if side > maxSide {
            let scale = maxSide / side
            let size = CGSize(width: img.size.width * scale, height: img.size.height * scale)
            return await img.byPreparingThumbnail(ofSize: size) ?? img
        }
        return await img.byPreparingForDisplay() ?? img
    }
}

/// A square of album art. A missing picture shows the abstract cover: a gradient in a hue from the name and a note.
struct ArtworkView: View {
    var path: String?
    var fallbackPath: String? = nil
    var name: String = ""
    var cornerRadius: CGFloat = 8
    var shadow: Bool = false

    @State private var image: UIImage?
    @State private var loaded = false

    var body: some View {
        ZStack {
            if let image {
                Image(uiImage: image).resizable().scaledToFill()
                    .transition(.opacity)
            } else {
                AbstractCover(name: name, showsGlyph: loaded)
            }
        }
        .aspectRatio(1, contentMode: .fit)
        .clipShape(RoundedRectangle(cornerRadius: cornerRadius, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: cornerRadius, style: .continuous).strokeBorder(Theme.border, lineWidth: 0.5))
        .shadow(color: .black.opacity(shadow ? 0.45 : 0), radius: shadow ? 18 : 0, y: shadow ? 10 : 0)
        .task(id: (path ?? "") + "|" + (fallbackPath ?? "")) {
            // A cover on screen that fails (the server out of reach, Tailscale not up yet) is tried again a few
            // times while it stays on screen, so it fills in once the server answers.
            for attempt in 0..<4 {
                if attempt > 0 {
                    try? await Task.sleep(for: .seconds(31))
                    if Task.isCancelled { return }
                }
                var img = await ArtworkLoader.shared.image(for: path)
                if img == nil, let fallbackPath, fallbackPath != path { img = await ArtworkLoader.shared.image(for: fallbackPath) }
                withAnimation(.easeOut(duration: 0.2)) {
                    image = img
                    loaded = true
                }
                if img != nil || (path == nil && fallbackPath == nil) { return }
            }
        }
    }
}

struct AbstractCover: View {
    var name: String
    var showsGlyph = true
    var body: some View {
        LinearGradient(colors: [Color.hue(of: name, brightness: 0.5), Color.hue(of: name + "~", brightness: 0.25)],
                       startPoint: .topLeading, endPoint: .bottomTrailing)
            .overlay {
                if showsGlyph {
                    GeometryReader { g in
                        Image(systemName: "music.note")
                            .font(.system(size: g.size.width * 0.32, weight: .semibold))
                            .foregroundStyle(.white.opacity(0.35))
                            .frame(maxWidth: .infinity, maxHeight: .infinity)
                    }
                }
            }
    }
}

/// Up to four album covers in a 2x2 collage (a playlist's cover, as the desktop draws it).
struct CollageView: View {
    var paths: [String]
    var name: String
    var cornerRadius: CGFloat = 8

    var body: some View {
        Group {
            if paths.count >= 4 {
                GeometryReader { g in
                    let half = g.size.width / 2
                    VStack(spacing: 0) {
                        HStack(spacing: 0) { tile(paths[0], half); tile(paths[1], half) }
                        HStack(spacing: 0) { tile(paths[2], half); tile(paths[3], half) }
                    }
                }
                .aspectRatio(1, contentMode: .fit)
                .clipShape(RoundedRectangle(cornerRadius: cornerRadius, style: .continuous))
            } else if let first = paths.first {
                ArtworkView(path: first, name: name, cornerRadius: cornerRadius)
            } else {
                AbstractCover(name: name)
                    .aspectRatio(1, contentMode: .fit)
                    .clipShape(RoundedRectangle(cornerRadius: cornerRadius, style: .continuous))
            }
        }
    }

    private func tile(_ p: String, _ side: CGFloat) -> some View {
        ArtworkView(path: p, name: name, cornerRadius: 0).frame(width: side, height: side)
    }
}

/// The colours of a picture: the four quarters' averages (the Now Playing background's mesh), brightest last.
enum Palette {
    private static let context = CIContext(options: [.workingColorSpace: NSNull()])

    static func colors(of image: UIImage) -> [Color] {
        guard let ci = CIImage(image: image) else { return [] }
        let e = ci.extent
        let rects = [
            CGRect(x: e.minX, y: e.midY, width: e.width / 2, height: e.height / 2),
            CGRect(x: e.midX, y: e.midY, width: e.width / 2, height: e.height / 2),
            CGRect(x: e.minX, y: e.minY, width: e.width / 2, height: e.height / 2),
            CGRect(x: e.midX, y: e.minY, width: e.width / 2, height: e.height / 2),
            e,
        ]
        var out: [Color] = []
        for r in rects {
            guard let f = CIFilter(name: "CIAreaAverage", parameters: [kCIInputImageKey: ci, kCIInputExtentKey: CIVector(cgRect: r)]),
                  let output = f.outputImage else { continue }
            var px = [UInt8](repeating: 0, count: 4)
            context.render(output, toBitmap: &px, rowBytes: 4, bounds: CGRect(x: 0, y: 0, width: 1, height: 1),
                           format: .RGBA8, colorSpace: nil)
            // darkened a little, so white text always reads on it
            let k = 0.72
            out.append(Color(red: Double(px[0]) / 255 * k, green: Double(px[1]) / 255 * k, blue: Double(px[2]) / 255 * k))
        }
        return out
    }
}
