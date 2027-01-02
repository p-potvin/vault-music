import SwiftUI

// MARK: - First run

/// The first screen: which vault-music server to play from. Each device on the tailnet runs its own (its library,
/// playlists, taste and anti-taste profile); more can be added later in Settings.
struct ConnectView: View {
    @State private var name = AppConfig.suggested[0].name
    @State private var address = AppConfig.suggested[0].address
    @State private var checking = false
    @State private var error: String?

    var body: some View {
        ZStack {
            AppBackground()
            ScrollView {
                VStack(spacing: 26) {
                    Image("Logo")
                        .resizable()
                        .frame(width: 112, height: 112)
                        .clipShape(RoundedRectangle(cornerRadius: 26, style: .continuous))
                        .shadow(color: Theme.accent.opacity(0.4), radius: 30, y: 10)
                        .padding(.top, 50)
                    VStack(spacing: 8) {
                        Text("Vault Music").font(.largeTitle.bold())
                        Text("Your library, playlists and taste pages, from a vault-music server on your tailnet.")
                            .font(.body).foregroundStyle(.secondary).multilineTextAlignment(.center)
                    }
                    .padding(.horizontal, 8)

                    VStack(spacing: 12) {
                        ServerFields(name: $name, address: $address)
                        HStack(spacing: 8) {
                            ForEach(AppConfig.suggested) { s in
                                Button(s.name) { name = s.name; address = s.address }
                                    .buttonStyle(.glass)
                                    .controlSize(.small)
                            }
                        }
                    }

                    if let error {
                        Label(error, systemImage: "exclamationmark.triangle.fill")
                            .font(.subheadline)
                            .foregroundStyle(Theme.danger)
                            .multilineTextAlignment(.leading)
                    }

                    Button {
                        Task { await connect() }
                    } label: {
                        HStack {
                            if checking { ProgressView().tint(.white) }
                            Text(checking ? "Connecting…" : "Connect").font(.headline)
                        }
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 6)
                    }
                    .buttonStyle(.glassProminent)
                    .controlSize(.large)
                    .disabled(checking || AppConfig.normalise(address) == nil)

                    Text("The phone has to be on the tailnet (Tailscale on): the server answers only devices on it.")
                        .font(.footnote).foregroundStyle(.secondary).multilineTextAlignment(.center)
                }
                .padding(.horizontal, 28)
                .frame(maxWidth: 520)
                .frame(maxWidth: .infinity)
            }
        }
    }

    private func connect() async {
        checking = true
        error = nil
        defer { checking = false }
        let server = Server(name: name.trimmingCharacters(in: .whitespaces).isEmpty ? "vault-music" : name, address: address)
        do {
            _ = try await API.shared.check(server)
            AppConfig.servers = AppConfig.servers + [server]
            AppConfig.activeServerID = server.id
            Haptics.success()
            NotificationCenter.default.post(name: .vaultMusicServerChanged, object: nil)
        } catch {
            self.error = error.localizedDescription
            Haptics.warning()
        }
    }
}

struct ServerFields: View {
    @Binding var name: String
    @Binding var address: String

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Text("Name").foregroundStyle(.secondary).frame(width: 74, alignment: .leading)
                TextField("Clopeux-Desktop", text: $name)
                    .textInputAutocapitalization(.words)
            }
            .padding(14)
            Divider().padding(.leading, 14)
            HStack {
                Text("Address").foregroundStyle(.secondary).frame(width: 74, alignment: .leading)
                TextField("http://100.71.101.21:8733", text: $address)
                    .keyboardType(.URL)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
            }
            .padding(14)
        }
        .glassEffect(.regular, in: .rect(cornerRadius: 18))
    }
}

// MARK: - Settings

struct SettingsView: View {
    @Environment(LibraryStore.self) private var library
    @Environment(DownloadStore.self) private var downloads
    @Environment(Player.self) private var player
    @Environment(\.dismiss) private var dismiss
    @State private var servers = AppConfig.servers
    @State private var activeID = AppConfig.activeServer?.id
    @State private var editing: Server?
    @State private var adding = false
    @State private var health: API.Health?
    @State private var healthError: String?
    @State private var deviceName = AppConfig.deviceName
    @State private var pending = 0
    @State private var confirmRemoveDownloads = false

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    ForEach(servers) { s in
                        Button { select(s) } label: {
                            HStack(spacing: 12) {
                                Image(systemName: "desktopcomputer")
                                    .foregroundStyle(s.id == activeID ? Theme.accent : .secondary)
                                    .frame(width: 26)
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(s.name).foregroundStyle(.primary)
                                    Text(s.address).font(.caption.monospaced()).foregroundStyle(.secondary)
                                }
                                Spacer()
                                if s.id == activeID { Image(systemName: "checkmark").foregroundStyle(Theme.accent).fontWeight(.semibold) }
                            }
                        }
                        .swipeActions {
                            Button(role: .destructive) { remove(s) } label: { Label("Remove", systemImage: "trash") }
                            Button { editing = s } label: { Label("Edit", systemImage: "pencil") }.tint(.gray)
                        }
                        .contextMenu {
                            Button { editing = s } label: { Label("Edit", systemImage: "pencil") }
                            Button(role: .destructive) { remove(s) } label: { Label("Remove", systemImage: "trash") }
                        }
                    }
                    Button { adding = true } label: { Label("Add a Server…", systemImage: "plus") }
                } header: {
                    Text("Servers")
                } footer: {
                    Text("Each device on the tailnet has its own library, playlists, taste and Not for me marks. Downloads and the play queue are kept per server.")
                }

                Section("Connection") {
                    if let health {
                        LabeledContent("Status") { Label("Connected", systemImage: "circle.fill").labelStyle(StatusLabel(color: Theme.ok)) }
                        LabeledContent("Songs on the server", value: "\(health.tracks)")
                        LabeledContent("Library", value: health.mode == "remote" ? String(localized: "Relayed from Clopeux-Desktop") : String(localized: "On that device"))
                    } else if let healthError {
                        LabeledContent("Status") { Label("Out of reach", systemImage: "circle.fill").labelStyle(StatusLabel(color: Theme.danger)) }
                        Text(healthError).font(.caption).foregroundStyle(.secondary)
                    } else {
                        LabeledContent("Status") { ProgressView() }
                    }
                    LabeledContent("Songs on this \(DeviceKind.name)", value: "\(library.songs.count)")
                    Button("Reload the Library") { Task { await library.reload(); await checkHealth() } }
                }

                Section {
                    TextField("Name", text: $deviceName)
                        .onSubmit { Task { await saveDeviceName() } }
                    LabeledContent("Device ID") { Text(AppConfig.deviceId).font(.caption2.monospaced()).foregroundStyle(.secondary).lineLimit(1).truncationMode(.middle) }
                } header: {
                    Text("This \(DeviceKind.name)")
                } footer: {
                    Text("The name your playlists show as their owner on the server.")
                }

                Section {
                    NavigationLink { AppleImportView() } label: { Label("Import My Apple Music", systemImage: "square.and.arrow.down") }
                } header: {
                    Text("Apple Music")
                } footer: {
                    Text("Your playlists, favorites and play counts, from the library on this \(DeviceKind.name).")
                }

                Section {
                    LabeledContent("Waiting to be sent", value: String(localized: "\(pending) events"))
                    Button("Send Now") {
                        Task {
                            await HistoryQueue.shared.flush()
                            pending = HistoryQueue.shared.pending
                        }
                    }
                    .disabled(pending == 0)
                } header: {
                    Text("Listening History")
                } footer: {
                    Text("Plays, skips and Not for me shape For You and Discover on this server. Only the songs' ids and times are sent, never names or paths.")
                }

                Section("Downloads") {
                    LabeledContent("Songs", value: "\(downloads.saved.count)")
                    LabeledContent("Space used", value: Format.bytes(downloads.totalBytes))
                    Button("Remove All Downloads", role: .destructive) { confirmRemoveDownloads = true }
                        .disabled(downloads.saved.isEmpty)
                    Button("Clear Artwork Cache") {
                        try? FileManager.default.removeItem(at: Storage.artworkCache)
                        Task { await ArtworkLoader.shared.forgetFailures() }
                        Toasts.shared.show("Artwork cache cleared")
                    }
                }

                Section {
                    LabeledContent("Version", value: AppConfig.version)
                    LabeledContent("Made by", value: "VaultWares")
                } footer: {
                    Text("Lyrics from LRCLIB, credits and releases from MusicBrainz, covers from the Cover Art Archive.")
                }
            }
            .scrollContentBackground(.hidden)
            .background(Theme.surface)
            .navigationTitle("Settings")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button { dismiss() } label: { Image(systemName: "checkmark") }.accessibilityLabel("Done")
                }
            }
            .sheet(item: $editing) { s in
                ServerEditor(server: s) { updated in
                    servers = servers.map { $0.id == updated.id ? updated : $0 }
                    AppConfig.servers = servers
                    if updated.id == activeID {
                        // the library, downloads and player take the new address (they keep their own copy of it)
                        NotificationCenter.default.post(name: .vaultMusicServerChanged, object: nil)
                        Task { await checkHealth() }
                    }
                }
            }
            .sheet(isPresented: $adding) {
                ServerEditor(server: Server(name: "", address: "")) { new in
                    // Save can be pressed again after a failed check: the same server is updated, not added twice
                    if let i = servers.firstIndex(where: { $0.id == new.id }) { servers[i] = new } else { servers.append(new) }
                    AppConfig.servers = servers
                }
            }
            .confirmationDialog("Remove every download from this \(DeviceKind.name)?", isPresented: $confirmRemoveDownloads, titleVisibility: .visible) {
                Button("Remove \(downloads.saved.count) Downloads", role: .destructive) { downloads.removeAll() }
            }
            .task {
                pending = HistoryQueue.shared.pending
                await checkHealth()
            }
            .onDisappear { Task { await saveDeviceName() } }
        }
    }

    private func select(_ s: Server) {
        guard s.id != activeID else { return }
        Haptics.tap()
        player.pause()
        activeID = s.id
        AppConfig.activeServerID = s.id
        health = nil
        healthError = nil
        NotificationCenter.default.post(name: .vaultMusicServerChanged, object: nil)
        Task { await checkHealth() }
    }

    private func remove(_ s: Server) {
        servers.removeAll { $0.id == s.id }
        AppConfig.servers = servers
        try? FileManager.default.removeItem(at: Storage.serverFolder(s))
        if s.id == activeID {
            activeID = servers.first?.id
            AppConfig.activeServerID = activeID
            NotificationCenter.default.post(name: .vaultMusicServerChanged, object: nil)
            if servers.isEmpty { dismiss() }
        }
    }

    private func checkHealth() async {
        guard let s = AppConfig.activeServer else { return }
        do {
            health = try await API.shared.health(of: s)
            healthError = nil
        } catch {
            health = nil
            healthError = error.localizedDescription
        }
    }

    private func saveDeviceName() async {
        let n = deviceName.trimmingCharacters(in: .whitespaces)
        guard !n.isEmpty else { return }
        AppConfig.deviceName = n
        _ = try? await API.shared.data("/api/v1/profiles/me", method: "POST", body: ["name": n], timeout: 10)
    }
}

struct StatusLabel: LabelStyle {
    let color: Color
    func makeBody(configuration: Configuration) -> some View {
        HStack(spacing: 6) {
            configuration.icon.font(.system(size: 8)).foregroundStyle(color)
            configuration.title
        }
    }
}

struct ServerEditor: View {
    @State var server: Server
    let onSave: (Server) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var checking = false
    @State private var error: String?
    @State private var ok: String?

    var body: some View {
        NavigationStack {
            VStack(spacing: 16) {
                ServerFields(name: $server.name, address: $server.address)
                HStack(spacing: 8) {
                    ForEach(AppConfig.suggested) { s in
                        Button(s.name) { server.name = s.name; server.address = s.address }
                            .buttonStyle(.glass).controlSize(.small)
                    }
                }
                if let error { Label(error, systemImage: "exclamationmark.triangle.fill").font(.subheadline).foregroundStyle(Theme.danger) }
                if let ok { Label(ok, systemImage: "checkmark.circle.fill").font(.subheadline).foregroundStyle(Theme.ok) }
                Spacer()
            }
            .padding(20)
            .background(Theme.surface)
            .navigationTitle(server.name.isEmpty ? String(localized: "New Server") : server.name)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button { dismiss() } label: { Image(systemName: "xmark") }.accessibilityLabel("Cancel")
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button {
                        Task { await check() }
                    } label: {
                        if checking { ProgressView() } else { Text("Save").fontWeight(.semibold) }
                    }
                    .disabled(AppConfig.normalise(server.address) == nil || checking)
                }
            }
        }
        .presentationDetents([.medium])
    }

    private func check() async {
        checking = true
        error = nil
        defer { checking = false }
        if server.name.trimmingCharacters(in: .whitespaces).isEmpty { server.name = server.baseURL?.host ?? "vault-music" }
        do {
            let h = try await API.shared.check(server)
            ok = Format.songs(h.tracks)
            onSave(server)
            try? await Task.sleep(for: .milliseconds(500))
            dismiss()
        } catch {
            self.error = String(localized: "\(error.localizedDescription). Saved anyway: it may be off right now.")
            onSave(server)
        }
    }
}

// MARK: - Song Info

struct SongInfoSheet: View {
    let song: Song
    @Environment(\.dismiss) private var dismiss
    @State private var listening: [String: Any] = [:]

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    HStack(spacing: 14) {
                        ArtworkView(path: song.artworkPath, name: song.album, cornerRadius: 8).frame(width: 72, height: 72)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(song.title).font(.headline)
                            Text(song.artist.shownName).foregroundStyle(Theme.accent)
                            Text(song.album.shownName).font(.subheadline).foregroundStyle(.secondary)
                        }
                    }
                    .listRowBackground(Color.clear)
                }
                Section("Details") {
                    row("Album artist", song.albumArtist?.shownName)
                    row("Track", song.track.map { t in song.disc.map { String(localized: "\(t) (disc \($0))") } ?? "\(t)" })
                    row("Year", song.year.map(String.init))
                    row("Genre", song.genre)
                    row("Length", song.duration.map { Format.time($0) })
                    row("Format", song.qualityLabel)
                    row("Size", song.size.map { Format.bytes($0) })
                    row("Here because", song.notMine?.why ?? (song.origin == nil ? nil : String(localized: "You asked for it")))
                    if song.instrumental { row("Lyrics", String(localized: "Instrumental")) }
                }
                Section("Listening") {
                    row("Plays", (listening["plays"] as? NSNumber).map { "\($0.intValue)" } ?? "0")
                    row("Skips", (listening["skips"] as? NSNumber).map { "\($0.intValue)" } ?? "0")
                    row("Last played", listening["last_played"] as? String)
                }
                Section("On the server") {
                    Text(song.path).font(.caption.monospaced()).foregroundStyle(.secondary).textSelection(.enabled)
                }
            }
            .navigationTitle("Song Info")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button { dismiss() } label: { Image(systemName: "checkmark") }.accessibilityLabel("Done")
                }
            }
            .task {
                if let obj = try? await API.shared.json("/api/v1/app/listening", method: "POST", body: ["paths": [song.path]], timeout: 15),
                   let entry = obj[song.path] as? [String: Any] {
                    listening = entry
                }
            }
        }
        .presentationDetents([.medium, .large])
    }

    @ViewBuilder
    private func row(_ label: LocalizedStringKey, _ value: String?) -> some View {
        if let value, !value.isEmpty {
            LabeledContent(label, value: value)
        }
    }
}
