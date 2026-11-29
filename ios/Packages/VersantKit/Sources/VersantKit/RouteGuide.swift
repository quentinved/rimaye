import Foundation

/// Where someone stands relative to the line they follow.
public struct RouteProgress: Sendable, Equatable {
    /// Metres between the position and the nearest point of the line.
    public var offRoute: Double
    /// Metres of the line behind that nearest point, and ahead of it.
    public var along: Double
    public var remaining: Double
    /// Metres still to climb along the line; nil when the line carries no altitudes.
    public var remainingAscent: Double?

    /// Further from the line than a GPS on a mountain path wanders by itself. `accuracy` is the fix's, in metres.
    public func isOffRoute(accuracy: Double) -> Bool { offRoute > max(60, accuracy * 2) }
}

/// A line to follow, prepared once so that each GPS fix is placed on it quickly.
public struct RouteGuide: Sendable, Equatable {
    public let points: [TrackPoint]
    /// Metres from the start to each point, and metres climbed up to it.
    private let distances: [Double]
    private let ascents: [Double]?

    public init(_ segments: Segments) {
        points = segments.flatMap { $0 }
        var distance = 0.0, distances: [Double] = []
        var builder = StatsBuilder(), ascents: [Double] = []
        for (i, p) in points.enumerated() {
            if i > 0 { distance += points[i - 1].distance(to: p) }
            distances.append(distance)
            builder.add(p)
            ascents.append(builder.stats.ascent)
        }
        self.distances = distances
        self.ascents = points.contains { $0.ele != nil } ? ascents : nil
    }

    public var length: Double { distances.last ?? 0 }
    public var ascent: Double? { ascents?.last }

    /// The nearest place on the line. `after` is how far along the last answer was: where a line passes twice
    /// (up and down the same track) it keeps the answer moving forward instead of jumping back to the way up.
    public func progress(at p: TrackPoint, after last: Double? = nil) -> RouteProgress? {
        guard points.count > 1 else { return nil }
        // Flat metres around the position: exact enough over the few hundred metres that matter.
        let north = TrackPoint.metresPerDegree, east = north * cos(p.lat * .pi / 180)
        var candidates: [(off: Double, along: Double, index: Int, t: Double)] = []
        candidates.reserveCapacity(points.count)
        for i in 1..<points.count {
            let a = points[i - 1], b = points[i]
            let ax = (a.lon - p.lon) * east, ay = (a.lat - p.lat) * north
            let bx = (b.lon - p.lon) * east, by = (b.lat - p.lat) * north
            let dx = bx - ax, dy = by - ay, squared = dx * dx + dy * dy
            let t = squared > 0 ? max(0, min(1, -(ax * dx + ay * dy) / squared)) : 0
            let off = ((ax + t * dx) * (ax + t * dx) + (ay + t * dy) * (ay + t * dy)).squareRoot()
            candidates.append((off, distances[i - 1] + t * (distances[i] - distances[i - 1]), i, t))
        }
        guard let nearest = candidates.min(by: { $0.off < $1.off }) else { return nil }
        var pick = nearest
        // Nearest wins, unless it would send the walker back to a stretch already done while another pass of
        // the line, further on, is about as close.
        if let last, nearest.along < last - 100,
           let ahead = candidates.filter({ $0.along >= last - 100 && $0.off <= nearest.off + 25 }).min(by: { $0.off < $1.off }) {
            pick = ahead
        }
        var remainingAscent: Double?
        if let ascents {
            let here = ascents[pick.index - 1] + pick.t * (ascents[pick.index] - ascents[pick.index - 1])
            remainingAscent = max(0, ascents[ascents.count - 1] - here)
        }
        return RouteProgress(offRoute: pick.off, along: pick.along, remaining: length - pick.along, remainingAscent: remainingAscent)
    }
}
