import Observation
import SwiftUI
import VersantKit
#if os(watchOS)
import WatchKit
#endif

/// Rimaye on the wrist: follow the line chosen on the iPhone and record the day, with the phone left in the pack.
/// The recorder, the GPS feed, the journal and the numbers are the iPhone app's own files, compiled into this target.
@main
struct WatchApp: App {
    @State private var model = WatchModel()

    var body: some Scene {
        WindowGroup {
            Wrist {
                RootScreen()
                    .environment(model)
                    .environment(model.recorder)
            }
            .preferredColorScheme(.dark)
            .tint(Theme.accent)
        }
    }
}

/// What the wrist keeps: the recording, the GPS, and the recordings the iPhone does not have yet.
@Observable
final class WatchModel {
    let recorder: Recorder
    let feed = LocationFeed()
    /// Finished recordings stay here until the iPhone has taken them.
    let store: ActivityStore
    private let demo: Bool
    #if os(watchOS)
    @ObservationIgnored private let phone = PhoneLink()
    #endif

    init(arguments: [String] = ProcessInfo.processInfo.arguments) {
        #if DEBUG
        if arguments.contains("-demo") || arguments.contains("-demoRecord") {
            demo = true
            store = ActivityStore(folder: Demo.folder())
            recorder = Recorder(journal: nil)
            applyDemo(arguments)
            return
        }
        #endif
        demo = false
        store = ActivityStore()
        recorder = Recorder()
        Recorder.recoverInterrupted(into: store)
        recorder.guide = SavedLines.all().first
        feed.onFix = { [recorder] in recorder.ingest($0) }
        recorder.onLeftLine = { _ in Tap.play(.offLine) }
        #if os(watchOS)
        phone.onGuide = { [weak self] in self?.follow($0) }
        phone.onDelivered = { [weak self] in self?.delivered($0) }
        // What an earlier day could not hand over (the phone was at home) goes as soon as the two can talk.
        phone.onReady = { [weak self] in
            guard let self else { return }
            for activity in store.activities where !phone.isSending(activity.id) { send(activity) }
        }
        phone.start()
        #endif
    }

    /// Which way the top of the small map looks: the way the walker goes, else where the watch points, else the way
    /// the last steps of the trace went. North when nothing says.
    var up: Double {
        if let course = recorder.latest?.course { return course }
        if let heading = feed.heading { return heading }
        let steps = recorder.segments.last?.suffix(4) ?? []
        guard let from = steps.first, let to = steps.last, from != to else { return 0 }
        return Sight.bearing(from: from, to: to)
    }

    /// The app came to the front: the GPS and the compass run so the first screen already knows where the line is.
    func wake() {
        guard !demo else { return }
        feed.start()
        feed.watchHeading(true)
    }

    /// The wrist went down. A recording keeps the GPS; nothing else does.
    func rest() {
        feed.watchHeading(false)
        if recorder.phase == .idle { feed.stop() }
    }

    func start() {
        feed.keepInBackground(true)
        recorder.start()
        Tap.play(.start)
    }

    func togglePause() {
        if recorder.phase == .recording { recorder.pause() } else { recorder.resume() }
        Tap.play(.stop)
    }

    /// Keeps the recording on the watch and hands it to the iPhone, named as the phone's save sheet would by default:
    /// there is no keyboard worth using here, and the name can be changed on the phone.
    func finish() {
        let name = recorder.guide?.title ?? String(localized: recorder.sport.label)
        guard let (activity, segments) = recorder.activity(named: name) else { return discard() }
        // A watch that cannot write keeps the recording going rather than lose it.
        guard (try? store.save(activity, segments: segments)) != nil else { return Tap.play(.offLine) }
        discard()
        Tap.play(.stop)
        send(activity)
    }

    func discard() {
        recorder.reset()
        feed.keepInBackground(false)
    }

    private func follow(_ guide: Guide) {
        SavedLines.keep(guide)
        // A line that arrives in the middle of a recording waits for the next one: the alarm and the distance left
        // must not jump under the walker's feet.
        if recorder.phase == .idle { recorder.guide = guide }
    }

    private func send(_ activity: Activity) {
        #if os(watchOS)
        guard let segments = try? store.segments(of: activity) else { return }
        let file = URL.temporaryDirectory.appending(path: "\(activity.id.uuidString).gpx")
        let gpx = GPX.write(name: activity.name, sport: activity.sport, segments: segments)
        if (try? Data(gpx.utf8).write(to: file, options: .atomic)) != nil { phone.send(file, id: activity.id) }
        #endif
    }

    private func delivered(_ id: UUID) {
        if let activity = store.activities.first(where: { $0.id == id }) { store.delete(activity) }
    }

    #if DEBUG
    /// `-demo`: the Bel Oiseau line chosen, nothing started. `-demoRecord`: a ski tour under way on it, moving on
    /// every two seconds; with `-offLine`, standing a hundred metres off the line instead; `-paused`. `-waiting`:
    /// two recordings the iPhone has not taken yet. `-noLine`: no line to follow.
    private func applyDemo(_ arguments: [String]) {
        if arguments.contains("-waiting") { Demo.seed(store) }
        guard arguments.contains("-demoRecord") else {
            if !arguments.contains("-noLine") { recorder.guide = Demo.guide }
            return
        }
        guard arguments.contains("-offLine") else {
            Demo.record(into: recorder)
            if arguments.contains("-paused") { recorder.pause() }
            return
        }
        let whole = Demo.track(hours: 2.9, end: .now + 0.33 * 2.9 * 3600)
        let done = Array(whole.prefix { ($0.time ?? .now) <= .now })
        recorder.sport = .skitouring
        recorder.guide = Demo.guide
        recorder.startDemo(with: done)
        if let last = done.last {
            let astray = TrackPoint(lat: last.lat + 100 / TrackPoint.metresPerDegree, lon: last.lon, ele: last.ele, time: .now)
            recorder.ingest(Fix(point: astray, accuracy: 6, speed: 1))
        }
    }
    #endif
}

/// The taps on the wrist. Leaving the line is the one that matters: it is felt without looking.
enum Tap {
    case start, stop, offLine

    static func play(_ tap: Tap) {
        #if os(watchOS)
        switch tap {
        case .start: WKInterfaceDevice.current().play(.start)
        case .stop: WKInterfaceDevice.current().play(.stop)
        case .offLine: WKInterfaceDevice.current().play(.failure)
        }
        #endif
    }
}

/// On a watch, the screens as they are. Built for an iPhone, the same screens inside the rectangle of a 45 mm watch:
/// a Mac without a watch simulator can still show them, and a finger can still try them.
struct Wrist<Content: View>: View {
    @ViewBuilder var content: Content

    var body: some View {
        #if os(watchOS)
        content
        #else
        ZStack {
            Color(white: 0.16).ignoresSafeArea()
            VStack(spacing: 0) {
                // Where a watch draws its clock.
                Text(Date.now, style: .time)
                    .font(.system(size: 15, weight: .medium))
                    .frame(maxWidth: .infinity, alignment: .trailing)
                    .padding(.trailing, 22)
                    .frame(height: 30, alignment: .bottom)
                content
                    .padding(.bottom, 8)
            }
            .frame(width: 198, height: 242)
            .background(.black)
            .clipShape(RoundedRectangle(cornerRadius: 40, style: .continuous))
            .padding(7)
            .background(Color(white: 0.04), in: RoundedRectangle(cornerRadius: 46, style: .continuous))
            .scaleEffect(1.85)
        }
        #endif
    }
}
