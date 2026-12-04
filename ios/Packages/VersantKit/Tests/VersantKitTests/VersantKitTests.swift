import Foundation
import Testing
@testable import VersantKit

private let t0 = Date(timeIntervalSince1970: 1_800_000_000)

/// Points going north from (46, 7): `step` metres and `dt` seconds apart, at the given altitudes.
private func line(_ eles: [Double], step: Double = 100, dt: TimeInterval = 60, from start: TimeInterval = 0) -> [TrackPoint] {
    eles.enumerated().map { i, ele in
        TrackPoint(lat: 46 + Double(i) * step / 111_195, lon: 7, ele: ele, time: t0 + start + Double(i) * dt)
    }
}

@Test func distanceIsHaversine() {
    let a = TrackPoint(lat: 46, lon: 7), b = TrackPoint(lat: 47, lon: 7)
    #expect(abs(a.distance(to: b) - 111_195) < 10) // one degree of latitude
    #expect(a.distance(to: a) == 0)
}

@Test func statsOfAClimbAndDescent() {
    let stats = TrackStats([line([1000, 1050, 1100, 1060, 1000])])
    #expect(abs(stats.distance - 400) < 1)
    #expect(stats.ascent == 100)
    #expect(stats.descent == 100)
    #expect(stats.maxEle == 1100)
    #expect(stats.minEle == 1000)
    #expect(stats.elapsed == 240)
    #expect(stats.moving == 240)
    #expect(stats.climbing == 120)
    #expect(abs(stats.ascentRate - 3000) < 1) // 100 m in 2 minutes
    #expect(abs(stats.averageSpeed - 400.0 / 240) < 0.01)
    #expect(stats.points == 5)
}

@Test func altitudeWobbleIsNotClimbing() {
    // ±3 m of GPS noise on flat ground, then a real 10 m step.
    let stats = TrackStats([line([1000, 1003, 999, 1002, 998, 1001, 1010])])
    #expect(stats.ascent == 10)
    #expect(stats.descent == 0)
}

@Test func standingStillIsNotMovingTime() {
    var points = line([1000, 1000])
    points.append(TrackPoint(lat: points[1].lat + 1e-7, lon: 7, ele: 1000, time: t0 + 660)) // 1 cm in 10 minutes
    let stats = TrackStats([points])
    #expect(stats.moving == 60)
    #expect(stats.elapsed == 660)
}

@Test func aPauseCountsForNothing() {
    // Second segment starts 2 km away and 500 m higher (a lift taken while paused).
    let up = line([1000, 1100])
    let after = line([1600, 1650], from: 3600).map { TrackPoint(lat: $0.lat + 0.02, lon: $0.lon, ele: $0.ele, time: $0.time) }
    let stats = TrackStats([up, after])
    #expect(abs(stats.distance - 200) < 1)
    #expect(stats.ascent == 150)
    #expect(stats.moving == 120)
    #expect(stats.elapsed == 3660)
}

@Test func tracesWithoutTimeStillHaveDistanceAndAscent() {
    let drawn = line([500, 700]).map { TrackPoint(lat: $0.lat, lon: $0.lon, ele: $0.ele) }
    let stats = TrackStats([drawn])
    #expect(abs(stats.distance - 100) < 1)
    #expect(stats.ascent == 200)
    #expect(stats.elapsed == 0 && stats.moving == 0 && stats.ascentRate == 0)
}

@Test func filterDropsVagueFixesJitterAndJumps() {
    var filter = FixFilter()
    let p = line([0, 0, 0], step: 20, dt: 10)
    // #expect cannot call a mutating method, so each answer is taken first.
    func kept(_ point: TrackPoint, _ accuracy: Double) -> Bool { filter.accept(point, accuracy: accuracy) }
    let answers = [
        kept(p[0], 8),
        kept(p[1], 120),                                                  // too vague
        kept(p[1], -1),                                                   // invalid
        kept(TrackPoint(lat: p[0].lat + 1e-5, lon: 7, time: t0 + 5), 5),  // 1 m away
        kept(TrackPoint(lat: 47, lon: 7, time: t0 + 6), 5),               // 111 km in 6 s
        kept(TrackPoint(lat: p[1].lat, lon: 7, time: t0 - 5), 5),         // older than the last
        kept(p[1], 8),
        kept(p[1], 8),                                                    // the same place again
    ]
    #expect(answers == [true, false, false, false, false, false, true, false])
    filter.reset()
    let afterPause = kept(p[1], 8) // after a pause the same place starts the new segment
    #expect(afterPause)
}

@Test func gpxRoundTripKeepsSegmentsAltitudeAndTime() throws {
    let segments = [line([1000, 1050.5]), line([1100, 1200], from: 600)]
    let text = GPX.write(name: "Bel Oiseau <N> & co", sport: .skitouring, segments: segments)
    let doc = try GPX.parse(Data(text.utf8))
    #expect(doc.name == "Bel Oiseau <N> & co")
    #expect(doc.sport == .skitouring)
    #expect(doc.segments.count == 2)
    #expect(doc.segments[0][1].ele == 1050.5)
    #expect(doc.segments[1][0].time == segments[1][0].time)
    #expect(abs(doc.segments[0][1].lat - segments[0][1].lat) < 1e-7)
    #expect(TrackStats(doc.segments).ascent == TrackStats(segments).ascent)
}

@Test func gpxReadsRoutesFractionalSecondsAndRejectsRubbish() throws {
    let route = """
    <gpx version="1.1"><rte><name>Drawn</name><rtept lat="45.9" lon="6.8"><ele>1200</ele></rtept>
    <rtept lat="45.91" lon="6.81"/></rte><wpt lat="1" lon="1"><name>Hut</name></wpt></gpx>
    """
    let doc = try GPX.parse(Data(route.utf8))
    #expect(doc.name == "Drawn")
    #expect(doc.segments == [[TrackPoint(lat: 45.9, lon: 6.8, ele: 1200), TrackPoint(lat: 45.91, lon: 6.81)]])

    let watch = "<gpx><trk><trkseg><trkpt lat=\"45\" lon=\"6\"><time>2026-03-08T07:30:15.250Z</time></trkpt></trkseg></trk></gpx>"
    let time = try #require(try GPX.parse(Data(watch.utf8)).segments[0][0].time)
    #expect(abs(time.timeIntervalSince1970 - 1_772_955_015.25) < 0.01)

    #expect(throws: GPX.ParseError.notGPX) { try GPX.parse(Data("<html><body>404</body></html>".utf8)) }
    #expect(throws: GPX.ParseError.notGPX) { try GPX.parse(Data("not xml".utf8)) }
    #expect(throws: GPX.ParseError.empty) { try GPX.parse(Data("<gpx><trk><trkseg/></trk></gpx>".utf8)) }
    // A point outside the globe is skipped, not kept as a spike across the map.
    #expect(throws: GPX.ParseError.empty) { try GPX.parse(Data("<gpx><trk><trkseg><trkpt lat=\"460\" lon=\"6\"/></trkseg></trk></gpx>".utf8)) }
}

@Test func activitySummaryAndThinning() throws {
    let segments = [line(Array(stride(from: 1000.0, to: 1500, by: 1)), step: 10, dt: 5)]
    let activity = Activity(name: "Test", sport: .hiking, start: t0, segments: segments)
    #expect(activity.preview.count == 80)
    #expect(activity.preview.first == [segments[0][0].lat, 7])
    #expect(activity.preview.last == [segments[0][499].lat, 7])
    #expect(activity.stats.ascent == 496) // 499 m in 4 m steps
    let back = try JSONDecoder().decode(Activity.self, from: JSONEncoder().encode(activity))
    #expect(back == activity)

    let samples = profile(segments, samples: 100)
    #expect(samples.count == 100)
    #expect(samples.first?.distance == 0)
    #expect(abs((samples.last?.distance ?? 0) - 4990) < 5)
    #expect(samples.last?.ele == 1499)
}

@Test func recordingLogSurvivesACrashMidLine() throws {
    let header = RecordingLog.Header(sport: .hiking, start: t0, followed: "c2c/route/45139")
    let points = line([1000, 1010, 1020, 1030])
    var log = RecordingLog.line(header) + RecordingLog.line(points[0]) + RecordingLog.line(points[1])
    log += RecordingLog.pause + RecordingLog.pause // paused, resumed without moving, paused again
    log += RecordingLog.line(points[2]) + RecordingLog.line(points[3])
    log += Data(#"{"lat":46.2,"lo"#.utf8) // the battery died in the middle of a write

    let found = try #require(RecordingLog.parse(String(decoding: log, as: UTF8.self)))
    #expect(found.header == header)
    #expect(found.segments == [[points[0], points[1]], [points[2], points[3]]])

    #expect(RecordingLog.parse("") == nil)
    #expect(RecordingLog.parse("rubbish\n") == nil)
    // A header and a single point is not a trace.
    #expect(RecordingLog.parse(String(decoding: RecordingLog.line(header) + RecordingLog.line(points[0]), as: UTF8.self)) == nil)
}

@Test func routeGuidePlacesAPositionOnTheLine() throws {
    // 400 m north, climbing 200 m.
    let guide = RouteGuide([line([1000, 1050, 1100, 1150, 1200])])
    #expect(abs(guide.length - 400) < 1)
    #expect(guide.ascent == 200)

    // 250 m along, 60 m east of the line.
    let off = TrackPoint(lat: 46 + 250.0 / 111_195, lon: 7 + 60 / (111_195 * cos(46 * Double.pi / 180)))
    let p = try #require(guide.progress(at: off))
    #expect(abs(p.offRoute - 60) < 1)
    #expect(abs(p.along - 250) < 2)
    #expect(abs(p.remaining - 150) < 2)
    #expect(abs((p.remainingAscent ?? 0) - 75) < 5)
    #expect(abs(p.toward - 270) < 1) // the line is to the west

    // Before the start and past the end, the ends of the line are the nearest places.
    let before = try #require(guide.progress(at: TrackPoint(lat: 46 - 0.001, lon: 7)))
    #expect(before.along == 0 && abs(before.offRoute - 111) < 2)
    let past = try #require(guide.progress(at: TrackPoint(lat: 46.01, lon: 7)))
    #expect(abs(past.remaining) < 0.001 && past.remainingAscent == 0)

    #expect(RouteGuide([[TrackPoint(lat: 46, lon: 7)]]).progress(at: off) == nil)
    #expect(RouteGuide([line([0, 0]).map { TrackPoint(lat: $0.lat, lon: $0.lon) }]).ascent == nil)
}

@Test func routeGuideKeepsGoingForwardOnAnOutAndBack() throws {
    let up = line([1000, 1100, 1200])
    let guide = RouteGuide([up + up.reversed().dropFirst()]) // 200 m up, the same 200 m down
    let halfway = TrackPoint(lat: 46 + 100.0 / 111_195, lon: 7)
    let goingUp = try #require(guide.progress(at: halfway))
    #expect(abs(goingUp.along - 100) < 1)
    let comingDown = try #require(guide.progress(at: halfway, after: 250)) // already past the top
    #expect(abs(comingDown.along - 300) < 1)
    #expect(abs(comingDown.remaining - 100) < 1)
}

@Test func theAlarmRingsOnceWhenTheWalkerLeavesTheLine() throws {
    let guide = RouteGuide([line([1000, 1000, 1000, 1000, 1000])])
    func east(_ metres: Double) -> TrackPoint { TrackPoint(lat: 46 + 200.0 / 111_195, lon: 7 + metres / (111_195 * cos(46 * Double.pi / 180))) }
    var alarm = OffRouteAlarm()
    func ring(_ metres: Double) -> Bool { alarm.leftLine(guide.progress(at: east(metres)), accuracy: 5) }
    #expect(!ring(500)) // walking to the line: it was never joined
    #expect(!ring(10))
    #expect(ring(80))
    #expect(!ring(100))  // still off: said once
    #expect(!ring(55))   // back under the limit, not yet on the line
    #expect(!ring(70))   // a wobble around the limit rings nothing
    #expect(!ring(5))
    #expect(ring(90))    // on the line again, then off again
    let withNoLine = alarm.leftLine(nil, accuracy: 5)
    #expect(!withNoLine)
}

@Test func aSharedPlanLinkGivesItsLine() throws {
    // Both texts made by encodeLine in web/src/geo.ts.
    let line = try #require(decodeLine("BobQVLSrsgRkjAHaAWAE7BiQA8gBZA"))
    #expect(line.count == 2)
    #expect(line[0].map(\.lat) == [46.06682, 46.06752, 46.068])
    #expect(line[0].map(\.lon) == [6.93251, 6.93301, 6.9341])
    #expect(line[1] == [TrackPoint(lat: 46.07, lon: 6.95), TrackPoint(lat: 46.0705, lon: 6.951)])
    #expect(decodeLine("BJ-NBo-vqAQBAw") == [[TrackPoint(lat: -45.25, lon: -0.5), TrackPoint(lat: -45.25002, lon: -0.50001)]])
    #expect(decodeLine("BobQVLSrsgRkjAHaAWAE7BiQA8gBZ") == nil) // cut short
    #expect(decodeLine("not a line!") == nil)

    let link = "https://versant.quentinvedrenne.com/?plan=skitour.BobQVLSrsgRkjAHaAWAE7BiQA8gBZA&name=Bel%20Oiseau"
    #expect(SharedLink(link) == .plan(name: "Bel Oiseau", sport: .skitouring, line: line))
    #expect(SharedLink(" http://127.0.0.1:8787/?plan=BJ-NBo-vqAQBAw\n") == .plan(name: nil, sport: nil, line: decodeLine("BJ-NBo-vqAQBAw")!))
    #expect(SharedLink("https://rimaye.quentinvedrenne.com/?plan=kayak.BJ-NBo-vqAQBAw") == .plan(name: nil, sport: nil, line: decodeLine("BJ-NBo-vqAQBAw")!))
    #expect(SharedLink("https://rimaye.quentinvedrenne.com/?doc=c2c/route/45139#13/46/7") == .itinerary(ref: "c2c/route/45139"))
    #expect(SharedLink("https://versant.quentinvedrenne.com/?doc=c2c/route/..%2Fadmin") == nil)
    #expect(SharedLink("https://versant.quentinvedrenne.com/?plan=hiking.garbage") == nil)
    #expect(SharedLink("bel oiseau") == nil)
}

@Test func bearingsAndElevationAngles() {
    let here = TrackPoint(lat: 46, lon: 7)
    #expect(abs(Sight.bearing(from: here, to: TrackPoint(lat: 46.1, lon: 7))) < 0.01)            // north
    #expect(abs(Sight.bearing(from: here, to: TrackPoint(lat: 46, lon: 7.1)) - 90) < 0.1)       // east
    #expect(abs(Sight.bearing(from: here, to: TrackPoint(lat: 45.9, lon: 7)) - 180) < 0.01)     // south
    #expect(abs(Sight.bearing(from: here, to: TrackPoint(lat: 46, lon: 6.9)) - 270) < 0.1)      // west

    // 1,000 m higher at 1,000 m is 45° up, less the tiny drop of the curve.
    #expect(abs(Sight.elevationAngle(distance: 1000, eye: 0, target: 1000) - .pi / 4) < 0.001)
    // The sea horizon: something at eye level 100 km away is about 680 m below the horizontal.
    let drop = tan(Sight.elevationAngle(distance: 100_000, eye: 0, target: 0)) * 100_000
    #expect(abs(drop + 683) < 15)
}

@Test func aRidgeHidesWhatIsBehindIt() {
    let eye = TrackPoint(lat: 46, lon: 7, ele: 1002)
    let summit = TrackPoint(lat: 46.09, lon: 7, ele: 3000) // 10 km north
    // Flat valley at 1,000 m, with a wall of `wall` metres 2 km from the eye.
    func terrain(wall: Double) -> (Double, Double) -> Double? {
        { lat, _ in abs(lat - 46.018) < 0.002 ? wall : 1000 }
    }
    #expect(Sight.isVisible(from: eye, to: summit, height: terrain(wall: 1300))) // summit is 11° up, wall 8.5°
    #expect(!Sight.isVisible(from: eye, to: summit, height: terrain(wall: 1600))) // wall 16.6° up
    #expect(Sight.isVisible(from: eye, to: summit) { _, _ in nil })              // no terrain data: do not hide
    // The summit's own flank, in the last stretch, does not hide it.
    #expect(Sight.isVisible(from: eye, to: summit) { lat, _ in lat > 46.0875 ? 3050 : 1000 })
}

@Test func projectionPutsWhatTheCameraAimsAtInTheMiddle() throws {
    let attitude = Sight.Attitude(bearing: 40, pitch: 0.1)
    let aim = Sight.aim(of: attitude)
    #expect(abs(aim.bearing - 40) < 1e-9 && abs(aim.pitch - 0.1) < 1e-9)

    func spot(_ bearing: Double, _ elevation: Double) -> (x: Double, y: Double)? {
        Sight.project(Sight.direction(bearing: bearing, elevation: elevation), attitude: attitude, focal: 500, width: 400, height: 800)
    }
    let centre = try #require(spot(40, 0.1))
    #expect(abs(centre.x - 200) < 1e-6 && abs(centre.y - 400) < 1e-6)
    let right = try #require(spot(50, 0.1)) // a bearing further clockwise is to the right
    #expect(right.x > 280 && abs(right.y - 400) < 12)
    let above = try #require(spot(40, 0.3)) // higher in the sky is higher on the screen (smaller y)
    #expect(abs(above.x - 200) < 1e-6 && abs(above.y - (400 - 500 * tan(0.2))) < 1e-6)
    #expect(spot(220, 0) == nil)            // behind the phone

    // CoreMotion's matrix for a phone lying flat, top towards north, is the identity: the camera looks down.
    let flat = Sight.aim(of: Sight.Attitude(rows: [1, 0, 0, 0, 1, 0, 0, 0, 1]))
    #expect(abs(flat.pitch + .pi / 2) < 1e-9)
}

@Test func terrainTileOfAPlace() {
    // Chamonix at zoom 10: x = 186.8694 / 360 × 1024 = 531.5, y = (1 − asinh(tan 45.9237°) / π) / 2 × 1024 = 364.7.
    let t = Sight.tile(lat: 45.9237, lon: 6.8694, zoom: 10)
    #expect(t.x == 531 && t.y == 364)
    #expect((0..<512).contains(t.px) && (0..<512).contains(t.py))
    let origin = Sight.tile(lat: 85.05, lon: -180, zoom: 3)
    #expect(origin.x == 0 && origin.y == 0 && origin.px == 0)
}

@Test func compassPointsAreTheNearestOfEight() {
    #expect(Sight.compassPoint(0) == "N")
    #expect(Sight.compassPoint(22) == "N")
    #expect(Sight.compassPoint(23) == "NE")
    #expect(Sight.compassPoint(90) == "E")
    #expect(Sight.compassPoint(225) == "SW")
    #expect(Sight.compassPoint(338) == "N")
    #expect(Sight.compassPoint(-90) == "W")
}

@Test func turningTakesTheShortWayRoundNorth() {
    #expect(Sight.turn(from: 350, to: 10) == 20)
    #expect(Sight.turn(from: 10, to: 350) == -20)
    #expect(Sight.turn(from: 90, to: 90) == 0)
    #expect(Sight.turn(from: 0, to: 180) == -180)
    #expect(Sight.turn(from: 30, to: 30 + 720 + 5) == 5)
}

@Test func recentClimbRateLooksAtTheLastFiveMinutes() {
    // 10 m a minute for ten minutes is 600 m/h.
    #expect(abs((recentClimbRate(of: line(Array(stride(from: 1000.0, through: 1100, by: 10)))) ?? 0) - 600) < 1)
    // A fast first minute, then flat for five: not climbing any more.
    #expect(recentClimbRate(of: line([1000, 1100, 1100, 1100, 1100, 1100, 1100])) == nil)
    #expect(recentClimbRate(of: line([1000, 1010], dt: 30)) == nil) // too early to say
    #expect(recentClimbRate(of: line([1100, 1050, 1000])) == nil)   // going down
    #expect(recentClimbRate(of: []) == nil)
}

@Test func offTheLineOnlyBeyondWhatTheGPSWanders() {
    func off(_ metres: Double, accuracy: Double) -> Bool {
        RouteProgress(offRoute: metres, along: 0, remaining: 0, toward: 0).isOffRoute(accuracy: accuracy)
    }
    #expect(!off(55, accuracy: 5))
    #expect(off(65, accuracy: 5))
    #expect(!off(90, accuracy: 50)) // a vague fix is given twice its accuracy
    #expect(off(110, accuracy: 50))
}

@Test func profileSamplesStayDistinctAcrossAPause() {
    // The gap of a pause counts for nothing: the first point after it stands at the distance of the last before.
    let samples = profile([line([1000, 1100]), line([1100, 1200])])
    #expect(samples.count == 4)
    #expect(samples[1].distance == samples[2].distance)
    #expect(Set(samples.map(\.id)).count == samples.count)
}

/// A 512 px terrain tile whose height is a function of its pixel.
private func terrain(_ height: (_ x: Int, _ y: Int) -> Float) -> [Float] {
    (0..<512 * 512).map { height($0 % 512, $0 / 512) }
}

private func pixel(_ picture: [UInt8], _ x: Int, _ y: Int, size: Int) -> (r: Int, g: Int, b: Int) {
    let i = (y * size + x) * 4
    return (Int(picture[i]), Int(picture[i + 1]), Int(picture[i + 2]))
}

@Test func anOfflineAreaTakesDetailInsideAndTheWideViewAround() {
    // 10 km around Chamonix.
    let area = Bounds(south: 45.88, west: 6.80, north: 45.97, east: 6.93)
    let tiles = Relief.tiles(for: area)
    let detail = tiles.filter { $0.z == Relief.detailZoom }, wide = tiles.filter { $0.z == Relief.wideZoom }
    #expect(detail.count + wide.count == tiles.count)
    #expect((4...9).contains(detail.count))
    #expect((9...25).contains(wide.count))
    #expect(Set(tiles).count == tiles.count)
    // Every detail tile lies in a wide tile that was taken too.
    #expect(detail.allSatisfy { wide.contains($0.ancestor(at: Relief.wideZoom)) })
    #expect(abs(TileID(z: 12, x: 2126, y: 1459).metresPerPixel - 13.3) < 0.3)

    let line = Bounds(around: [TrackPoint(lat: 46.0, lon: 7.1), TrackPoint(lat: 46.2, lon: 6.9)])
    #expect(line == Bounds(south: 46.0, west: 6.9, north: 46.2, east: 7.1))
    #expect(Bounds(around: []) == nil)
    let grown = Bounds(south: 46, west: 7, north: 46, east: 7).grown(by: 1000)
    #expect(abs(grown.north - grown.south - 2000 / TrackPoint.metresPerDegree) < 1e-9)
    #expect(grown.east - grown.west > grown.north - grown.south) // a degree of longitude is shorter
}

@Test func mapZoomsDrawFromTheStoredZooms() {
    #expect(Relief.sourceZoom(for: 15) == 12)
    #expect(Relief.sourceZoom(for: 12) == 12)
    #expect(Relief.sourceZoom(for: 11) == 10)
    #expect(Relief.sourceZoom(for: 9) == nil)
}

@Test func theWindowReadsTheRightSquareOfAPatch() {
    // A height that says where it was read: pixel (x, y) holds x + 1000 y at its centre.
    let patch = Relief.Patch(width: 512, height: 512, values: terrain { x, y in Float(x + 1000 * y) })
    // The square that starts at (256, 128), 4 px wide, drawn 8 px wide with 2 px of border.
    let window = Relief.window(patch, x: 256, y: 128, span: 4, size: 8, border: 2)
    #expect(window.count == 12 * 12)
    // The first pixel's centre is a quarter of a terrain pixel in: a quarter before the centre of pixel 256.
    #expect(abs(window[2 * 12 + 2] - (255.75 + 1000 * 127.75)) < 0.01)
    #expect(abs(window[9 * 12 + 9] - (259.25 + 1000 * 131.25)) < 0.01)   // last pixel
    #expect(abs(window[0] - (254.75 + 1000 * 126.75)) < 0.01)            // the border reaches outside the square
    // At the patch's edge the border holds the edge value instead of reading past it.
    let whole = Relief.window(patch, x: 0, y: 0, span: 512, size: 512, border: 1)
    #expect(whole[0] == 0)
    #expect(abs(whole[513 * 514 + 513] - patch.values[511 * 512 + 511]) < 2)
}

@Test func flatGroundIsOneColourAndSteepGroundTakesItsSlopeClass() {
    let size = 16, flat = [Float](repeating: 1500, count: 18 * 18)
    let plain = Relief.shade(flat, size: size, cell: 13)
    let first = pixel(plain, 0, 0, size: size)
    #expect((0..<size * size).allSatisfy { pixel(plain, $0 % size, $0 / size, size: size) == first })
    #expect(first.g > 150) // meadow tones, lit

    #expect(Relief.slopeColour(degrees: 29.9) == nil)
    #expect(Relief.slopeColour(degrees: 32)?.g == 221)
    #expect(Relief.slopeColour(degrees: 37)?.g == 150)
    #expect(Relief.slopeColour(degrees: 42)?.r == 230)
    #expect(Relief.slopeColour(degrees: 50)?.b == 190)

    // A face rising to the east at 38°: orange over the shading, redder than the same ground flat.
    let rise = Float(13 * tan(38 * Double.pi / 180))
    let face: [Float] = (0..<18 * 18).map { 1500 + Float($0 % 18) * rise }
    let steep = pixel(Relief.shade(face, size: size, cell: 13), 9, 3, size: size)
    #expect(steep.r > steep.b + 60)
    #expect(steep.r - steep.g > first.r - first.g + 20)
}

@Test func theLightComesFromTheNorthWest() {
    let size = 8
    // Gentle slopes (11°, below any slope colour), one facing north-west and one facing south-east.
    let steps: [Float] = (0..<100).map { Float($0 % 10 + $0 / 10) * 2.5 }
    let towardsLight = steps.map { 1500 + $0 }
    let awayFromIt = steps.map { 1500 - $0 }
    let lit = pixel(Relief.shade(towardsLight, size: size, cell: 13), 4, 0, size: size)
    let shaded = pixel(Relief.shade(awayFromIt, size: size, cell: 13), 4, 0, size: size)
    #expect(lit.g > shaded.g + 25)
}

@Test func contoursFallWhereTheGroundCrossesALevel() {
    let size = 32
    // A ramp of 4 m a pixel to the east, from 1,490 m: it crosses 1,500, 1,520... every five pixels.
    let ramp: [Float] = (0..<34 * 34).map { 1486 + Float($0 % 34) * 4 }
    #expect(Relief.contourInterval(cell: 13) == 20)
    #expect(Relief.contourInterval(cell: 26) == 50)
    #expect(Relief.contourInterval(cell: 53) == 100)
    let picture = Relief.shade(ramp, size: size, cell: 13)
    let row = (0..<size).map { pixel(picture, $0, 5, size: size).g }
    let ground = row.max()!
    let lines = row.indices.filter { row[$0] < ground - 20 }
    #expect(lines == [2, 7, 12, 17, 22, 27])
    // 1,500 m is a fifth line: drawn heavier than 1,520 m.
    #expect(row[2] < row[7] - 15)
}

@Test func everySportHasItsStravaType() {
    #expect(Sport.skitouring.stravaType == "BackcountrySki")
    #expect(Sport.mountaineering.stravaType == "Hike") // Strava has no mountaineering
    #expect(Sport.other.stravaType == "Workout")
    #expect(Set(Sport.allCases.map(\.stravaType)).count == Sport.allCases.count - 1)
}

@Test func stravaTokensAreReadAsTheServerGivesThemAndRunOutAMinuteEarly() throws {
    let answer = Data(#"{"access_token":"a4b","refresh_token":"e5n","expires_at":1800000000}"#.utf8)
    let tokens = try JSONDecoder().decode(StravaTokens.self, from: answer)
    #expect(tokens == StravaTokens(accessToken: "a4b", refreshToken: "e5n", expiresAt: 1_800_000_000))
    #expect(!tokens.expired(at: t0 - 61))
    #expect(tokens.expired(at: t0 - 59))
}

@Test func theCodeIsReadFromStravasAnswerToOurOwnQuestion() throws {
    func back(_ query: String) -> URL { URL(string: "versant://versant.quentinvedrenne.com/strava?\(query)")! }
    #expect(try StravaCallback.code(in: back("state=s1&code=abc&scope=read,activity:write"), state: "s1") == "abc")
    #expect(throws: StravaCallback.Refusal.notOurs) {
        try StravaCallback.code(in: back("state=other&code=abc&scope=activity:write"), state: "s1")
    }
    #expect(throws: StravaCallback.Refusal.declined) { try StravaCallback.code(in: back("state=s1&error=access_denied"), state: "s1") }
    #expect(throws: StravaCallback.Refusal.noUploadRight) { try StravaCallback.code(in: back("state=s1&code=abc&scope=read"), state: "s1") }
}

@Test func anUploadIsFollowedByItsIdUntilStravaNamesTheActivity() {
    let waiting = #"{"id":123456,"id_str":"123456","external_id":"a.gpx","error":null,"status":"Your activity is still being processed.","activity_id":null}"#
    let taken = StravaUpload(Data(waiting.utf8))
    #expect(taken?.id == "123456" && taken?.activity == nil && taken?.error == nil)
    let ready = StravaUpload(Data(#"{"id":123456,"error":null,"status":"Your activity is ready.","activity_id":16345678901}"#.utf8))
    #expect(ready?.id == "123456" && ready?.activity == 16_345_678_901)
    #expect(StravaUpload(Data("{}".utf8)) == nil)
    #expect(StravaUpload(Data("<html>Bad Gateway</html>".utf8)) == nil)
}

@Test(arguments: [
    ("Test_Walk.gpx duplicate of activity 21234316", 21_234_316),
    ("a.gpx.gz duplicate of <a href='/activities/5881234' target='_blank'>Hike 2</a>", 5_881_234),
])
func aFileStravaAlreadyHasIsItsActivity(error: String, activity: Int) throws {
    let answer = try JSONSerialization.data(withJSONObject: ["id_str": "9", "error": error, "status": "There was an error processing your activity."])
    let refused = StravaUpload(answer)
    #expect(refused?.activity == activity && refused?.error == nil)
}

@Test func aRefusalIsSaidWithoutItsHtml() {
    let empty = StravaUpload(Data(#"{"id_str":"9","activity_id":null,"error":"The file is <strong>empty</strong>"}"#.utf8))
    #expect(empty?.activity == nil && empty?.error == "The file is empty")
    let fault = StravaUpload(Data(#"{"message":"Bad Request","errors":[{"resource":"Upload","code":"invalid"}]}"#.utf8))
    #expect(fault?.id == nil && fault?.error == "Bad Request")
}

@Test func anUploadFormCarriesItsFieldsThenTheFileUntouched() {
    let file = Data([0x1f, 0x8b, 0, 13, 10, 45, 45, 255])
    let body = Multipart.body(fields: ["data_type": "gpx.gz", "name": "Bel Oiseau"], file: file, named: "ab-12.gpx.gz", boundary: "xyz")
    var expected = Data("--xyz\r\nContent-Disposition: form-data; name=\"data_type\"\r\n\r\ngpx.gz\r\n".utf8)
    expected.append(Data("--xyz\r\nContent-Disposition: form-data; name=\"name\"\r\n\r\nBel Oiseau\r\n".utf8))
    expected.append(Data("--xyz\r\nContent-Disposition: form-data; name=\"file\"; filename=\"ab-12.gpx.gz\"\r\n".utf8))
    expected.append(Data("Content-Type: application/octet-stream\r\n\r\n".utf8))
    expected.append(file)
    expected.append(Data("\r\n--xyz--\r\n".utf8))
    #expect(body == expected)
}

@Test func aGzippedFileIsSmallAndOpensWithGunzip() throws {
    #expect(Gzip.crc32(Data("123456789".utf8)) == 0xCBF4_3926) // the checksum's usual test value
    let gpx = Data(String(repeating: "<trkpt lat=\"46.0851200\" lon=\"6.9778600\"><ele>1303.0</ele></trkpt>\n", count: 2000).utf8)
    let packed = try Gzip.pack(gpx)
    #expect(packed.count < gpx.count / 8)
    #if os(macOS)
    // gunzip checks the header, the checksum and the length.
    let file = URL.temporaryDirectory.appending(path: "\(UUID().uuidString).gz")
    try packed.write(to: file)
    defer { try? FileManager.default.removeItem(at: file) }
    let gunzip = Process(), out = Pipe()
    gunzip.executableURL = URL(filePath: "/usr/bin/gunzip")
    gunzip.arguments = ["-c", file.path]
    gunzip.standardOutput = out
    try gunzip.run()
    let unpacked = out.fileHandleForReading.readDataToEndOfFile()
    gunzip.waitUntilExit()
    #expect(gunzip.terminationStatus == 0)
    #expect(unpacked == gpx)
    #endif
}

@Test func aSmallMapTurnsWithTheWayTheScreenLooks() {
    let here = TrackPoint(lat: 46, lon: 7)
    let east = TrackPoint(lat: 46, lon: 7 + 100 / (TrackPoint.metresPerDegree * cos(46 * Double.pi / 180)))
    let north = TrackPoint(lat: 46 + 100 / TrackPoint.metresPerDegree, lon: 7)
    // North up: east is to the right, north is ahead.
    #expect(abs(east.offset(from: here).right - 100) < 0.01 && abs(east.offset(from: here).ahead) < 0.01)
    #expect(abs(north.offset(from: here).ahead - 100) < 0.01 && abs(north.offset(from: here).right) < 0.01)
    // Looking east: what lies east is ahead, what lies north is on the left.
    #expect(abs(east.offset(from: here, up: 90).ahead - 100) < 0.01 && abs(east.offset(from: here, up: 90).right) < 0.01)
    #expect(abs(north.offset(from: here, up: 90).right + 100) < 0.01)
}
