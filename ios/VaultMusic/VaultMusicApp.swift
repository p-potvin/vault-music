import SwiftUI

@main
struct VaultMusicApp: App {
    @State private var library = LibraryStore()
    @State private var player = Player()
    @State private var downloads = DownloadStore()
    @State private var router = Router()
    @Environment(\.scenePhase) private var scenePhase

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(library)
                .environment(player)
                .environment(downloads)
                .environment(router)
                .preferredColorScheme(.dark)
                .tint(Theme.accent)
                .onAppear(perform: activate)
                .onReceive(NotificationCenter.default.publisher(for: .vaultMusicServerChanged)) { _ in activate() }
                .onChange(of: scenePhase) { _, phase in
                    if phase == .active {
                        Task {
                            await library.refreshIfChanged()
                            await HistoryQueue.shared.flush()
                        }
                    }
                }
        }
    }

    /// The server in use (first launch, or another one picked in Settings): its library copy, downloads and queue.
    private func activate() {
        let server = AppConfig.activeServer
        player.downloads = downloads
        downloads.switchTo(server)
        library.switchTo(server)
        player.switchTo(server)
        router.paths = [:]
    }
}

struct RootView: View {
    @State private var serverID = AppConfig.activeServer?.id

    var body: some View {
        Group {
            if serverID == nil {
                ConnectView()
            } else {
                MainTabView()
            }
        }
        .background(Theme.background)
        .onReceive(NotificationCenter.default.publisher(for: .vaultMusicServerChanged)) { _ in
            withAnimation { serverID = AppConfig.activeServer?.id }
        }
    }
}
