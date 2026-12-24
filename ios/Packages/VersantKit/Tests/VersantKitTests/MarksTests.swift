import Foundation
import Testing
@testable import VersantKit

/// A day out drawn as legs: each goes north at `speed` metres a second and up at `climb` metres a second for `minutes`.
private func day(_ legs: [(minutes: Double, speed: Double, climb: Double)]) -> [TrackPoint] {
    var points = [TrackPoint(lat: 45.9, lon: 6.5, ele: 1000, time: Date(timeIntervalSince1970: 1_800_000_000))]
    for leg in legs {
        for _ in 0..<Int(leg.minutes * 6) { // a point every ten seconds
            let last = points[points.count - 1]
            points.append(TrackPoint(lat: last.lat + leg.speed * 10 / TrackPoint.metresPerDegree, lon: last.lon,
                                     ele: last.ele! + leg.climb * 10, time: last.time! + 10))
        }
    }
    return points
}

private let tour = [(120.0, 0.8, 0.14), (20.0, 0.0, 0.0), (30.0, -3.2, -0.56)]

@Test func a_clean_recording_keeps_its_ends_and_finds_its_top() throws {
    let points = day(tour)
    let marks = try #require(Marks.suggested(for: [points], sport: .skitouring))
    #expect(marks.start == 0 && marks.end == points.count - 1)
    // The top is where the climb stops, the way down where the break ends: within a minute.
    #expect(abs(marks.top - 720) <= 8 && abs(marks.down - 840) <= 8, "\(marks)")
}

@Test func the_drive_home_and_the_evening_there_are_left_out() throws {
    let points = day(tour + [(8, 0, 0), (40, 15, -0.3), (90, 0.05, 0)])
    let marks = try #require(Marks.suggested(for: [points], sport: .skitouring))
    #expect(abs(marks.end - 1020) <= 3, "\(marks)")
    #expect(abs(marks.top - 720) <= 8, "\(marks)")
}

@Test func the_drive_to_the_start_is_left_out() throws {
    let points = day([(30, 14, 0.2), (10, 0, 0)] + tour)
    let marks = try #require(Marks.suggested(for: [points], sport: .hiking))
    #expect(abs(marks.start - 240) <= 3, "\(marks)")
}

@Test func a_fast_run_down_is_not_a_car() throws {
    let points = day([(120, 0.8, 0.14), (8, -9, -2.1)])
    let marks = try #require(Marks.suggested(for: [points], sport: .skitouring))
    #expect(marks.end == points.count - 1)
}

@Test func a_line_with_no_times_or_heights_keeps_its_ends() throws {
    let points = day(tour).map { TrackPoint(lat: $0.lat, lon: $0.lon) }
    let marks = try #require(Marks.suggested(for: [points], sport: .hiking))
    #expect(marks.start == 0 && marks.end == points.count - 1)
    #expect(marks.top > 700 && marks.down < 860)
    #expect(Marks.suggested(for: [[points[0]]], sport: .hiking) == nil)
}

@Test func the_marks_stay_in_order_when_one_moves() {
    let points = day(tour), marks = Marks(start: 0, top: 720, down: 840, end: 1020)
    #expect(marks.moving(.top, to: 900, in: points) == Marks(start: 0, top: 900, down: 900, end: 1020))
    #expect(marks.moving(.down, to: 100, in: points) == Marks(start: 0, top: 100, down: 100, end: 1020))
    #expect(marks.moving(.start, to: 5000, in: points).start == 1019)
    // An end before the top: the top is looked for again in what is left.
    let short = marks.moving(.end, to: 300, in: points)
    #expect(short.end == 300 && short.top <= 300 && short.top > 280 && short.down == 300)
}

@Test func a_step_is_a_minute() {
    let points = day(tour), marks = Marks(start: 60, top: 720, down: 840, end: 1020)
    #expect(marks.stepping(.top, 1, in: points).top == 726)
    #expect(marks.stepping(.start, -1, in: points).start == 54)
    #expect(marks.stepping(.end, 1, in: points) == marks, "nothing past the last point")
    #expect(marks.kept == Marks(start: 0, top: 660, down: 780, end: 960))
}

@Test func a_cut_keeps_the_pauses_and_can_be_taken_back() {
    let points = day(tour)
    let recording = [Array(points[0..<400]), Array(points[400..<900]), Array(points[900...])]
    #expect(cut(recording, to: 390...500).map(\.count) == [10, 101])
    #expect(cut(recording, to: 400...899).map(\.count) == [500])
    #expect(cut(recording, to: 0...(points.count - 1)) == recording)

    let whole = Activity(name: "Tour", sport: .skitouring, start: points[0].time!, segments: recording)
    let shorter = whole.cut(at: Marks(start: 60, top: 720, down: 840, end: 1000), of: recording)
    #expect(shorter.start == points[60].time && shorter.stats.distance < whole.stats.distance)
    let back = shorter.cut(at: Marks(start: 0, top: 720, down: 840, end: points.count - 1), of: recording)
    #expect(back.stats == whole.stats && back.preview == whole.preview && back.start == whole.start)
}

@Test func an_activity_saved_before_the_marks_still_opens() throws {
    let points = day(tour)
    let data = try JSONEncoder().encode(Activity(name: "Tour", sport: .hiking, start: points[0].time!, segments: [points]))
    #expect(!String(decoding: data, as: UTF8.self).contains("marks"))
    #expect(try JSONDecoder().decode(Activity.self, from: data).marks == nil)
}
