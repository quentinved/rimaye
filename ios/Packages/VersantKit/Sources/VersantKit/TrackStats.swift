import Foundation

/// The numbers of a trace.
public struct TrackStats: Codable, Sendable, Equatable {
    /// Metres along the ground.
    public var distance = 0.0
    /// Metres climbed and descended, ignoring wobble smaller than `StatsBuilder.eleThreshold`.
    public var ascent = 0.0
    public var descent = 0.0
    /// Seconds spent moving, and the seconds spent gaining height.
    public var moving: TimeInterval = 0
    public var climbing: TimeInterval = 0
    public var maxEle: Double?
    public var minEle: Double?
    /// Metres per second, over a single step.
    public var maxSpeed = 0.0
    public var start: Date?
    public var end: Date?
    public var points = 0

    public init() {}

    public init(_ segments: Segments) {
        var builder = StatsBuilder()
        for segment in segments {
            for (i, p) in segment.enumerated() { builder.add(p, newSegment: i == 0) }
        }
        self = builder.stats
    }

    /// Start to finish, pauses included.
    public var elapsed: TimeInterval {
        guard let start, let end else { return 0 }
        return end.timeIntervalSince(start)
    }

    /// Metres per second while moving.
    public var averageSpeed: Double { moving > 0 ? distance / moving : 0 }

    /// Metres climbed per hour while climbing: the number mountain people pace themselves with.
    public var ascentRate: Double { climbing > 0 ? ascent / climbing * 3600 : 0 }
}

/// Metres climbed per hour over the last five minutes of a segment: the pace right now, where `ascentRate` is the
/// day's. Nil with less than a minute to judge from, and when not climbing (under 30 m/h).
public func recentClimbRate(of segment: [TrackPoint], window: TimeInterval = 300) -> Double? {
    guard let last = segment.last, let end = last.time, let top = last.ele else { return nil }
    var first: TrackPoint?
    for point in segment.reversed() {
        guard let time = point.time, end.timeIntervalSince(time) <= window else { break }
        first = point
    }
    guard let first, let start = first.time, let bottom = first.ele, end.timeIntervalSince(start) >= 60 else { return nil }
    let rate = (top - bottom) / end.timeIntervalSince(start) * 3600
    return rate > 30 ? rate : nil
}

/// Works the stats out one point at a time, so a live recording and a saved one are computed by the same code.
public struct StatsBuilder: Sendable {
    public private(set) var stats = TrackStats()
    private var last: TrackPoint?
    private var eleRef: Double?
    private var eleRefTime: Date?

    /// Altitude has to change by this much before it counts: GPS altitude wobbles by a few metres standing still.
    public static let eleThreshold = 4.0
    /// Slower than this is standing (0.2 m/s is 0.7 km/h; a steep boot-pack is about 1 km/h).
    public static let movingSpeed = 0.2
    /// A step faster than this is a GPS jump, not a person (250 km/h).
    public static let maxPlausibleSpeed = 70.0

    public init() {}

    /// Adds the next point. `newSegment` is true for the first point after a pause: the gap before it counts for nothing.
    public mutating func add(_ p: TrackPoint, newSegment: Bool = false) {
        stats.points += 1
        if let t = p.time {
            if stats.start == nil { stats.start = t }
            stats.end = t
        }
        if let ele = p.ele {
            stats.maxEle = max(stats.maxEle ?? ele, ele)
            stats.minEle = min(stats.minEle ?? ele, ele)
        }
        defer { last = p }
        guard let last, !newSegment else {
            eleRef = p.ele // height changed during a pause (a lift, a car) is not climbed
            eleRefTime = p.time
            return
        }
        let d = last.distance(to: p)
        stats.distance += d
        if let t0 = last.time, let t1 = p.time, t1 > t0 {
            let dt = t1.timeIntervalSince(t0)
            let speed = d / dt
            if speed >= Self.movingSpeed { stats.moving += dt }
            if speed <= Self.maxPlausibleSpeed { stats.maxSpeed = max(stats.maxSpeed, speed) }
        }
        guard let ele = p.ele else { return }
        guard let ref = eleRef else {
            eleRef = ele
            eleRefTime = p.time
            return
        }
        let delta = ele - ref
        guard abs(delta) >= Self.eleThreshold else { return }
        if delta > 0 {
            stats.ascent += delta
            if let t0 = eleRefTime, let t1 = p.time, t1 > t0 { stats.climbing += t1.timeIntervalSince(t0) }
        } else {
            stats.descent -= delta
        }
        eleRef = ele
        eleRefTime = p.time
    }
}

/// Decides which GPS fixes become points of the trace: drops the vague ones, the jitter of standing still and the jumps.
public struct FixFilter: Sendable {
    /// Fixes vaguer than this many metres are dropped (a phone in a pocket in a gully reports 30 to 50 m).
    public var maxAccuracy = 50.0
    /// A new point has to be this far from the last one kept.
    public var minDistance = 5.0
    private var last: TrackPoint?

    public init() {}

    /// Forget the last point: the next fix starts a segment.
    public mutating func reset() { last = nil }

    /// True when the fix should be added to the trace. `accuracy` is the horizontal accuracy in metres, negative when invalid.
    public mutating func accept(_ p: TrackPoint, accuracy: Double) -> Bool {
        guard accuracy >= 0, accuracy <= maxAccuracy else { return false }
        if let last {
            let d = last.distance(to: p)
            guard d >= minDistance else { return false }
            if let t0 = last.time, let t1 = p.time {
                guard t1 > t0, d / t1.timeIntervalSince(t0) <= StatsBuilder.maxPlausibleSpeed else { return false }
            }
        }
        last = p
        return true
    }
}
