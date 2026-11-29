import Foundation

/// The lines followed lately, kept on the phone so that one can be picked again with no network.
enum SavedLines {
    private static let file = URL.applicationSupportDirectory.appending(path: "lines.json")
    private static let limit = 30

    /// Most recent first.
    static func all() -> [Guide] {
        (try? JSONDecoder().decode([Guide].self, from: Data(contentsOf: file))) ?? []
    }

    static func keep(_ guide: Guide) {
        // An itinerary is known by its ref; drawn lines all share the ref "line" and often a name, so only the same line is.
        var lines = all().filter { guide.ref == "line" ? $0 != guide : $0.ref != guide.ref }
        lines.insert(guide, at: 0)
        write(Array(lines.prefix(limit)))
    }

    static func remove(_ guide: Guide) {
        write(all().filter { $0 != guide })
    }

    private static func write(_ lines: [Guide]) {
        try? FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        try? JSONEncoder().encode(lines).write(to: file, options: .atomic)
    }
}
