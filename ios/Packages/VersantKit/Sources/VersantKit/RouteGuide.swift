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
    /// Compass bearing from the position to that nearest point, in degrees clockwise from north: where the line is.
    public var toward: Double
    /// Compass bearing of the line over the next 50 m from that nearest point: the way it goes on. Nil at its end.
    public var ahead: Double?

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
        let a = points[pick.index - 1], b = points[pick.index]
        let toward = atan2((a.lon + pick.t * (b.lon - a.lon) - p.lon) * east, (a.lat + pick.t * (b.lat - a.lat) - p.lat) * north)
            * 180 / .pi
        let here = point(at: pick.along), there = point(at: pick.along + 50)
        return RouteProgress(offRoute: pick.off, along: pick.along, remaining: length - pick.along, remainingAscent: remainingAscent,
                             toward: (toward + 360).truncatingRemainder(dividingBy: 360),
                             ahead: here.distance(to: there) < 5 ? nil : Sight.bearing(from: here, to: there))
    }

    /// The place `along` metres from the start, the end past the end.
    private func point(at along: Double) -> TrackPoint {
        guard let i = distances.firstIndex(where: { $0 >= along }), i > 0 else { return along <= 0 ? points[0] : points[points.count - 1] }
        let a = points[i - 1], b = points[i], span = distances[i] - distances[i - 1]
        let t = span > 0 ? (along - distances[i - 1]) / span : 0
        return TrackPoint(lat: a.lat + t * (b.lat - a.lat), lon: a.lon + t * (b.lon - a.lon))
    }
}

/// Says once that the walker left the line: only after they were on it, so the walk to its start rings nothing, and
/// again only once they are back within 30 m of it, so a GPS that wanders around the limit does not ring at every fix.
public struct OffRouteAlarm: Sendable {
    private var armed = false

    public init() {}

    /// True when this reading has just taken the walker off the line. `accuracy` is the fix's, in metres.
    public mutating func leftLine(_ progress: RouteProgress?, accuracy: Double) -> Bool {
        guard let progress else { return false }
        if progress.offRoute <= 30 {
            armed = true
            return false
        }
        guard armed, progress.isOffRoute(accuracy: accuracy) else { return false }
        armed = false
        return true
    }
}
