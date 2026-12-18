import Charts
import SwiftUI
import VersantKit

/// The Record tab: the map with the trace growing on it, the line to follow, the numbers of the day, and start,
/// pause, finish or throw away.
struct RecordScreen: View {
    @Environment(AppModel.self) private var app
    @Environment(Recorder.self) private var recorder
    @Environment(LocationFeed.self) private var feed
    @Environment(Offline.self) private var offline

    /// The map keeps the position centred until the map is moved by hand.
    @State private var following = true
    /// The map turns with the direction of travel, so the line ahead points up the screen.
    @State private var headingUp = false
    @State private var style = MapStyle.satellite
    @State private var visible: Bounds?
    @State private var managingOffline = false
    @State private var panelHeight: CGFloat = 0
    /// The panel shows everything, or folds to one line to leave the map the screen.
    @State private var expanded = true
    @State private var saving = false
    @State private var pickingGuide = false
    @State private var confirmingDiscard = false

    var body: some View {
        ZStack(alignment: .bottom) {
            map.ignoresSafeArea(edges: .top)
            VStack(spacing: 8) {
                if recorder.phase == .idle {
                    topBar
                    guidance
                } else {
                    banner
                    topBar
                }
                Spacer(minLength: 0)
                panel
            }
        }
        .statusBarShade()
        .background(Theme.background)
        .sensoryFeedback(.impact(weight: .heavy), trigger: recorder.phase)
        .sheet(isPresented: $saving) { SaveSheet() }
        .sheet(isPresented: $pickingGuide) { GuidePicker() }
        .sheet(isPresented: $managingOffline) { OfflineSheet(visible: visible) }
        .discardConfirmation(isPresented: $confirmingDiscard) { app.discardRecording() }
        .onAppear {
            app.wantLocation()
            if app.options.saveSheet { saving = true }
            if app.options.pickGuide != nil { pickingGuide = true }
            if app.options.offlineSheet { managingOffline = true }
            #if DEBUG
            if app.options.pressStart {
                Task {
                    try? await Task.sleep(for: .seconds(4)) // the line framed whole first, as after choosing it
                    start()
                }
            }
            #endif
            if let asked = app.options.style.flatMap(MapStyle.init(rawValue:)) { style = asked }
            if !offline.online { style = .relief }
        }
        .onDisappear { app.releaseLocation() }
        // Apple's maps are blank without network: the relief drawn on the phone takes over.
        .onChange(of: offline.online) { _, online in
            if !online { style = .relief }
        }
    }

    // MARK: Map

    private static let guideColour = Color(RecordMap.guideColour)
    /// The line's blue, dark enough for white text on it.
    private static let bannerColour = Color(red: 0.04, green: 0.36, blue: 0.76)

    private var map: some View {
        RecordMap(style: style, guide: recorder.guide, segments: recorder.segments, fix: recorder.latest, headingUp: headingUp,
                  way: recorder.progress.map { recorder.isOffRoute ? $0.toward : $0.ahead ?? $0.toward },
                  framesGuide: recorder.phase == .idle, navigating: recorder.phase != .idle,
                  covered: UIEdgeInsets(top: recorder.guide == nil ? 100 : recorder.phase == .idle ? 150 : 210, left: 0,
                                        bottom: panelHeight, right: 0),
                  following: $following, visible: $visible)
    }

    /// Following a line, Start turns the screen into a navigation app's: the camera comes down to the walker, the way
    /// ahead up the screen, and the numbers fold to leave the map the room. Without one, it is a recorder's.
    private func start() {
        app.startRecording()
        following = true // back on the position, after looking at an itinerary
        expanded = recorder.guide == nil
        if recorder.guide != nil { headingUp = true }
    }

    // MARK: Top

    private var topBar: some View {
        HStack(alignment: .top) {
            gpsChip
            Spacer()
            VStack(spacing: 10) {
                Menu {
                    Picker("Map style", selection: $style) {
                        ForEach(MapStyle.allCases) { Label(String(localized: $0.label), systemImage: $0.symbol).tag($0) }
                    }
                } label: {
                    mapSymbol(style.symbol)
                }
                .accessibilityLabel("Map style")
                mapButton(offline.online ? "arrow.down.circle" : "wifi.slash", "Offline", on: !offline.online) { managingOffline = true }
                mapButton(headingUp ? "location.north.line.fill" : "location.north.line", "Turn the map with me", on: headingUp) {
                    headingUp.toggle()
                    following = true
                }
                if !following {
                    mapButton("location.fill", "Centre on my position") { following = true }
                }
            }
        }
        .padding(.horizontal, 14)
        .padding(.top, 6)
    }

    private var gpsChip: some View {
        let accuracy = recorder.latest?.accuracy
        let colour: Color = switch accuracy {
        case .some(0...12): .green
        case .some(12...40): .yellow
        case .some: .red
        case nil: .gray
        }
        return HStack(spacing: 7) {
            Circle().fill(colour).frame(width: 8, height: 8)
            if let accuracy, accuracy >= 0 {
                Text("GPS ±\(Int(accuracy.rounded())) m")
            } else {
                Text(feed.denied ? "Location is off" : "Looking for GPS")
            }
        }
        .font(.footnote.weight(.semibold))
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(.ultraThinMaterial, in: Capsule())
        .accessibilityElement(children: .combine)
    }

    private func mapButton(_ symbol: String, _ label: LocalizedStringKey, on: Bool = false, action: @escaping () -> Void) -> some View {
        Button(action: action) { mapSymbol(symbol, on: on) }
            .accessibilityLabel(label)
    }

    private func mapSymbol(_ symbol: String, on: Bool = false) -> some View {
        Image(systemName: symbol)
            .font(.system(size: 16, weight: .semibold))
            .frame(width: 44, height: 44)
            .background(on ? AnyShapeStyle(Theme.accent) : AnyShapeStyle(.ultraThinMaterial), in: Circle())
            .foregroundStyle(Color.primary)
    }

    /// Before the start, where the walker stands from the line followed: how far it is, or what is left of it.
    @ViewBuilder private var guidance: some View {
        if recorder.guide != nil, let progress = recorder.progress {
            let off = recorder.isOffRoute
            HStack(spacing: 8) {
                Image(systemName: off ? "exclamationmark.triangle.fill" : "point.topleft.down.to.point.bottomright.curvepath.fill")
                if off {
                    Text("The line is \(Format.distance(progress.offRoute)) away")
                } else {
                    VStack(alignment: .leading, spacing: 1) {
                        if let climb = progress.remainingAscent, climb >= 10 {
                            Text("\(Format.km(progress.remaining)) km left · \(Format.metres(climb)) m to climb")
                        } else {
                            Text("\(Format.km(progress.remaining)) km left")
                        }
                        arrival(progress)?.font(.caption.weight(.semibold)).opacity(0.8)
                    }
                    .lineLimit(1).minimumScaleFactor(0.8)
                }
                if off { TowardLine(bearing: progress.toward) }
            }
            .font(.subheadline.weight(.bold))
            .padding(.horizontal, 14)
            .padding(.vertical, 6)
            .frame(minHeight: 38)
            .background(Theme.background.opacity(0.85), in: Capsule())
            .overlay(Capsule().strokeBorder(Theme.hairline))
            .foregroundStyle(off ? AnyShapeStyle(.secondary) : AnyShapeStyle(.white))
            .accessibilityElement(children: .combine)
            .padding(.horizontal, 14)
        }
    }

    /// Once recording, the card a navigation app shows on top: which way to go on, and what is left. On the way to
    /// the line it says where the line is; only once it was reached is being away from it being lost.
    @ViewBuilder private var banner: some View {
        if recorder.guide != nil, let progress = recorder.progress {
            let off = recorder.isOffRoute, lost = off && recorder.joined
            HStack(spacing: 14) {
                TowardLine(bearing: off ? progress.toward : progress.ahead ?? progress.toward, named: false)
                    .font(.system(size: 32, weight: .bold))
                    .frame(width: 44)
                VStack(alignment: .leading, spacing: 2) {
                    if off {
                        (lost ? Text("Off the line") : Text("Join the line")).font(.title3.weight(.bold))
                        Text(verbatim: "\(Format.distance(progress.offRoute)) · \(Sight.compassPoint(progress.toward))")
                    } else {
                        Text("\(Format.km(progress.remaining)) km left").font(.title3.weight(.bold))
                        if let climb = progress.remainingAscent, climb >= 10 { Text("\(Format.metres(climb)) m to climb") }
                        arrival(progress)?.opacity(0.85)
                    }
                }
                .font(.subheadline.weight(.semibold))
                .lineLimit(1)
                .minimumScaleFactor(0.8)
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 12)
            .background(lost ? Color.red : Self.bannerColour, in: RoundedRectangle(cornerRadius: 22, style: .continuous))
            .foregroundStyle(.white)
            .shadow(color: .black.opacity(0.35), radius: 12, y: 4)
            .animation(.snappy, value: off)
            .accessibilityElement(children: .combine)
            .padding(.horizontal, 10)
        }
    }

    /// How long the rest of the line takes and when that ends, and which pace says so: a reading aid, not a promise.
    private func arrival(_ progress: RouteProgress) -> Text? {
        let pace = Pace(recorder.stats)
        let left = timeLeft(distance: progress.remaining, ascent: progress.remainingAscent, pace: pace)
        guard left >= 60 else { return nil }
        let time = Format.hours(left), there = (Date.now + left).formatted(date: .omitted, time: .shortened)
        return pace == nil ? Text("\(time) at a standard pace · there around \(there)")
            : Text("\(time) at your pace · there around \(there)")
    }

    /// The share sheet with a message for someone at home: the line, when to expect the walker back, when to call
    /// for help. Written again every minute, so the hours in it are those of the minute it is sent.
    private func tellSomeone(_ guide: Guide, @ViewBuilder label: () -> some View) -> some View {
        let label = label()
        return TimelineView(.everyMinute) { context in
            ShareLink(item: notice(guide, at: context.date)) { label }
        }
    }

    private func notice(_ guide: Guide, at now: Date) -> String {
        let departure = recorder.stats.start ?? now
        var back = departure + timeLeft(distance: recorder.guideLength ?? 0, ascent: recorder.guideAscent, pace: nil)
        if recorder.phase != .idle, let progress = recorder.progress {
            back = now + timeLeft(distance: progress.remaining, ascent: progress.remainingAscent, pace: Pace(recorder.stats))
        }
        // An itinerary of the catalogue has its page; a file or a drawn line has none.
        var page = guide.ref == "line" ? nil : URLComponents(url: app.options.web, resolvingAgainstBaseURL: false)
        page?.queryItems = [URLQueryItem(name: "doc", value: guide.ref)]
        return outingMessage(title: guide.title, distance: "\(Format.km(recorder.guideLength ?? 0)) km",
                             ascent: recorder.guideAscent.flatMap { $0 >= 10 ? "\(Format.metres($0)) m" : nil },
                             departure: departure, back: back, link: page?.url,
                             french: Bundle.main.preferredLocalizations.first == "fr") { $0.formatted(date: .omitted, time: .shortened) }
    }

    // MARK: Panel

    private var panel: some View {
        VStack(spacing: 14) {
            switch recorder.phase {
            case .idle: idlePanel
            case .recording, .paused: livePanel
            }
        }
        .padding(.horizontal, 16)
        .padding(.top, recorder.phase == .idle ? 16 : 8)
        .padding(.bottom, 16)
        .frame(maxWidth: .infinity)
        // The web app's dark surface over the blur: numbers stay readable on snow.
        .background(Theme.background.opacity(0.8), in: RoundedRectangle(cornerRadius: 30, style: .continuous))
        .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 30, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 30, style: .continuous).strokeBorder(Theme.hairline))
        .shadow(color: .black.opacity(0.45), radius: 24, y: 10)
        .padding(.horizontal, 10)
        .padding(.bottom, 8)
        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { panelHeight = $0 }
        .animation(.snappy, value: recorder.phase)
        .animation(.snappy, value: expanded)
    }

    @ViewBuilder private var idlePanel: some View {
        if feed.denied {
            VStack(spacing: 10) {
                Text("Rimaye needs your location to record a trace.")
                    .font(.subheadline)
                    .multilineTextAlignment(.center)
                Button("Open Settings") {
                    if let url = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(url) }
                }
                .buttonStyle(.borderedProminent)
            }
        } else {
            SportChips(recorder: recorder, inset: 16) // the panel's side padding
            if let guide = recorder.guide {
                HStack(spacing: 12) {
                    Image(systemName: "point.topleft.down.to.point.bottomright.curvepath.fill")
                        .font(.title3)
                        .foregroundStyle(Self.guideColour)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(guide.title).font(.subheadline.weight(.semibold)).lineLimit(1)
                        Text(guideSummary).font(.caption).foregroundStyle(.secondary)
                    }
                    Spacer(minLength: 0)
                    Button("Walk it the other way", systemImage: "arrow.uturn.backward.circle.fill") { recorder.guide = guide.reversed }
                        .labelStyle(.iconOnly)
                        .font(.title3)
                        .foregroundStyle(.secondary)
                    Button("Stop following", systemImage: "xmark.circle.fill") { recorder.guide = nil }
                        .labelStyle(.iconOnly)
                        .font(.title3)
                        .foregroundStyle(.secondary)
                }
                .card(padding: 12)
                tellSomeone(guide) { chip("person.wave.2.fill", Text("Tell someone")) }.foregroundStyle(.primary)
            } else {
                HStack(spacing: 8) {
                    // The itinerary open on the Map tab, or the line drawn there with Plan.
                    Button { app.web.takeLine() } label: {
                        if app.web.taking {
                            chip("map.fill", Text("Reading the line…"))
                        } else {
                            chip("map.fill", Text("Line from the map"))
                        }
                    }
                    .disabled(app.web.taking)
                    // Search, the lines followed before, a GPX file, a link from a computer.
                    Button { pickingGuide = true } label: { chip("square.and.arrow.down", Text("Other lines")) }
                        .fixedSize()
                }
                .foregroundStyle(.primary)
            }
            Button(action: start) {
                Text("Start")
                    .font(.system(size: 19, weight: .heavy))
                    .textCase(.uppercase)
                    .kerning(1)
                    .lineLimit(1)
                    .minimumScaleFactor(0.6) // "Démarrer" is longer than "Start"
                    .padding(.horizontal, 8)
                    .foregroundStyle(.white)
                    .frame(width: 92, height: 92)
                    .background(Theme.accent.gradient, in: Circle())
                    .padding(7)
                    .overlay(Circle().strokeBorder(Theme.accent.opacity(0.55), lineWidth: 2))
                    .padding(7)
                    .overlay(Circle().strokeBorder(Theme.accent.opacity(0.2), lineWidth: 2))
                    .shadow(color: Theme.accent.opacity(0.5), radius: 20, y: 6)
            }
            .accessibilityIdentifier("start")
        }
    }

    private var guideSummary: String {
        var parts = [String]()
        if let length = recorder.guideLength { parts.append("\(Format.km(length)) km") }
        if let climb = recorder.guideAscent, climb >= 10 { parts.append("↑ \(Format.metres(climb)) m") }
        return parts.joined(separator: " · ")
    }

    private func chip(_ symbol: String, _ text: Text) -> some View {
        HStack(spacing: 7) {
            Image(systemName: symbol)
            text.lineLimit(1).minimumScaleFactor(0.75)
        }
        .font(.subheadline.weight(.semibold))
        .padding(.horizontal, 14)
        .frame(height: 42)
        .frame(maxWidth: .infinity)
        .background(Theme.card, in: Capsule())
        .overlay(Capsule().strokeBorder(Theme.hairline))
    }

    @ViewBuilder private var livePanel: some View {
        let stats = recorder.stats
        let paused = recorder.phase == .paused
        Button { expanded.toggle() } label: {
            Capsule().fill(.white.opacity(0.3)).frame(width: 40, height: 5)
                .frame(maxWidth: .infinity)
                .frame(height: 28)
                .contentShape(Rectangle())
        }
        // Swiped like a sheet's handle: up for all the numbers, down for fewer.
        .simultaneousGesture(DragGesture(minimumDistance: 12).onEnded { drag in
            if abs(drag.translation.height) > abs(drag.translation.width) { expanded = drag.translation.height < 0 }
        })
        .accessibilityLabel(expanded ? "Show fewer numbers" : "Show all the numbers")
        if expanded {
            VStack(spacing: 2) {
                clock(size: 64)
                Text(paused ? "Paused" : "Time")
                    .font(.caption2.weight(.semibold))
                    .textCase(.uppercase)
                    .kerning(0.6)
                    .foregroundStyle(paused ? AnyShapeStyle(Theme.accent) : AnyShapeStyle(.secondary))
            }
            if let progress = recorder.progress, let length = recorder.guideLength, length > 0 {
                ProgressView(value: min(1, max(0, progress.along / length)))
                    .tint(Self.guideColour)
                    .accessibilityLabel("Progress along the line")
            }
            Grid(horizontalSpacing: 12, verticalSpacing: 14) {
                GridRow {
                    StatTile(label: "Distance", value: Format.km(stats.distance), unit: "km")
                    StatTile(label: "Ascent", value: Format.metres(stats.ascent), unit: "m")
                    StatTile(label: "Altitude", value: Format.metres(recorder.latest?.point.ele), unit: "m")
                }
                GridRow {
                    StatTile(label: "Speed", value: Format.kmh(paused ? 0 : recorder.latest?.speed ?? 0), unit: "km/h")
                    StatTile(label: "Climb rate", value: recorder.climbRate.map(Format.metres) ?? "–", unit: "m/h")
                    StatTile(label: "Descent", value: Format.metres(stats.descent), unit: "m")
                }
            }
            sparkline
            HStack(spacing: 10) {
                if paused {
                    Button {
                        if recorder.hasPoints { confirmingDiscard = true } else { app.discardRecording() }
                    } label: {
                        Image(systemName: "trash.fill")
                            .font(.headline)
                            .frame(width: 54, height: 54)
                            .background(Color.red.opacity(0.18), in: Circle())
                            .overlay(Circle().strokeBorder(Color.red.opacity(0.4)))
                    }
                    .foregroundStyle(.red)
                    .accessibilityLabel("Discard this recording")
                    bigButton("Resume", "play.fill", filled: false) { recorder.resume() }
                    bigButton("Finish", "flag.checkered", filled: true) { saving = true }
                } else {
                    bigButton("Pause", "pause.fill", filled: false) { recorder.pause() }
                    if let guide = recorder.guide {
                        tellSomeone(guide) {
                            Image(systemName: "person.wave.2.fill")
                                .font(.headline)
                                .frame(width: 54, height: 54)
                                .background(Theme.card, in: Circle())
                                .overlay(Circle().strokeBorder(Theme.hairline))
                        }
                        .foregroundStyle(.white)
                        .accessibilityLabel("Tell someone")
                    }
                }
            }
        } else {
            HStack(spacing: 14) {
                clock(size: 34)
                Spacer(minLength: 0)
                compact(Format.km(stats.distance), "km")
                compact(Format.metres(stats.ascent), "m ↑")
                Button { paused ? recorder.resume() : recorder.pause() } label: {
                    Image(systemName: paused ? "play.fill" : "pause.fill")
                        .font(.headline)
                        .frame(width: 46, height: 46)
                        .background(paused ? AnyShapeStyle(Theme.accent) : AnyShapeStyle(Theme.card), in: Circle())
                        .overlay(Circle().strokeBorder(Theme.hairline))
                }
                .foregroundStyle(.white)
                .accessibilityLabel(paused ? "Resume" : "Pause")
            }
        }
    }

    // The clock is read from the time, never counted, so it is right after an hour in a pocket.
    private func clock(size: CGFloat) -> some View {
        TimelineView(.periodic(from: .now, by: 1)) { context in
            Text(Format.clock(recorder.elapsed(at: context.date)))
                .font(Theme.number(size))
                .kerning(size > 40 ? -1.5 : -0.5)
                .foregroundStyle(recorder.phase == .paused ? .secondary : .primary)
        }
    }

    private func compact(_ value: String, _ unit: String) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 3) {
            Text(value).font(Theme.number(20))
            Text(unit).font(.caption2.weight(.semibold)).foregroundStyle(.secondary)
        }
    }

    /// The line followed, drawn small with the walker on it: what is still to climb, and where. Without a line
    /// with altitudes, the climb so far: the shape of the day at a glance.
    @ViewBuilder private var sparkline: some View {
        if let guide = recorder.guide, let length = recorder.guideLength, length > 0, recorder.guideAscent != nil {
            ahead(profile([guide.line.flatMap { $0 }], samples: 90), at: (recorder.progress?.along ?? 0) / length)
        } else {
            climbSoFar
        }
    }

    /// `fraction` is how much of the line is behind the walker.
    @ViewBuilder private func ahead(_ samples: [ProfileSample], at fraction: Double) -> some View {
        if let last = samples.last, let low = samples.map(\.ele).min(), let high = samples.map(\.ele).max(), high - low > 15 {
            let here = fraction * last.distance
            let spot = samples.min { abs($0.distance - here) < abs($1.distance - here) }
            Chart {
                ForEach(samples) { sample in
                    AreaMark(x: .value("Distance", sample.distance), yStart: .value("Floor", low), yEnd: .value("Altitude", sample.ele))
                        .foregroundStyle(LinearGradient(colors: [Self.guideColour.opacity(0.45), Self.guideColour.opacity(0.03)],
                                                        startPoint: .top, endPoint: .bottom))
                    LineMark(x: .value("Distance", sample.distance), y: .value("Altitude", sample.ele))
                        .foregroundStyle(Self.guideColour)
                        .lineStyle(StrokeStyle(lineWidth: 2, lineCap: .round, lineJoin: .round))
                }
                if let spot {
                    RuleMark(x: .value("Distance", spot.distance)).foregroundStyle(.white.opacity(0.5))
                    PointMark(x: .value("Distance", spot.distance), y: .value("Altitude", spot.ele))
                        .foregroundStyle(Theme.trace)
                        .symbolSize(90)
                }
            }
            .chartXAxis(.hidden)
            .chartYAxis(.hidden)
            .chartYScale(domain: low...high)
            .frame(height: 48)
            .accessibilityLabel("Elevation profile of the line, with your position")
        }
    }

    @ViewBuilder private var climbSoFar: some View {
        let samples = profile(recorder.segments, samples: 70)
        if samples.count > 8, let low = samples.map(\.ele).min(), let high = samples.map(\.ele).max(), high - low > 15 {
            Chart(samples) { sample in
                AreaMark(x: .value("Distance", sample.distance), yStart: .value("Floor", low), yEnd: .value("Altitude", sample.ele))
                    .foregroundStyle(LinearGradient(colors: [Theme.trace.opacity(0.5), Theme.trace.opacity(0.03)],
                                                    startPoint: .top, endPoint: .bottom))
                LineMark(x: .value("Distance", sample.distance), y: .value("Altitude", sample.ele))
                    .foregroundStyle(Theme.trace)
                    .lineStyle(StrokeStyle(lineWidth: 2, lineCap: .round, lineJoin: .round))
            }
            .chartXAxis(.hidden)
            .chartYAxis(.hidden)
            .chartYScale(domain: low...high)
            .frame(height: 40)
            .accessibilityLabel("Elevation profile")
        }
    }

    private func bigButton(_ title: LocalizedStringKey, _ symbol: String, filled: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Label(title, systemImage: symbol)
                .font(.headline)
                .lineLimit(1)
                .minimumScaleFactor(0.8)
                .frame(maxWidth: .infinity)
                .frame(height: 54)
                .background(filled ? AnyShapeStyle(Theme.accent) : AnyShapeStyle(Theme.card), in: Capsule())
                .overlay(Capsule().strokeBorder(Theme.hairline))
        }
        .foregroundStyle(.white)
    }
}

/// An arrow to the line from where the walker stands. Turned with the phone when its compass answers, so it points
/// the way to walk; else drawn as on a map with north up, which the compass point beside it says.
private struct TowardLine: View {
    @Environment(LocationFeed.self) private var feed
    let bearing: Double
    /// The compass point beside the arrow; left out where the text around says it.
    var named = true

    var body: some View {
        HStack(spacing: 4) {
            Image(systemName: "location.north.fill")
                // Not animated: from 359° to 1° an animation would spin it a whole turn. A reading every 3° is smooth.
                .rotationEffect(.degrees(bearing - (feed.heading ?? 0)))
            if named { Text(verbatim: Sight.compassPoint(bearing)) }
        }
        .padding(.leading, named ? 4 : 0)
        .onAppear { feed.watchHeading(true) }
        .onDisappear { feed.watchHeading(false) }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(verbatim: Sight.compassPoint(bearing)))
    }
}
