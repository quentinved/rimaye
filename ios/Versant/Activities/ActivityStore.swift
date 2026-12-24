import Foundation
import Observation
import VersantKit

/// The recordings kept on this phone. Each is two files in Application Support/Activities: `<id>.json`, the summary a list
/// needs, and `<id>.track`, its points. No index file, so there is nothing to fall out of step.
@Observable
final class ActivityStore {
    /// Newest first.
    private(set) var activities: [Activity] = []
    private let folder: URL

    init(folder: URL = URL.applicationSupportDirectory.appending(path: "Activities")) {
        self.folder = folder
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        load()
    }

    private func load() {
        let files = (try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)) ?? []
        let decoder = JSONDecoder()
        activities = files.filter { $0.pathExtension == "json" }
            .compactMap { try? decoder.decode(Activity.self, from: Data(contentsOf: $0)) }
            .sorted { $0.start > $1.start }
    }

    /// The points go first: a summary on disk always has its track.
    func save(_ activity: Activity, segments: Segments) throws {
        try JSONEncoder().encode(segments).write(to: trackURL(activity.id), options: .atomic)
        try write(activity)
        activities.removeAll { $0.id == activity.id }
        activities.append(activity)
        activities.sort { $0.start > $1.start }
    }

    /// Renames, changes the sport or cuts: the summary only, the points do not move.
    func update(_ activity: Activity) throws {
        try write(activity)
        if let i = activities.firstIndex(where: { $0.id == activity.id }) { activities[i] = activity }
        activities.sort { $0.start > $1.start }
    }

    /// The trace as it was cut, or all of it.
    func segments(of activity: Activity) throws -> Segments {
        let all = try recording(of: activity)
        return activity.marks.map { cut(all, to: $0.start...$0.end) } ?? all
    }

    /// Every point recorded, what a cut left out included.
    func recording(of activity: Activity) throws -> Segments {
        try JSONDecoder().decode(Segments.self, from: Data(contentsOf: trackURL(activity.id)))
    }

    func delete(_ activity: Activity) {
        try? FileManager.default.removeItem(at: summaryURL(activity.id))
        try? FileManager.default.removeItem(at: trackURL(activity.id))
        activities.removeAll { $0.id == activity.id }
    }

    /// The activity as a GPX file in the temporary folder, named after it, ready for the share sheet.
    func gpxFile(for activity: Activity) throws -> URL {
        let text = GPX.write(name: activity.name, sport: activity.sport, segments: try segments(of: activity))
        let safe = activity.name.replacing(#/[^\p{L}\p{N}-]+/#, with: "_")
        let url = URL.temporaryDirectory.appending(path: "\(safe.isEmpty ? "Rimaye" : safe).gpx")
        try Data(text.utf8).write(to: url, options: .atomic)
        return url
    }

    /// Brings a GPX file in as an activity. `url` may come from the Files picker (security-scoped).
    @discardableResult
    func importGPX(from url: URL) throws -> Activity {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        let doc = try GPX.parse(Data(contentsOf: url))
        let name = doc.name ?? url.deletingPathExtension().lastPathComponent
        let start = doc.segments.first?.first?.time ?? .now
        let activity = Activity(name: name, sport: doc.sport ?? .other, start: start, segments: doc.segments)
        try save(activity, segments: doc.segments)
        return activity
    }

    private func write(_ activity: Activity) throws {
        try JSONEncoder().encode(activity).write(to: summaryURL(activity.id), options: .atomic)
    }

    private func summaryURL(_ id: UUID) -> URL { folder.appending(path: "\(id.uuidString).json") }
    private func trackURL(_ id: UUID) -> URL { folder.appending(path: "\(id.uuidString).track") }
}
