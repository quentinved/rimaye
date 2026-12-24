import Foundation

/// One position of a trace. `time` is missing on lines that were drawn rather than recorded (an imported itinerary).
public struct TrackPoint: Codable, Sendable, Hashable {
    public var lat: Double
    public var lon: Double
    /// Metres above sea level.
    public var ele: Double?
    public var time: Date?

    public init(lat: Double, lon: Double, ele: Double? = nil, time: Date? = nil) {
        self.lat = lat
        self.lon = lon
        self.ele = ele
        self.time = time
    }

    /// The Earth's mean radius in metres, and the metres that makes of one degree of latitude.
    static let earthRadius = 6_371_008.8
    public static let metresPerDegree = 111_195.0

    /// Great-circle distance in metres (haversine: exact enough at the scale of a day out).
    public func distance(to other: TrackPoint) -> Double {
        let p1 = lat * .pi / 180, p2 = other.lat * .pi / 180
        let dp = p2 - p1, dl = (other.lon - lon) * .pi / 180
        let a = sin(dp / 2) * sin(dp / 2) + cos(p1) * cos(p2) * sin(dl / 2) * sin(dl / 2)
        return 2 * Self.earthRadius * asin(min(1, sqrt(a)))
    }

    /// Where this point is drawn on a small map centred on `centre`: metres across the screen and metres up it, when
    /// the top of the screen looks `up` degrees clockwise from north. Flat metres, exact enough within a few kilometres.
    public func offset(from centre: TrackPoint, up: Double = 0) -> (right: Double, ahead: Double) {
        let north = (lat - centre.lat) * Self.metresPerDegree
        let east = (lon - centre.lon) * Self.metresPerDegree * cos(centre.lat * .pi / 180)
        let turn = up * .pi / 180
        return (east * cos(turn) - north * sin(turn), east * sin(turn) + north * cos(turn))
    }
}

/// A trace: one segment per stretch between two pauses, as in a GPX file.
public typealias Segments = [[TrackPoint]]

/// What the day was. The raw values are the activity names the Versant server and Camptocamp use.
public enum Sport: String, Codable, Sendable, CaseIterable, Identifiable {
    case skitouring, hiking, mountaineering, trailRunning = "trail_running", snowshoeing
    case mtb = "mountain_biking", climbing = "rock_climbing", other

    public var id: String { rawValue }

    /// SF Symbol for the sport.
    public var symbol: String {
        switch self {
        case .skitouring: "figure.skiing.crosscountry"
        case .hiking: "figure.hiking"
        case .mountaineering: "mountain.2.fill"
        case .trailRunning: "figure.run"
        case .snowshoeing: "snowflake"
        case .mtb: "figure.outdoor.cycle"
        case .climbing: "figure.climbing"
        case .other: "location.north.line.fill"
        }
    }
}

/// A saved recording, without its points: what a list needs.
public struct Activity: Codable, Sendable, Identifiable, Equatable {
    public var id: UUID
    public var name: String
    public var sport: Sport
    public var start: Date
    public var stats: TrackStats
    /// The trace thinned to a few dozen points, [lat, lon], to draw a thumbnail without loading the track.
    public var preview: [[Double]]
    /// The Versant itinerary that was followed, as "source/kind/id", when there was one.
    public var followed: String?
    /// Where the recording was cut, once it was. The points left out stay on the phone, so a cut can be taken back.
    public var marks: Marks?

    public init(id: UUID = UUID(), name: String, sport: Sport, start: Date, segments: Segments, followed: String? = nil) {
        self.id = id
        self.name = name
        self.sport = sport
        self.start = start
        self.stats = TrackStats(segments)
        self.preview = Self.preview(of: segments)
        self.followed = followed
    }

    /// The activity cut at `marks`. `recording` is every point recorded: an earlier cut is no limit to this one.
    public func cut(at marks: Marks, of recording: Segments) -> Activity {
        let kept = VersantKit.cut(recording, to: marks.start...marks.end)
        var out = self
        out.marks = marks
        out.stats = TrackStats(kept)
        out.preview = Self.preview(of: kept)
        out.start = out.stats.start ?? start
        return out
    }

    private static func preview(of segments: Segments) -> [[Double]] {
        thinned(segments.flatMap { $0 }, to: 80).map { [$0.lat, $0.lon] }
    }
}

/// At most `count` points, evenly picked, always keeping the two ends.
/// shortcut: an even pick, not Douglas-Peucker; fine for thumbnails and charts, upgrade if it has to preserve corners.
public func thinned(_ points: [TrackPoint], to count: Int) -> [TrackPoint] {
    guard points.count > count, count > 1 else { return points }
    let step = Double(points.count - 1) / Double(count - 1)
    return (0..<count).map { points[Int((Double($0) * step).rounded())] }
}

/// The elevation profile: distance from the start (m) against altitude (m), with the point each sample came from.
public struct ProfileSample: Sendable, Equatable, Identifiable {
    /// The sample's rank in the trace. Not its distance: the two sides of a pause stand at the same one.
    public var id: Int
    public var distance: Double
    public var ele: Double
    public var point: TrackPoint
}

public func profile(_ segments: Segments, samples: Int = 240) -> [ProfileSample] {
    var out: [ProfileSample] = []
    var distance = 0.0
    for segment in segments {
        for (i, p) in segment.enumerated() {
            if i > 0 { distance += segment[i - 1].distance(to: p) }
            if let ele = p.ele { out.append(ProfileSample(id: out.count, distance: distance, ele: ele, point: p)) }
        }
    }
    guard out.count > samples, samples > 1 else { return out }
    let step = Double(out.count - 1) / Double(samples - 1)
    return (0..<samples).map { out[Int((Double($0) * step).rounded())] }
}
