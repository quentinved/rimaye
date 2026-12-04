import SwiftUI
import VersantKit

/// The Peaks tab: hold the phone up and the summits, passes and huts in view get their names, where they stand.
/// The phone's attitude places them; a ridge in front hides them. Without a camera or motion sensors (the
/// simulator, or access refused) the view is turned with a finger instead.
struct PeaksScreen: View {
    @Environment(AppModel.self) private var app
    @Environment(Recorder.self) private var recorder
    @Environment(LocationFeed.self) private var feed
    @Environment(\.scenePhase) private var phase

    @State private var finder = PeakFinder()
    @State private var motion = MotionFeed()
    @State private var camera = Camera()
    /// Where the view looks when a finger turns it: compass bearing in degrees, pitch in radians.
    @State private var hand = (bearing: 150.0, pitch: 0.08)
    /// Degrees added to the compass, set by aligning it on a known summit: a phone's compass is easily 10° off.
    @State private var correction = 0.0
    @State private var dragStart: (bearing: Double, pitch: Double)?
    @State private var picked: PeakFinder.Seen?
    /// The tab is on screen: a tab not shown is still alive and still hears the scene change.
    @State private var shown = false
    /// The status bar's height.
    @State private var top: CGFloat = 0

    /// A name with a place on the screen: the dot on the summit and the box of its tag above it.
    private struct PlacedLabel: Identifiable {
        let seen: PeakFinder.Seen
        let spot: CGPoint
        let box: CGRect
        var id: Int { seen.id }
    }

    var body: some View {
        GeometryReader { geo in
            let size = geo.size
            let live = motion.attitude != nil
            let attitude = motion.attitude ?? Sight.Attitude(bearing: hand.bearing, pitch: hand.pitch)
            let focal = camera.state == .running
                ? camera.focal(width: size.width, height: size.height) : size.height / 2 / tan(Double.pi / 6)
            let aim = Sight.aim(of: attitude)
            let aimed = aimed(attitude, focal, size)
            ZStack {
                if camera.state == .running {
                    CameraPreview(session: camera.session)
                } else {
                    sky(horizon: horizon(attitude, focal, size))
                }
                Circle().strokeBorder(.white.opacity(0.9), lineWidth: 2)
                    .frame(width: 26, height: 26)
                    .shadow(color: .black.opacity(0.5), radius: 2)
                    .position(x: size.width / 2, y: size.height / 2)
                    .accessibilityHidden(true)
                // Lines first, names last: a line that crosses a lower name passes behind it.
                let labels = labels(attitude, focal, size, top: top, aimed: aimed)
                Path { path in
                    for label in labels {
                        path.move(to: label.spot)
                        path.addLine(to: CGPoint(x: label.spot.x, y: label.box.minY > label.spot.y ? label.box.minY : label.box.maxY))
                    }
                }
                .stroke(.white.opacity(0.8), lineWidth: 1.5)
                ForEach(labels) { label in
                    Circle().fill(Theme.accent).frame(width: 9, height: 9)
                        .overlay(Circle().strokeBorder(.white, lineWidth: 1.5))
                        .position(label.spot)
                }
                ForEach(labels) { label in
                    Button { picked = label.seen } label: { tag(label.seen, aimed: label.id == aimed?.id) }
                        .frame(width: label.box.width, height: label.box.height)
                        .position(x: label.box.midX, y: label.box.midY)
                }
            }
            .frame(width: size.width, height: size.height)
            .clipped()
            .contentShape(Rectangle())
            .gesture(DragGesture(minimumDistance: 4).onChanged { drag in
                // With the phone's sensors on, the names stay on their mountains: only a hand-turned view moves.
                guard !live else { return }
                let start = dragStart ?? (hand.bearing, hand.pitch)
                dragStart = start
                let degrees = Double(drag.translation.width) / focal * 180 / .pi
                hand.bearing = (start.bearing - degrees + 360).truncatingRemainder(dividingBy: 360)
                hand.pitch = max(-0.6, min(0.9, start.pitch + Double(drag.translation.height) / focal))
            }.onEnded { _ in dragStart = nil })
            .overlay(alignment: .top) { header(aim: aim, live: live).padding(.top, top) }
            .overlay(alignment: .bottom) { footer(live: live, aimed: aimed) }
        }
        // The view runs up under the status bar, as a camera does; the names and the header stay below it. Its height
        // is read out here: inside, the safe area is gone.
        .ignoresSafeArea(edges: .top)
        .background { Color.clear.onGeometryChange(for: CGFloat.self) { $0.safeAreaInsets.top } action: { top = $0 } }
        .statusBarShade()
        .background(.black)
        .sheet(item: $picked) { seen in
            PeakSheet(seen: seen, eye: finder.eye, align: motion.attitude == nil ? nil : { align(on: seen) })
        }
        .task(id: recorder.latest?.point) {
            if let fix = recorder.latest { await finder.look(from: fix) }
        }
        #if DEBUG
        .onChange(of: finder.seen.count) {
            if let index = app.options.peak, picked == nil, finder.seen.indices.contains(index) { picked = finder.seen[index] }
        }
        #endif
        .onAppear {
            if let bearing = app.options.bearing { hand.bearing = bearing }
            shown = true
            app.wantLocation()
            wake()
        }
        .onDisappear {
            shown = false
            motion.stop()
            camera.stop()
            app.releaseLocation()
        }
        // A locked phone keeps recording, but the camera and the sensors wait for the screen to come back.
        .onChange(of: phase) {
            guard shown else { return }
            if phase == .active {
                wake()
            } else {
                motion.stop()
                camera.stop()
            }
        }
    }

    private func wake() {
        motion.start()
        if !app.options.demo { Task { await camera.start() } } // the demo never asks for the camera
    }

    // MARK: Placing the labels

    /// The names that fit, the one aimed at first, then the best known: a label that would cover one already
    /// placed moves a row away, and is left out when there is no room there either.
    /// `top` is the status bar's height: the header and the names keep below it.
    private func labels(_ attitude: Sight.Attitude, _ focal: Double, _ size: CGSize, top: Double,
                        aimed: PeakFinder.Seen?) -> [PlacedLabel] {
        var placed: [PlacedLabel] = []
        let order = [aimed].compactMap(\.self) + finder.seen.filter { $0.id != aimed?.id }
        // Below the header, which is about 66 points tall.
        let ceiling = top + 74
        for seen in order where placed.count < 14 {
            let direction = Sight.direction(bearing: seen.bearing + correction, elevation: seen.elevation)
            guard let p = Sight.project(direction, attitude: attitude, focal: focal, width: size.width, height: size.height),
                  p.x > 8, p.x < size.width - 8, p.y > ceiling + 4, p.y < size.height - 90 else { continue }
            // As wide as the longer of its two lines: the name, or "3,856 m · 16.4 km" in smaller type.
            let detail = Double(Self.detail(seen).count) * 6.5 + 22
            let width = min(190, max(92, Double(seen.peak.name.count) * 7.6 + 26, detail))
            let x = min(max(p.x - width / 2, 6), size.width - width - 6)
            // Above the summit, or below it when it stands too high on the screen for a name above.
            let above = p.y - 76 > ceiling
            for row in 0..<4 {
                let y = above ? p.y - 76 - Double(row) * 48 : p.y + 34 + Double(row) * 48
                let box = CGRect(x: x, y: y, width: width, height: 42)
                guard box.minY > ceiling, box.maxY < size.height - 110 else { break }
                if !placed.contains(where: { $0.box.insetBy(dx: -4, dy: -3).intersects(box) }) {
                    placed.append(PlacedLabel(seen: seen, spot: CGPoint(x: p.x, y: p.y), box: box))
                    break
                }
            }
        }
        return placed
    }

    /// The place the middle of the screen points at: the one on the screen nearest its centre line, within 40
    /// points (about 4°). Its label may not have fitted: it is named anyway.
    private func aimed(_ attitude: Sight.Attitude, _ focal: Double, _ size: CGSize) -> PeakFinder.Seen? {
        var best: (seen: PeakFinder.Seen, off: Double)?
        for seen in finder.seen {
            let direction = Sight.direction(bearing: seen.bearing + correction, elevation: seen.elevation)
            guard let p = Sight.project(direction, attitude: attitude, focal: focal, width: size.width, height: size.height),
                  p.y > 0, p.y < size.height else { continue }
            let off = abs(p.x - size.width / 2)
            if off < 40, off < best?.off ?? .infinity { best = (seen, off) }
        }
        return best?.seen
    }

    /// Turns the compass so this place stands where the middle of the screen points now.
    private func align(on seen: PeakFinder.Seen) {
        guard let attitude = motion.attitude else { return }
        correction = Sight.turn(from: seen.bearing, to: Sight.aim(of: attitude).bearing)
    }

    private func horizon(_ attitude: Sight.Attitude, _ focal: Double, _ size: CGSize) -> Double {
        let aim = Sight.aim(of: attitude)
        return Sight.project(Sight.direction(bearing: aim.bearing, elevation: 0), attitude: attitude, focal: focal,
                             width: size.width, height: size.height)?.y ?? (aim.pitch > 0 ? size.height : 0)
    }

    private static func detail(_ seen: PeakFinder.Seen) -> String {
        "\(Format.metres(seen.peak.ele)) m · \(Format.km(seen.distance)) km"
    }

    private func tag(_ seen: PeakFinder.Seen, aimed: Bool) -> some View {
        VStack(spacing: 1) {
            Text(seen.peak.name)
                .font(.footnote.weight(.bold))
                .lineLimit(1)
                .minimumScaleFactor(0.7)
            Text(verbatim: Self.detail(seen))
                .font(.caption2.weight(.semibold))
                .foregroundStyle(.white.opacity(0.75))
                .lineLimit(1)
                .minimumScaleFactor(0.8)
        }
        .padding(.horizontal, 8)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(aimed ? AnyShapeStyle(Theme.accent) : AnyShapeStyle(Theme.background.opacity(0.92)),
                    in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous)
            .strokeBorder(seen.peak.kind == .summit ? Theme.accent.opacity(0.9) : .white.opacity(0.35), lineWidth: 1))
        .foregroundStyle(.white)
        .accessibilityElement(children: .combine)
    }

    // MARK: Around the view

    /// What stands in for the camera: a dusk sky over dark ground, split at the true horizon.
    private func sky(horizon: Double) -> some View {
        GeometryReader { geo in
            VStack(spacing: 0) {
                LinearGradient(colors: [
                    Color(red: 0.05, green: 0.08, blue: 0.2),
                    Color(red: 0.32, green: 0.36, blue: 0.55),
                    Color(red: 0.95, green: 0.62, blue: 0.45),
                ], startPoint: .top, endPoint: .bottom)
                    .frame(height: max(0, min(geo.size.height, horizon)))
                LinearGradient(colors: [Color(red: 0.1, green: 0.11, blue: 0.14), Theme.background], startPoint: .top, endPoint: .bottom)
            }
        }
        .accessibilityHidden(true)
    }

    private func header(aim: (bearing: Double, pitch: Double), live: Bool) -> some View {
        HStack(alignment: .top) {
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: "\(Sight.compassPoint(aim.bearing)) \(Int(aim.bearing.rounded()))°")
                    .font(Theme.number(24))
                if let eye = finder.eye, let ele = eye.ele {
                    Text("You are at \(Format.metres(ele)) m").font(.caption.weight(.semibold)).foregroundStyle(.white.opacity(0.75))
                }
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 9)
            .background(Theme.background.opacity(0.78), in: RoundedRectangle(cornerRadius: 16, style: .continuous))
            Spacer()
            if correction != 0 {
                Button("Compass reset", systemImage: "arrow.counterclockwise") { correction = 0 }
                    .labelStyle(.iconOnly)
                    .font(.system(size: 16, weight: .semibold))
                    .frame(width: 44, height: 44)
                    .background(Theme.background.opacity(0.78), in: Circle())
            }
        }
        .foregroundStyle(.white)
        .padding(.horizontal, 14)
        .padding(.top, 6)
    }

    @ViewBuilder private func footer(live: Bool, aimed: PeakFinder.Seen?) -> some View {
        VStack(spacing: 6) {
            if let aimed, camera.state != .denied {
                Button { picked = aimed } label: {
                    VStack(spacing: 2) {
                        Text(aimed.peak.name).font(.headline).lineLimit(1).minimumScaleFactor(0.7)
                        Text(verbatim: "\(Format.metres(aimed.peak.ele)) m · \(Format.km(aimed.distance)) km")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(.white.opacity(0.75))
                    }
                    .frame(maxWidth: .infinity)
                }
            } else {
                Group {
                    if recorder.latest == nil {
                        Text(feed.denied ? "Rimaye needs your location to name what you see." : "Looking for GPS")
                    } else if finder.working && finder.eye == nil {
                        Text("Reading the terrain around you")
                    } else if finder.seen.isEmpty {
                        Text("No summit of the list in view from here.")
                    } else if camera.state == .denied {
                        Text("Camera access is off: slide to look around, or allow it in Settings.")
                    } else if !live {
                        Text("Slide to look around. Tap a name for details.")
                    } else {
                        Text("Aim the middle of the screen at a mountain to read its name. Tap a name for details.")
                    }
                }
                .font(.footnote.weight(.semibold))
                .multilineTextAlignment(.center)
            }
            if !finder.hasTerrain, finder.eye != nil {
                Text("Terrain not loaded (no network): summits hidden behind a ridge are named too.")
                    .font(.caption2)
                    .multilineTextAlignment(.center)
            }
            Text("Summits, passes and huts: Camptocamp, CC BY-SA").font(.caption2).foregroundStyle(.white.opacity(0.6))
        }
        .foregroundStyle(.white)
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
        .frame(maxWidth: .infinity)
        .background(Theme.background.opacity(0.78), in: RoundedRectangle(cornerRadius: 18, style: .continuous))
        .padding(.horizontal, 10)
        .padding(.bottom, 8)
    }
}

/// One summit, pass or hut: where it is from here, and where to read more.
private struct PeakSheet: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    let seen: PeakFinder.Seen
    let eye: TrackPoint?
    /// Turns the compass so this place sits in the middle of the screen; nil without motion sensors.
    let align: (() -> Void)?

    var body: some View {
        let peak = seen.peak
        VStack(alignment: .leading, spacing: 18) {
            VStack(alignment: .leading, spacing: 4) {
                Group {
                    switch peak.kind {
                    case .summit: Text("Summit")
                    case .pass: Text("Pass")
                    case .hut: Text("Hut")
                    }
                }
                .font(.caption.weight(.semibold))
                .textCase(.uppercase)
                .kerning(0.6)
                .foregroundStyle(Theme.accent)
                Text(peak.name).font(.system(size: 28, weight: .bold)).kerning(-0.5)
            }
            Grid(horizontalSpacing: 12, verticalSpacing: 16) {
                GridRow {
                    StatTile(label: "Altitude", value: Format.metres(peak.ele), unit: "m")
                    StatTile(label: "Distance", value: Format.km(seen.distance), unit: "km")
                }
                GridRow {
                    StatTile(label: "Direction", value: "\(Sight.compassPoint(seen.bearing)) \(Int(seen.bearing.rounded()))°")
                    if let ele = eye?.ele {
                        let above = peak.ele - ele
                        StatTile(label: above >= 0 ? "Above you" : "Below you", value: Format.metres(abs(above)), unit: "m")
                    }
                }
            }
            .card()
            if peak.routes > 0 {
                Text("Camptocamp itineraries: \(peak.routes)").font(.subheadline).foregroundStyle(.secondary)
            }
            VStack(spacing: 10) {
                Button {
                    app.web.fly(lat: peak.lat, lon: peak.lon)
                    app.tab = .map
                    dismiss()
                } label: {
                    ActionLabel(title: "See on the 3D map", symbol: "mountain.2.fill", filled: true)
                }
                Link(destination: peak.page) { ActionLabel(title: "Open on Camptocamp", symbol: "safari", filled: false) }
                if let align {
                    Button {
                        align()
                        dismiss()
                    } label: {
                        ActionLabel(title: "Align the compass on it", symbol: "scope", filled: false)
                    }
                    Text("Aim the middle of the screen at it first: the other names then fall on their peaks.")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                        .multilineTextAlignment(.center)
                }
            }
            .foregroundStyle(.white)
            Spacer(minLength: 0)
        }
        .padding(20)
        .presentationDetents([.medium])
        .presentationDragIndicator(.visible)
    }
}
