import Observation
import SwiftUI
import UserNotifications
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
    let watch = WatchLink()
    var tab: AppTab
    /// The activity pages open on top of the list.
    var activityPath: [UUID] = []
    /// A recorded track opened from another app: follow it, or keep it as an activity?
    var opened: WebMapModel.Offer?
    /// A file opened in Versant that is no GPX track.
    var unreadable = false

    init(options: LaunchOptions) {
        self.options = options
        tab = options.tab
        offline = Offline(server: options.server, forced: options.offline)
        #if DEBUG
        if options.demo {
            store = ActivityStore(folder: Demo.folder())
            recorder = Recorder(journal: nil)
            Demo.seed(store, leftRunning: options.cut || options.publish)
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
        watch.onRecording = { [store] in (try? store.importGPX(from: $0)) != nil }
        watch.start()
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
        recorder.onLeftLine = { [weak self] in self?.leftLine($0) }
    }

    /// Off the line: the phone shakes when its screen is on, and rings a notification from a pocket.
    private func leftLine(_ progress: RouteProgress) {
        guard UIApplication.shared.applicationState != .active else {
            return UINotificationFeedbackGenerator().notificationOccurred(.warning)
        }
        let content = UNMutableNotificationContent()
        content.title = String(localized: "Off the line")
        let away = Format.distance(progress.offRoute)
        content.body = String(localized: "The line is \(away) away") + " · \(Sight.compassPoint(progress.toward))"
        content.sound = .default
        // One at a time: a new one replaces the last.
        UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: "off-the-line", content: content, trigger: nil))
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

    /// Opens the map page's editor on a recording: told there, it is sent to Rimaye or copied to another site.
    func publish(_ activity: Activity) throws {
        web.publish(activity, recording: try store.recording(of: activity))
        tab = .map
    }

    /// Makes a line the one to follow, and shows it on the Record tab.
    func follow(_ guide: Guide) {
        SavedLines.keep(guide)
        recorder.guide = guide
        watch.send(guide)
        tab = .record
        // Asked as the first line is chosen: leaving it rings with the phone in a pocket only with this. Not over
        // the demo's screenshots.
        if !options.demo { UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound]) { _, _ in } }
    }

    /// A GPX file sent to Versant: AirDrop from a computer, Files, Mail, another app. A line drawn on a map is
    /// followed at once; a recorded track (its points have times) may be a day to keep, so that is asked.
    func open(_ file: URL) {
        guard let guide = try? Guide(gpx: file) else { return unreadable = true }
        if guide.line.first?.first?.time == nil { follow(guide) } else { opened = WebMapModel.Offer(file: file, guide: guide) }
    }

    /// The track opened, kept with the recordings.
    func keep(_ file: URL) {
        guard let activity = try? store.importGPX(from: file) else { return unreadable = true }
        activityPath = [activity.id]
        tab = .activities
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
        .onOpenURL { app.open($0) }
        .confirmationDialog(app.opened?.guide.title ?? "",
                            isPresented: Binding(get: { app.opened != nil }, set: { if !$0 { app.opened = nil } }),
                            titleVisibility: .visible, presenting: app.opened) { file in
            Button("Follow this line while recording") { app.follow(file.guide) }
            Button("Save it in Activities") { app.keep(file.file) }
        }
        .alert("Import failed", isPresented: $app.unreadable) {
            Button("OK") {}
        } message: {
            Text("This file could not be read as a GPX track.")
        }
    }
}
