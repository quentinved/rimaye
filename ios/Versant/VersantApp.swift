import Observation
import SwiftUI
import VersantKit

@main
struct VersantApp: App {
    @State private var app = AppModel(options: LaunchOptions())

    var body: some Scene {
        WindowGroup {
            RootView(app: app)
                .environment(app)
                .environment(app.store)
                .environment(app.recorder)
                .environment(app.feed)
                .environment(app.offline)
                .preferredColorScheme(.dark)
                .tint(Theme.accent)
        }
    }
}

/// Everything that outlives a screen, and the moves that cross from one tab to another.
@Observable
final class AppModel {
    let options: LaunchOptions
    let store: ActivityStore
    let recorder: Recorder
    let feed = LocationFeed()
    let web = WebMapModel()
    let offline: Offline
    var tab: AppTab
    /// The activity pages open on top of the list.
    var activityPath: [UUID] = []

    init(options: LaunchOptions) {
        self.options = options
        tab = options.tab
        offline = Offline(server: options.server, forced: options.offline)
        #if DEBUG
        if options.demo {
            store = ActivityStore(folder: Demo.folder())
            recorder = Recorder(journal: nil)
            Demo.seed(store)
            if options.demoRecord { Demo.record(into: recorder) } else { recorder.ingest(Demo.viewpoint) }
            if options.paused { recorder.pause() }
            wire()
            applyDebugFlags()
            return
        }
        #endif
        store = ActivityStore()
        recorder = Recorder()
        Recorder.recoverInterrupted(into: store)
        feed.onFix = { [recorder] in recorder.ingest($0) }
        wire()
        #if DEBUG
        if options.autostart {
            feed.start()
            startRecording()
        }
        applyDebugFlags()
        #endif
    }

    private func wire() {
        web.onLine = { [weak self] in self?.follow($0) }
    }

    /// A screen that shows the position came up. The demo has its own position and never asks for the GPS.
    func wantLocation() {
        if !options.demo { feed.start() }
    }

    /// Such a screen went away. The GPS stays on for a recording, and for the other screen that shows the position:
    /// on a change of tab the new one can appear before the old one disappears.
    func releaseLocation() {
        if recorder.phase == .idle, tab != .record, tab != .peaks { feed.stop() }
    }

    func startRecording() {
        feed.keepInBackground(true)
        recorder.start()
    }

    /// Saves the recording and opens its page. Throws when the disk refuses: the recording is then still there.
    func saveRecording(named name: String) throws {
        guard let (activity, segments) = recorder.activity(named: name) else { return discardRecording() }
        try store.save(activity, segments: segments)
        discardRecording()
        activityPath = [activity.id]
        tab = .activities
    }

    func discardRecording() {
        recorder.reset()
        feed.keepInBackground(false)
    }

    /// Shows a saved trace on the 3D web map.
    func showIn3D(_ activity: Activity) throws {
        // The web planner redraws every point: a few hundred carry the shape of a day out.
        let light = try store.segments(of: activity).map { thinned($0, to: 600) }
        web.show(gpx: GPX.write(name: activity.name, sport: activity.sport, segments: light), name: activity.name)
        tab = .map
    }

    /// Makes a line the one to follow, and shows it on the Record tab.
    func follow(_ guide: Guide) {
        SavedLines.keep(guide)
        recorder.guide = guide
        tab = .record
    }
}

struct RootView: View {
    @Bindable var app: AppModel

    var body: some View {
        TabView(selection: $app.tab) {
            MapScreen(options: app.options, model: app.web)
                .tabItem { Label("Map", systemImage: "mountain.2.fill") }
                .tag(AppTab.map)
            RecordScreen()
                .tabItem { Label("Record", systemImage: "record.circle") }
                .tag(AppTab.record)
            PeaksScreen()
                .tabItem { Label("Peaks", systemImage: "binoculars.fill") }
                .tag(AppTab.peaks)
            ActivitiesScreen()
                .tabItem { Label("Activities", systemImage: "chart.line.uptrend.xyaxis") }
                .tag(AppTab.activities)
        }
        .modifier(MapHandOff(web: app.web, follow: app.follow))
    }
}
