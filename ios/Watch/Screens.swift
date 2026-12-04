import SwiftUI
import VersantKit

struct RootScreen: View {
    @Environment(WatchModel.self) private var model
    @Environment(Recorder.self) private var recorder
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        Group {
            if recorder.phase == .idle { StartScreen() } else { LiveScreen() }
        }
        .onChange(of: scenePhase, initial: true) { _, phase in
            if phase == .active { model.wake() } else { model.rest() }
        }
    }
}

/// Before the day starts: the line the iPhone sent, the sport, one button.
private struct StartScreen: View {
    @Environment(WatchModel.self) private var model
    @Environment(Recorder.self) private var recorder
    @State private var pickingSport = false

    var body: some View {
        VStack(spacing: 6) {
            line
            Spacer(minLength: 0)
            Button { pickingSport = true } label: {
                Label { Text(recorder.sport.label) } icon: { Image(systemName: recorder.sport.symbol) }
                    .font(.footnote.weight(.semibold))
                    .frame(maxWidth: .infinity)
                    .frame(height: 30)
                    .background(Theme.card, in: Capsule())
            }
            Button(action: model.start) {
                Text("Start")
                    .font(.headline)
                    .frame(maxWidth: .infinity)
                    .frame(height: 44)
                    .background(Theme.accent, in: Capsule())
            }
            if !model.store.activities.isEmpty {
                Text("Waiting for the iPhone: \(model.store.activities.count)")
                    .font(.caption2)
                    .foregroundStyle(.secondary)
            }
        }
        .buttonStyle(.plain)
        .padding(.horizontal, 8)
        .sheet(isPresented: $pickingSport) { SportList() }
    }

    @ViewBuilder private var line: some View {
        if let guide = recorder.guide {
            VStack(alignment: .leading, spacing: 3) {
                TraceShape(points: guide.line.flatMap { $0 }.map { [$0.lat, $0.lon] })
                    .stroke(Theme.trace, style: StrokeStyle(lineWidth: 2, lineCap: .round, lineJoin: .round))
                    .frame(height: 38)
                    .frame(maxWidth: .infinity)
                Text(guide.title)
                    .font(.footnote.weight(.semibold))
                    .lineLimit(2)
                Text(measure)
                    .font(.caption2)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                    .minimumScaleFactor(0.8)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        } else {
            VStack(spacing: 4) {
                Image(systemName: "point.topleft.down.to.point.bottomright.curvepath")
                    .font(.title3)
                    .foregroundStyle(.secondary)
                Text("No line to follow yet").font(.footnote.weight(.semibold))
                Text("Choose one in Rimaye on the iPhone: it comes here.")
                    .font(.caption2)
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
            }
        }
    }

    /// "8.4 km · ↑ 1250 m", then how far the line is while the walker is not on it yet.
    private var measure: String {
        var parts: [String] = []
        if let length = recorder.guideLength { parts.append("\(Format.km(length)) km") }
        if let ascent = recorder.guideAscent { parts.append("↑ \(Format.metres(ascent)) m") }
        var text = parts.joined(separator: " · ")
        if let progress = recorder.progress, progress.offRoute > 60 {
            text = String(localized: "The line is \(Format.distance(progress.offRoute)) away")
        }
        return text
    }
}

private struct SportList: View {
    @Environment(Recorder.self) private var recorder
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        ScrollView {
            VStack(spacing: 4) {
                ForEach(Sport.allCases) { sport in
                    Button {
                        recorder.sport = sport
                        dismiss()
                    } label: {
                        Label { Text(sport.label) } icon: { Image(systemName: sport.symbol) }
                            .font(.footnote.weight(.semibold))
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(.horizontal, 12)
                            .frame(height: 38)
                            .background(sport == recorder.sport ? AnyShapeStyle(Theme.accent) : AnyShapeStyle(Theme.card),
                                        in: Capsule())
                    }
                }
            }
            .buttonStyle(.plain)
            .padding(.horizontal, 8)
        }
    }
}

/// The day under way, three pages to turn: the numbers, the line, the buttons.
private struct LiveScreen: View {
    // `-page 1` at launch opens on the line, for a screenshot: launch arguments are read as defaults.
    @State private var page = UserDefaults.standard.integer(forKey: "page")

    var body: some View {
        TabView(selection: $page) {
            NumbersPage().tag(0)
            LinePage().tag(1)
            ControlsPage().tag(2)
        }
        #if os(watchOS)
        .tabViewStyle(.verticalPage)
        #else
        .tabViewStyle(.page(indexDisplayMode: .never)) // a watch draws its dots along the edge, a phone over the page
        #endif
    }
}

private struct NumbersPage: View {
    @Environment(Recorder.self) private var recorder

    var body: some View {
        let paused = recorder.phase == .paused
        VStack(alignment: .leading, spacing: 8) {
            VStack(alignment: .leading, spacing: 0) {
                TimelineView(.periodic(from: .now, by: 1)) { context in
                    Text(Format.clock(recorder.elapsed(at: context.date)))
                        .font(Theme.number(40))
                        .kerning(-1)
                        .foregroundStyle(paused ? AnyShapeStyle(Theme.trace) : AnyShapeStyle(.primary))
                        .lineLimit(1)
                        .minimumScaleFactor(0.7)
                }
                if paused {
                    Text("Paused").font(.caption2.weight(.semibold)).foregroundStyle(Theme.trace)
                }
            }
            HStack(alignment: .top) {
                StatTile(label: "Distance", value: Format.km(recorder.stats.distance), unit: "km", size: 22)
                StatTile(label: "Ascent", value: Format.metres(recorder.stats.ascent), unit: "m", size: 22)
            }
            HStack(alignment: .top) {
                StatTile(label: "Altitude", value: Format.metres(recorder.latest?.point.ele), unit: "m", size: 22)
                StatTile(label: "Climb rate", value: recorder.climbRate.map(Format.metres) ?? "–", unit: "m/h", size: 22)
            }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 10)
    }
}

/// Where the line goes from here: the walker in the middle, the way they go at the top. A tap looks further out.
private struct LinePage: View {
    @Environment(WatchModel.self) private var model
    @Environment(Recorder.self) private var recorder
    /// Metres from the walker to the edge of the screen.
    @State private var radius = 300.0

    var body: some View {
        LineMap(line: recorder.guide?.line ?? [], trace: recorder.segments, here: recorder.latest?.point, up: model.up,
                radius: radius)
            .overlay(alignment: .topLeading) {
                Text(Format.distance(radius))
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(.secondary)
                    .padding(.leading, 10)
            }
            .overlay(alignment: .bottom) { banner }
            .contentShape(Rectangle())
            .onTapGesture { radius = radius >= 2400 ? 150 : radius * 2 }
            #if os(watchOS)
            .focusable()
            .digitalCrownRotation($radius, from: 100, through: 5000, by: 50, sensitivity: .medium, isContinuous: false,
                                  isHapticFeedbackEnabled: true)
            #endif
    }

    /// What is left, or how far the line is and which way.
    @ViewBuilder private var banner: some View {
        if let progress = recorder.progress {
            HStack(spacing: 5) {
                if recorder.isOffRoute {
                    Image(systemName: "arrow.up")
                        .font(.footnote.weight(.bold))
                        .rotationEffect(.degrees(progress.toward - model.up))
                    Text("Off the line · \(Format.distance(progress.offRoute))")
                } else if let climb = progress.remainingAscent {
                    Text("\(Format.km(progress.remaining)) km left · \(Format.metres(climb)) m to climb")
                } else {
                    Text("\(Format.km(progress.remaining)) km left")
                }
            }
            .font(.caption.weight(.semibold))
            .lineLimit(1)
            .minimumScaleFactor(0.7)
            .padding(.horizontal, 10)
            .frame(height: 26)
            .background(recorder.isOffRoute ? AnyShapeStyle(Color.red) : AnyShapeStyle(.ultraThinMaterial), in: Capsule())
            .padding(.horizontal, 6)
            .padding(.bottom, 2)
        }
    }
}

private struct ControlsPage: View {
    @Environment(WatchModel.self) private var model
    @Environment(Recorder.self) private var recorder
    @State private var discarding = false

    var body: some View {
        let paused = recorder.phase == .paused
        VStack(spacing: 6) {
            Button(action: model.togglePause) {
                Label(paused ? "Resume" : "Pause", systemImage: paused ? "play.fill" : "pause.fill")
                    .font(.headline)
                    .frame(maxWidth: .infinity)
                    .frame(height: 44)
                    .background(paused ? AnyShapeStyle(Theme.accent) : AnyShapeStyle(Theme.card), in: Capsule())
            }
            Button(action: model.finish) {
                Label("Finish", systemImage: "flag.checkered")
                    .font(.headline)
                    .frame(maxWidth: .infinity)
                    .frame(height: 44)
                    .background(paused ? AnyShapeStyle(Theme.card) : AnyShapeStyle(Theme.accent), in: Capsule())
            }
            Button { discarding = true } label: {
                Text("Discard")
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(.red)
                    .frame(maxWidth: .infinity)
                    .frame(height: 30)
            }
            Spacer(minLength: 0)
        }
        .buttonStyle(.plain)
        .padding(.horizontal, 8)
        .confirmationDialog("Discard this recording?", isPresented: $discarding, titleVisibility: .visible) {
            Button("Discard", role: .destructive, action: model.discard)
            Button("Cancel", role: .cancel) {}
        }
    }
}
