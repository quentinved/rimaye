import Foundation

/// Where a recording is cut and where it turns, as the ranks of its points counted across its segments: the day
/// starts, reaches the top, starts down, ends. Always in that order. The web page has the same (web/src/marks.ts).
public struct Marks: Codable, Sendable, Equatable {
    public var start: Int
    public var top: Int
    public var down: Int
    public var end: Int

    public init(start: Int, top: Int, down: Int, end: Int) {
        self.start = start
        self.top = top
        self.down = down
        self.end = end
    }

    public enum Name: String, CaseIterable, Sendable, Identifiable {
        case start, top, down, end
        public var id: String { rawValue }
    }

    public subscript(name: Name) -> Int {
        switch name {
        case .start: start
        case .top: top
        case .down: down
        case .end: end
        }
    }

    /// The marks with one moved. A new start or end past the top looks for the top again in what is left; the top
    /// and the way down push each other.
    public func moving(_ name: Name, to rank: Int, in points: [TrackPoint]) -> Marks {
        var out = self
        switch name {
        case .start: out.start = min(max(rank, 0), end - 1)
        case .end: out.end = max(min(rank, points.count - 1), start + 1)
        case .top:
            out.top = min(max(rank, start), end)
            out.down = max(out.top, down)
        case .down:
            out.down = min(max(rank, start), end)
            out.top = min(out.down, top)
        }
        if out.top < out.start || out.down > out.end { (out.top, out.down) = summit(of: points, in: out.start...out.end) }
        return out
    }

    /// One step earlier (-1) or later (1): a minute, or a two-hundredth of a line without times.
    public func stepping(_ name: Name, _ way: Int, in points: [TrackPoint]) -> Marks {
        let from = self[name]
        guard let time = points[from].time else { return moving(name, to: from + way * max(1, points.count / 200), in: points) }
        var to = from + way
        while points.indices.contains(to), let then = points[to].time, abs(then.timeIntervalSince(time)) < 60 { to += way }
        return moving(name, to: to, in: points)
    }

    /// The same marks counted from the start: the ranks in what the cut keeps.
    public var kept: Marks { Marks(start: 0, top: top - start, down: down - start, end: end - start) }

    // MARK: Reading them off the trace

    /// Faster than this over three minutes is a car, not legs or skis: a run down is as fast but far steeper.
    static let carSpeed = 7.0
    static let bikeSpeed = 16.0
    static let roadGrade = 0.12
    static let carWindow: TimeInterval = 180
    /// Staying this close (metres) for this long at either end is the car park or home, not the day.
    static let restRadius = 60.0
    static let restTime: TimeInterval = 300

    /// The marks a trace suggests: the drive at either end and the wait before and after are left out, the top is the
    /// highest point. Nil with fewer than two points.
    public static func suggested(for segments: Segments, sport: Sport) -> Marks? {
        let points = segments.flatMap { $0 }
        guard points.count > 1 else { return nil }
        var day = longestOnFoot(points, limit: sport == .mtb ? bikeSpeed : carSpeed)
        day = withoutRests(points, day)
        let (top, down) = summit(of: points, in: day)
        return Marks(start: day.lowerBound, top: top, down: down, end: day.upperBound)
    }

    /// The stretch between drives that covers the most ground, climbing counted ten times.
    private static func longestOnFoot(_ points: [TrackPoint], limit: Double) -> ClosedRange<Int> {
        let all = 0...(points.count - 1)
        var along = [0.0]
        for i in 1..<points.count { along.append(along[i - 1] + points[i - 1].distance(to: points[i])) }
        var driven = [Bool](repeating: false, count: points.count)
        var j = 0
        for i in points.indices {
            guard let from = points[i].time else { return all } // a line drawn, not recorded
            j = max(j, i)
            while j < points.count - 1, (points[j].time ?? from).timeIntervalSince(from) < carWindow { j += 1 }
            guard let to = points[j].time, to.timeIntervalSince(from) >= carWindow else { break }
            let run = along[j] - along[i]
            let height = abs((points[j].ele ?? 0) - (points[i].ele ?? 0))
            guard run / to.timeIntervalSince(from) > limit, height < roadGrade * run else { continue }
            // Three minutes that start on foot and end in a car are averaged together: only the fast steps are the car's.
            let fast = (i + 1...j).filter { k in
                guard let a = points[k - 1].time, let b = points[k].time, b > a else { return false }
                return (along[k] - along[k - 1]) / b.timeIntervalSince(a) > limit / 2
            }
            if let first = fast.first, let last = fast.last { for k in first...last { driven[k] = true } }
        }
        var best: (range: ClosedRange<Int>, score: Double)?
        var from: Int?
        for i in 0...points.count {
            if i < points.count, !driven[i] {
                from = from ?? i
            } else if let a = from {
                let range = a...(i - 1)
                let stats = TrackStats([Array(points[range])])
                let score = stats.distance + 10 * (stats.ascent + stats.descent)
                if range.count > 1, score > (best?.score ?? -1) { best = (range, score) }
                from = nil
            }
        }
        return best?.range ?? all
    }

    private static func withoutRests(_ points: [TrackPoint], _ day: ClosedRange<Int>) -> ClosedRange<Int> {
        func rested(_ a: Int, _ b: Int) -> Bool {
            guard let from = points[a].time, let to = points[b].time else { return false }
            return to.timeIntervalSince(from) >= restTime
        }
        // Out of the radius is already on the way: back from there to where the walk sets off, or comes in.
        let arrival = points[day.upperBound], departure = points[day.lowerBound]
        var end = day.upperBound
        while end > day.lowerBound, points[end - 1].distance(to: arrival) <= restRadius { end -= 1 }
        while end < day.upperBound, points[end + 1].distance(to: arrival) < points[end].distance(to: arrival) { end += 1 }
        if !rested(end, day.upperBound) { end = day.upperBound }
        var start = day.lowerBound
        while start < end, points[start + 1].distance(to: departure) <= restRadius { start += 1 }
        while start > day.lowerBound, points[start - 1].distance(to: departure) < points[start].distance(to: departure) { start -= 1 }
        if !rested(day.lowerBound, start) { start = day.lowerBound }
        return start < end ? start...end : day
    }
}

/// The highest point of a stretch as the time spent there: when it was reached, when it was left. The farthest point
/// from the start when nothing says how high it is.
func summit(of points: [TrackPoint], in range: ClosedRange<Int>) -> (top: Int, down: Int) {
    let first = points[range.lowerBound]
    let peak = range.max { a, b in
        guard let x = points[a].ele, let y = points[b].ele else {
            return points[a].ele == nil && (points[b].ele != nil || first.distance(to: points[a]) < first.distance(to: points[b]))
        }
        return x < y
    } ?? range.lowerBound
    func there(_ i: Int) -> Bool {
        points[i].distance(to: points[peak]) <= 50 && abs((points[i].ele ?? 0) - (points[peak].ele ?? 0)) <= 15
    }
    var top = peak, down = peak
    while top > range.lowerBound, there(top - 1) { top -= 1 }
    while down < range.upperBound, there(down + 1) { down += 1 }
    return (top, down)
}

/// The points of the ranks `range`, in the segments they came in.
public func cut(_ segments: Segments, to range: ClosedRange<Int>) -> Segments {
    var out: Segments = []
    var first = 0
    for segment in segments {
        let kept = max(range.lowerBound - first, 0)..<max(min(range.upperBound + 1 - first, segment.count), 0)
        if kept.lowerBound < kept.upperBound { out.append(Array(segment[kept])) }
        first += segment.count
    }
    return out
}
