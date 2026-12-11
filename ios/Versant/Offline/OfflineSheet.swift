import SwiftUI
import VersantKit

/// What the phone keeps for the days without signal: areas to add, the ones already there, the room they take.
struct OfflineSheet: View {
    @Environment(AppModel.self) private var app
    @Environment(Offline.self) private var offline
    @Environment(Recorder.self) private var recorder
    @Environment(\.dismiss) private var dismiss
    /// What the map under the sheet shows.
    let visible: Bounds?
    /// Opened from the 3D map's tools, not the Record map.
    var fromMap = false
    /// The itinerary open on the 3D map, with its line, when the sheet opens from there.
    @State private var itinerary: Guide?
    @State private var confirmingRemoval = false

    var body: some View {
        NavigationStack {
            List {
                Section {
                    Label {
                        if offline.online {
                            Text("An area kept here works with no network: the 3D map with its itineraries and huts, the Relief map and the peak finder.")
                        } else {
                            Text("No network. The 3D map, its itineraries, the Relief map and the peak finder work in the areas kept below.")
                        }
                    } icon: {
                        Image(systemName: offline.online ? "arrow.down.circle.fill" : "wifi.slash")
                            .foregroundStyle(offline.online ? Theme.accent : .yellow)
                    }
                    .font(.subheadline)
                }
                Section {
                    if let progress = offline.progress {
                        ProgressView(value: progress) { Text("Fetching the area…") }
                        Button("Stop", role: .destructive) { offline.stop() }
                    } else {
                        if fromMap {
                            choice("What the 3D map shows", Text(visible.map(across) ?? ""), "map.fill", visible)
                        }
                        if let itinerary, itinerary.ref != recorder.guide?.ref {
                            choice("Along this itinerary", Text(verbatim: itinerary.title), "point.topleft.down.to.point.bottomright.curvepath.fill",
                                   along(itinerary), name: itinerary.title)
                        }
                        if let here = recorder.latest?.point {
                            choice("Around me", Text("15 km each way"), "location.fill", Bounds(around: [here])?.grown(by: 15000))
                        }
                        if let guide = recorder.guide {
                            choice("Along the line", Text(verbatim: guide.title), "point.topleft.down.to.point.bottomright.curvepath.fill",
                                   along(guide), name: guide.title)
                        }
                        if !fromMap {
                            choice("What the map shows", Text("Move the Record map to the place first"), "map.fill", visible)
                        }
                    }
                    if let failure = offline.failure {
                        Text(failure).font(.footnote).foregroundStyle(.red)
                    }
                } header: {
                    Text("Keep an area")
                } footer: {
                    Text("Best on Wi-Fi: with its photos, an area 30 km across takes about 200 MB.")
                }
                .disabled(!offline.online)
                if !offline.areas.isEmpty {
                    Section("On this phone") {
                        ForEach(offline.areas) { area in
                            Menu {
                                Button("See it on the 3D map", systemImage: "mountain.2") {
                                    app.web.frame(area.bounds)
                                    app.tab = .map
                                    dismiss()
                                }
                                Button("Update it", systemImage: "arrow.clockwise") {
                                    Task { await offline.keep(area.name, area.bounds) }
                                }
                                .disabled(!offline.online || offline.progress != nil)
                                Button("Remove it", systemImage: "trash", role: .destructive) { offline.remove(area) }
                            } label: {
                                row(area)
                            }
                        }
                        .onDelete { rows in rows.map { offline.areas[$0] }.forEach(offline.remove) }
                    }
                }
                Section {
                    LabeledContent("Kept on this phone", value: size(offline.bytes))
                    Button("Remove everything", role: .destructive) { confirmingRemoval = true }
                        .disabled(offline.bytes == 0)
                } footer: {
                    Text("The terrain the app loads while you look at a map is kept too, and the itinerary pages you open. Satellite pictures outside France and Switzerland, forecasts and avalanche bulletins need the network: their terms forbid keeping them, or they change by the hour. Slopes are coloured from 30°: yellow, orange from 35°, red from 40°, purple from 45°. A reading aid, drawn from a 13 m grid: it smooths what is steeper and smaller than that.\nTerrain: Mapterhorn, from open national surveys and Copernicus. Photos: © IGN (France), © swisstopo (Switzerland). Names and paths: OpenFreeMap, © OpenStreetMap contributors. Itineraries: Camptocamp and Skitour contributors.")
                }
            }
            .navigationTitle("Offline")
            .task {
                // Only an itinerary with a line has one to keep along: a summit's or a hut's page has none.
                guard fromMap, offline.online, let doc = app.web.openDoc else { return }
                itinerary = try? await VersantAPI.guide(doc, server: app.options.server)
            }
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
            .confirmationDialog("Remove all the maps kept on this phone?", isPresented: $confirmingRemoval, titleVisibility: .visible) {
                Button("Remove everything", role: .destructive) { offline.removeAll() }
            }
        }
    }

    private func choice(_ title: LocalizedStringKey, _ detail: Text, _ symbol: String, _ bounds: Bounds?, name: String? = nil) -> some View {
        Button {
            guard let bounds else { return }
            Task { await offline.keep(name ?? Offline.name(for: bounds), bounds) }
        } label: {
            Label {
                // The title takes the tint, dimmed with the row when it cannot be kept. Color.secondary, not
                // .secondary: in a list's button that would be the tint again.
                VStack(alignment: .leading, spacing: 2) {
                    Text(title)
                    detail.font(.caption).foregroundStyle(Color.secondary).lineLimit(1)
                }
            } icon: {
                Image(systemName: symbol)
            }
        }
        .disabled(bounds == nil)
    }

    /// An area kept: its name, the room it takes, the day it was kept, and its itineraries.
    private func row(_ area: OfflineArea) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(area.name).font(.subheadline.weight(.semibold)).foregroundStyle(Color.primary)
            Text("\(size(area.bytes)) · \(area.created.formatted(date: .abbreviated, time: .omitted))")
                .font(.caption)
                .foregroundStyle(Color.secondary)
            if let routes = area.routes {
                Text("Itineraries: \(routes)").font(.caption).foregroundStyle(Color.secondary)
            } else {
                Text("No itineraries: keep it again once our server can be reached").font(.caption).foregroundStyle(.orange)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    /// The whole line, and 3 km on each side of it.
    private func along(_ guide: Guide) -> Bounds? {
        Bounds(around: guide.line.flatMap { $0 })?.grown(by: 3000)
    }

    /// "About 18 km across".
    private func across(_ area: Bounds) -> String {
        let km = Int(((area.north - area.south) * TrackPoint.metresPerDegree / 1000).rounded())
        return String(localized: "About \(km) km across")
    }

    private func size(_ bytes: Int) -> String {
        Int64(bytes).formatted(.byteCount(style: .file))
    }
}
