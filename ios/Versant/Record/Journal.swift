import Foundation
import VersantKit

/// The recording in progress, written to disk as it grows (the format is `RecordingLog`), so a crash, a dead
/// battery or iOS ending the app in the background costs nothing: the next launch turns the file into an activity.
final class Journal {
    static let url = URL.applicationSupportDirectory.appending(path: "recording.journal")
    private var handle: FileHandle?

    func begin(_ header: RecordingLog.Header) {
        let folder = Self.url.deletingLastPathComponent()
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        // A journal still here is one the launch could not save (disk full): set aside for the next launch to try again.
        try? FileManager.default.moveItem(at: Self.url, to: folder.appending(path: "recording-\(UUID().uuidString).journal"))
        FileManager.default.createFile(atPath: Self.url.path, contents: nil)
        handle = try? FileHandle(forWritingTo: Self.url)
        write(RecordingLog.line(header))
    }

    func append(_ point: TrackPoint) { write(RecordingLog.line(point)) }

    func pause() { write(RecordingLog.pause) }

    /// The recording was saved or thrown away: nothing left to recover.
    func end() {
        try? handle?.close()
        handle = nil
        try? FileManager.default.removeItem(at: Self.url)
    }

    private func write(_ line: Data) {
        guard let handle else { return }
        // A failed write (disk full) must not stop the recording in memory.
        _ = try? handle.seekToEnd()
        try? handle.write(contentsOf: line)
    }

    /// Every journal on disk: the last recording's, and those set aside by `begin`.
    static func all() -> [URL] {
        let files = try? FileManager.default.contentsOfDirectory(at: url.deletingLastPathComponent(), includingPropertiesForKeys: nil)
        return (files ?? []).filter { $0.pathExtension == "journal" }
    }

    /// What an interrupted recording left behind in `file`, if anything.
    static func recover(_ file: URL) -> (header: RecordingLog.Header, segments: Segments)? {
        (try? String(contentsOf: file, encoding: .utf8)).flatMap(RecordingLog.parse)
    }
}
