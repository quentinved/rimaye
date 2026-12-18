import Foundation
import Observation
import VersantKit

/// The recording in progress: takes fixes, keeps the trace and its numbers, and hands over an activity at the end.
@Observable
final class Recorder {
    enum Phase { case idle, recording, paused }

    private(set) var phase = Phase.idle
    private(set) var segments: Segments = []
    private(set) var stats = TrackStats()
    /// The last reading, recorded or not: where the dot is drawn and how good the GPS is.
    private(set) var latest: Fix?
    /// Metres climbed per hour over the last five minutes; nil when not climbing or too early to say.
    private(set) var climbRate: Double?
    var sport: Sport {
        didSet { UserDefaults.standard.set(sport.rawValue, forKey: "sport") }
    }
    /// The line drawn on the map to follow.
    var guide: Guide? {
        didSet {
            route = guide.map { RouteGuide($0.line.map { thinned($0, to: 2000) }) }
            progress = latest.flatMap { route?.progress(at: $0.point) }
            alarm = OffRouteAlarm()
            joined = false
        }
    }
    /// The walker has been on the line since the recording started: off it now is lost, not on the way to it.
    private(set) var joined = false
    /// Called when a reading takes the walker off the line followed, once per time they leave it.
    @ObservationIgnored var onLeftLine: ((RouteProgress) -> Void)?
    @ObservationIgnored private var alarm = OffRouteAlarm()
    /// Where the last reading stands on the line followed.
    private(set) var progress: RouteProgress?
    @ObservationIgnored private var route: RouteGuide?

    /// The length and the climb of the line followed.
    var guideLength: Double? { route?.length }
    var guideAscent: Double? { route?.ascent }

    var isOffRoute: Bool {
        guard let progress, let latest else { return false }
        return progress.isOffRoute(accuracy: latest.accuracy)
    }

    @ObservationIgnored private var builder = StatsBuilder()
    @ObservationIgnored private var filter = FixFilter()
    @ObservationIgnored private var startedAt: Date?
    @ObservationIgnored private var activeBefore: TimeInterval = 0
    @ObservationIgnored private var resumedAt: Date?
    @ObservationIgnored private let journal: Journal?

    /// `journal` is nil for the simulated recording of screenshots, which must leave nothing behind.
    init(journal: Journal? = Journal()) {
        self.journal = journal
        sport = UserDefaults.standard.string(forKey: "sport").flatMap(Sport.init(rawValue:)) ?? .skitouring
    }

    var hasPoints: Bool { stats.points > 1 }

    /// Seconds recorded so far, pauses left out.
    func elapsed(at now: Date) -> TimeInterval {
        activeBefore + (resumedAt.map { now.timeIntervalSince($0) } ?? 0)
    }

    func start(at now: Date = .now) {
        guard phase == .idle else { return }
        segments = [[]]
        builder = StatsBuilder()
        stats = builder.stats
        filter.reset()
        climbRate = nil
        alarm = OffRouteAlarm()
        joined = false
        startedAt = now
        activeBefore = 0
        resumedAt = now
        phase = .recording
        journal?.begin(RecordingLog.Header(sport: sport, start: now, followed: guide?.ref))
    }

    func pause(at now: Date = .now) {
        guard phase == .recording else { return }
        activeBefore = elapsed(at: now)
        resumedAt = nil
        phase = .paused
        climbRate = nil
        journal?.pause()
    }

    func resume(at now: Date = .now) {
        guard phase == .paused else { return }
        if segments.last?.isEmpty == false { segments.append([]) }
        filter.reset()
        resumedAt = now
        phase = .recording
    }

    func ingest(_ fix: Fix) {
        latest = fix
        // While recording the place on the line only moves forward; before the start it is simply the nearest.
        progress = route?.progress(at: fix.point, after: phase == .idle ? nil : progress?.along)
        if phase == .recording, let progress, alarm.leftLine(progress, accuracy: fix.accuracy) { onLeftLine?(progress) }
        if phase == .recording, !joined, let progress, progress.offRoute <= 30 { joined = true }
        guard phase == .recording, filter.accept(fix.point, accuracy: fix.accuracy) else { return }
        let newSegment = segments[segments.count - 1].isEmpty
        segments[segments.count - 1].append(fix.point)
        builder.add(fix.point, newSegment: newSegment)
        stats = builder.stats
        climbRate = recentClimbRate(of: segments[segments.count - 1])
        journal?.append(fix.point)
    }

    /// The finished recording as an activity, saved by the caller. The recorder goes back to idle only on `reset`,
    /// so a failed save loses nothing.
    func activity(named name: String) -> (Activity, Segments)? {
        let kept = segments.filter { !$0.isEmpty }
        guard let startedAt, kept.contains(where: { $0.count > 1 }) else { return nil }
        return (Activity(name: name, sport: sport, start: startedAt, segments: kept, followed: guide?.ref), kept)
    }

    /// After a save or a discard.
    func reset() {
        phase = .idle
        segments = []
        builder = StatsBuilder()
        stats = builder.stats
        climbRate = nil
        startedAt = nil
        resumedAt = nil
        activeBefore = 0
        journal?.end()
    }

    #if DEBUG
    /// A recording already under way, for screenshots: `points` are taken as recorded, the last one being "now".
    func startDemo(with points: [TrackPoint]) {
        guard let first = points.first?.time, let last = points.last?.time else { return }
        start(at: first)
        for point in points { ingest(Fix(point: point, accuracy: 6, speed: 1.1)) }
        activeBefore = last.timeIntervalSince(first)
        resumedAt = .now
    }
    #endif
}

/// An itinerary from Versant drawn on the record map to follow.
struct Guide: Hashable, Codable {
    /// "source/kind/id", as in the web app's `?doc=`.
    var ref: String
    var title: String
    var line: Segments

    /// The same line walked from its end: a file often goes the other way round.
    var reversed: Guide { Guide(ref: ref, title: title, line: line.reversed().map { $0.reversed() }) }
}

extension Guide {
    /// A GPX file as a line to follow, named after its track or the file. `url` may come from Files (security-scoped).
    init(gpx url: URL) throws {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        let doc = try GPX.parse(Data(contentsOf: url))
        self.init(ref: "line", title: doc.name ?? url.deletingPathExtension().lastPathComponent, line: doc.segments)
    }
}

extension Recorder {
    /// Saves what a recording interrupted by a crash or a dead battery left on disk. Called once at launch.
    static func recoverInterrupted(into store: ActivityStore) {
        for file in Journal.all() {
            guard let (header, segments) = Journal.recover(file) else {
                try? FileManager.default.removeItem(at: file)
                continue
            }
            let activity = Activity(name: String(localized: "Recovered recording"), sport: header.sport, start: header.start,
                                    segments: segments, followed: header.followed)
            // The journal goes only once the activity is safely on disk.
            if (try? store.save(activity, segments: segments)) != nil {
                try? FileManager.default.removeItem(at: file)
            }
        }
    }
}
