import AuthenticationServices
import Charts
import MapKit
import SwiftUI
import VersantKit

/// One activity: its trace on the map, its numbers, its elevation profile, and the ways out (GPX, the 3D map).
struct ActivityScreen: View {
    @Environment(AppModel.self) private var app
    @Environment(ActivityStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @Environment(\.webAuthenticationSession) private var signIn
    let activity: Activity

    @State private var segments: Segments = []
    @State private var samples: [ProfileSample] = []
    @State private var gpx: URL?
    @State private var failure: String?
    /// Kilometres from the start, under the finger on the profile.
    @State private var scrub: Double?
    @State private var renaming = false
    @State private var newName = ""
    @State private var confirmingDelete = false
    @State private var sendingToStrava = false
    /// Debug: `-sendToStrava` presses the button by itself.
    @State private var pressSend = false

    private var picked: ProfileSample? {
        guard let scrub else { return nil }
        return samples.min { abs($0.distance / 1000 - scrub) < abs($1.distance / 1000 - scrub) }
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                map
                VStack(alignment: .leading, spacing: 16) {
                    header
                    numbers
                    if samples.count > 1 { profileCard }
                    actions
                    if let failure { Text(failure).font(.footnote).foregroundStyle(.red) }
                }
                .padding(.horizontal, 16)
            }
            .padding(.bottom, 24)
        }
        .defaultScrollAnchor(app.options.bottom ? .bottom : .top)
        .background(Theme.background)
        .ignoresSafeArea(edges: .top)
        .toolbar {
            Menu("More", systemImage: "ellipsis.circle") {
                Button("Rename", systemImage: "pencil") {
                    newName = activity.name
                    renaming = true
                }
                Picker("Sport", selection: Binding(get: { activity.sport }, set: { sport in change { $0.sport = sport } })) {
                    ForEach(Sport.allCases) { Label(String(localized: $0.label), systemImage: $0.symbol).tag($0) }
                }
                .pickerStyle(.menu)
                if StravaLink.connected {
                    Button("Disconnect Strava", systemImage: "xmark.circle") { disconnectStrava() }
                }
                Button("Delete", systemImage: "trash", role: .destructive) { confirmingDelete = true }
            }
        }
        .alert("Rename", isPresented: $renaming) {
            TextField("Name", text: $newName)
            Button("Cancel", role: .cancel) {}
            Button("Save") {
                let name = newName.trimmingCharacters(in: .whitespaces)
                if !name.isEmpty { change { $0.name = name } }
            }
        }
        .confirmationDialog("Delete this activity?", isPresented: $confirmingDelete, titleVisibility: .visible) {
            Button("Delete", role: .destructive) {
                store.delete(activity)
                dismiss()
            }
        } message: {
            Text("The trace will be deleted for good. Export it as GPX first if you want a copy.")
        }
        .task(id: activity) {
            load()
            #if DEBUG
            if app.options.sendToStrava, activity.strava == nil, !pressSend {
                try? await Task.sleep(for: .seconds(3)) // Strava's page opens over a screen that is up
                pressSend = true
            }
            #endif
        }
        .onChange(of: pressSend) { if let gpx { sendToStrava(gpx) } }
    }

    private func load() {
        do {
            if segments.isEmpty {
                segments = try store.segments(of: activity)
                samples = profile(segments)
            }
            gpx = try store.gpxFile(for: activity) // it carries the name and the sport, so made again when they change
        } catch {
            failure = String(localized: "The trace of this activity could not be read.")
        }
    }

    private func change(_ edit: (inout Activity) -> Void) {
        var edited = activity
        edit(&edited)
        do { try store.update(edited) } catch { failure = error.localizedDescription }
    }

    private func sendToStrava(_ gpx: URL) {
        sendingToStrava = true
        failure = nil
        Task {
            defer { sendingToStrava = false }
            do {
                let id = try await StravaLink.send(activity, gpx: gpx, server: app.options.server, strava: app.options.strava, signIn: signIn)
                change { $0.strava = id }
            } catch let error as ASWebAuthenticationSessionError where error.code == .canceledLogin {
                // Strava's page was closed: nothing to say.
            } catch {
                failure = error.localizedDescription
            }
        }
    }

    private func disconnectStrava() {
        store.forgetStrava()
        Task {
            do { try await StravaLink.disconnect(server: app.options.server, strava: app.options.strava) } catch {
                failure = String(localized: "Strava could not be told. Remove Rimaye from My Apps in Strava's settings.")
            }
        }
    }

    // MARK: Pieces

    private var map: some View {
        Map(initialPosition: .automatic) {
            ForEach(Array(segments.enumerated()), id: \.offset) { _, segment in
                MapPolyline(coordinates: segment.map(\.coordinate))
                    .stroke(Theme.trace, style: StrokeStyle(lineWidth: 4, lineCap: .round, lineJoin: .round))
            }
            if let start = segments.first?.first, let end = segments.last?.last {
                Annotation(String(localized: "Departure"), coordinate: start.coordinate, anchor: .center) { dot(.green) }
                Annotation(String(localized: "Arrival"), coordinate: end.coordinate, anchor: .center) { dot(.white) }
            }
            if let picked {
                Annotation("", coordinate: picked.point.coordinate, anchor: .center) {
                    Circle().fill(Theme.trace).frame(width: 16, height: 16)
                        .overlay(Circle().strokeBorder(.white, lineWidth: 3))
                }
            }
        }
        .mapStyle(.hybrid(elevation: .realistic))
        .frame(height: 380)
        .id(segments.count) // the automatic framing is worked out once: after the trace is in
        .overlay(alignment: .bottom) {
            LinearGradient(colors: [.clear, Theme.background], startPoint: .top, endPoint: .bottom)
                .frame(height: 60)
                .allowsHitTesting(false)
        }
    }

    private func dot(_ colour: Color) -> some View {
        Circle().fill(colour).frame(width: 12, height: 12)
            .overlay(Circle().strokeBorder(.black.opacity(0.6), lineWidth: 2))
    }

    private var header: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(activity.name).font(.system(size: 28, weight: .bold)).kerning(-0.5)
            Label {
                Text(String(localized: activity.sport.label)) + Text(" · ")
                    + Text(activity.start, format: .dateTime.weekday(.abbreviated).day().month(.abbreviated).year().hour().minute())
            } icon: {
                Image(systemName: activity.sport.symbol).foregroundStyle(Theme.accent)
            }
            .font(.subheadline)
            .lineLimit(1)
            .minimumScaleFactor(0.8)
            .foregroundStyle(.secondary)
        }
    }

    private var numbers: some View {
        let stats = activity.stats
        return Grid(horizontalSpacing: 12, verticalSpacing: 18) {
            GridRow {
                StatTile(label: "Distance", value: Format.km(stats.distance), unit: "km", size: 30)
                StatTile(label: "Ascent", value: Format.metres(stats.ascent), unit: "m", size: 30)
                StatTile(label: "Descent", value: Format.metres(stats.descent), unit: "m", size: 30)
            }
            if stats.elapsed > 0 {
                GridRow {
                    StatTile(label: "Moving time", value: Format.clock(stats.moving))
                    StatTile(label: "Total time", value: Format.clock(stats.elapsed))
                    StatTile(label: "Climb rate", value: Format.metres(stats.ascentRate), unit: "m/h")
                }
            }
            GridRow {
                StatTile(label: "Highest", value: Format.metres(stats.maxEle), unit: "m")
                StatTile(label: "Lowest", value: Format.metres(stats.minEle), unit: "m")
                if stats.elapsed > 0 {
                    StatTile(label: "Average speed", value: Format.kmh(stats.averageSpeed), unit: "km/h")
                } else {
                    Color.clear.frame(height: 1)
                }
            }
        }
        .card()
    }

    private var profileCard: some View {
        let low = (samples.map(\.ele).min() ?? 0), high = (samples.map(\.ele).max() ?? 0)
        let floor = low - max(20, (high - low) * 0.1)
        return VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .firstTextBaseline) {
                Text("Elevation")
                    .font(.caption.weight(.semibold))
                    .textCase(.uppercase)
                    .kerning(0.6)
                    .foregroundStyle(.secondary)
                Spacer()
                if let picked {
                    Text("\(Format.km(picked.distance)) km · \(Format.metres(picked.ele)) m")
                        .font(.footnote.weight(.semibold).monospacedDigit())
                } else {
                    Text("Slide a finger along the profile").font(.footnote).foregroundStyle(.tertiary)
                }
            }
            Chart {
                ForEach(samples) { sample in
                    AreaMark(x: .value("Distance", sample.distance / 1000), yStart: .value("Floor", floor),
                             yEnd: .value("Altitude", sample.ele))
                        .foregroundStyle(LinearGradient(colors: [Theme.trace.opacity(0.45), Theme.trace.opacity(0.02)],
                                                        startPoint: .top, endPoint: .bottom))
                    LineMark(x: .value("Distance", sample.distance / 1000), y: .value("Altitude", sample.ele))
                        .foregroundStyle(Theme.trace)
                        .lineStyle(StrokeStyle(lineWidth: 2, lineCap: .round, lineJoin: .round))
                }
                if let picked {
                    RuleMark(x: .value("Distance", picked.distance / 1000)).foregroundStyle(.white.opacity(0.5))
                    PointMark(x: .value("Distance", picked.distance / 1000), y: .value("Altitude", picked.ele)).foregroundStyle(.white)
                }
            }
            .chartYScale(domain: floor...(high + max(20, (high - low) * 0.1)))
            .chartXSelection(value: $scrub)
            .chartXAxis {
                AxisMarks(values: .automatic(desiredCount: 5)) { value in
                    AxisValueLabel {
                        if let km = value.as(Double.self) { Text("\(km.formatted(.number.precision(.fractionLength(0...1)))) km") }
                    }
                }
            }
            .chartYAxis {
                AxisMarks(position: .leading, values: .automatic(desiredCount: 4)) { _ in
                    AxisGridLine().foregroundStyle(Theme.hairline)
                    AxisValueLabel()
                }
            }
            .frame(height: 180)
            .accessibilityLabel("Elevation profile")
        }
        .card()
    }

    private var actions: some View {
        VStack(spacing: 10) {
            if let gpx {
                ShareLink(item: gpx) { ActionLabel(title: "Export GPX", symbol: "square.and.arrow.up", filled: true) }
            }
            Button {
                do { try app.showIn3D(activity) } catch { failure = error.localizedDescription }
            } label: {
                ActionLabel(title: "See on the 3D map", symbol: "mountain.2.fill", filled: false)
            }
            if let id = activity.strava {
                // Strava's terms: these words, told apart as a link by its orange.
                Link("View on Strava", destination: StravaLink.page(of: id))
                    .font(.headline)
                    .foregroundStyle(Color(red: 0xFC / 255, green: 0x52 / 255, blue: 0))
                    .frame(height: 44)
            } else if let gpx {
                Button { sendToStrava(gpx) } label: {
                    ActionLabel(title: sendingToStrava ? "Sending to Strava…" : "Send to Strava", symbol: "arrow.up.forward", filled: false)
                }
                .disabled(sendingToStrava)
                Text("Rimaye asks Strava for one right: adding activities. The GPX file goes straight from this phone to Strava. To take it back: More, Disconnect Strava.")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
            }
        }
        .foregroundStyle(.white)
    }
}
