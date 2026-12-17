import Foundation

/// Seconds on foot at the standard pace, for metres along the ground and metres climbed. DIN 33466, as `estimateHours`
/// in web/src/geo.ts: 4 km/h on the flat, 300 m/h of climb, the longer of the two times plus half the other.
public func standardTime(distance: Double, ascent: Double) -> TimeInterval {
    // shortcut: on foot whatever the sport and no descent, take the web's rule per sport once a line knows its way down.
    let flat = distance / 4000, climb = ascent / 300
    return (max(flat, climb) + min(flat, climb) / 2) * 3600
}

/// How someone goes against the standard pace: 1 is the standard, 2 takes twice as long.
public struct Pace: Sendable, Equatable {
    public let factor: Double

    /// From a recording so far. Nil until it holds 15 minutes of moving and 1 km or 150 m of climb: less says nothing
    /// yet. Kept between half and twice the standard, so a lift or a long stop cannot send the arrival anywhere.
    public init?(_ stats: TrackStats) {
        guard stats.moving >= 900, stats.distance >= 1000 || stats.ascent >= 150 else { return nil }
        factor = min(2, max(0.5, stats.moving / standardTime(distance: stats.distance, ascent: stats.ascent)))
    }
}

/// Seconds to the end of a line, for the metres left along it and to climb: at the person's own pace when the
/// recording has given it, at the standard one before.
public func timeLeft(distance: Double, ascent: Double?, pace: Pace?) -> TimeInterval {
    standardTime(distance: distance, ascent: ascent ?? 0) * (pace?.factor ?? 1)
}
