import Foundation

/// The text format of a recording in progress, written one line at a time so that nothing recorded is ever lost:
/// line 1 is the header, then one JSON point per line, and "-" where a pause split the trace.
public enum RecordingLog {
    public struct Header: Codable, Sendable, Equatable {
        public var sport: Sport
        public var start: Date
        /// The Versant itinerary being followed, as "source/kind/id".
        public var followed: String?

        public init(sport: Sport, start: Date, followed: String? = nil) {
            self.sport = sport
            self.start = start
            self.followed = followed
        }
    }

    public static let pause = Data("-\n".utf8)

    public static func line(_ value: some Encodable) -> Data {
        ((try? JSONEncoder().encode(value)) ?? Data()) + Data("\n".utf8)
    }

    /// What a log holds, or nil when there is nothing worth keeping. A last line cut short by a crash, and any
    /// other line that does not read, is skipped: the points around it are still good.
    public static func parse(_ text: String) -> (header: Header, segments: Segments)? {
        let decoder = JSONDecoder()
        var lines = text.split(separator: "\n", omittingEmptySubsequences: true)[...]
        guard let first = lines.popFirst(), let header = try? decoder.decode(Header.self, from: Data(first.utf8)) else { return nil }
        var segments: Segments = [[]]
        for line in lines {
            if line == "-" {
                segments.append([])
            } else if let point = try? decoder.decode(TrackPoint.self, from: Data(line.utf8)) {
                segments[segments.count - 1].append(point)
            }
        }
        segments.removeAll { $0.isEmpty }
        return segments.contains { $0.count > 1 } ? (header, segments) : nil
    }
}
