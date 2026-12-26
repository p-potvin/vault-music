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
                            await ArtworkLoader.shared.forgetFailures()
                            await library.refreshIfChanged()
                            await HistoryQueue.shared.flush()
                        }
                    }
                }
        }
    }

    /// The server in use (first launch, or another one picked in Settings): its library copy, downloads and queue.
    /// The same server edited in Settings (a new address) comes here too: each store keeps its copy and takes the
    /// new address, and the screens stay where they are.
    private func activate() {
        let server = AppConfig.activeServer
        let changed = server?.id != library.server?.id
        player.downloads = downloads
        LibraryStore.current = library
        downloads.switchTo(server)
        library.switchTo(server)
        player.switchTo(server)
        if changed { router.paths = [:] }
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
