#if DEBUG
import Foundation
import VersantKit

/// Sample data for screenshots and for working on the screens without walking up a mountain (`-demo`, `-demoRecord`).
/// It lives in its own folder in Caches, rebuilt at each launch: the real activities are never touched.
enum Demo {
    /// The line of the Bel Oiseau normal route (Camptocamp route 45139, CC BY-SA), [lat, lon].
    /// Altitudes and times are made up along it: good for a picture, not a record of anything.
    private static let line: [(Double, Double)] = [
        (46.08512, 6.97786), (46.08584, 6.97682), (46.08579, 6.97572), (46.08416, 6.97334), (46.08338, 6.96915),
        (46.08247, 6.96689), (46.08175, 6.9667), (46.08098, 6.96535), (46.08057, 6.9649), (46.08057, 6.96374),
        (46.08097, 6.96283), (46.08245, 6.96366), (46.08362, 6.96358), (46.08424, 6.96132), (46.08446, 6.95821),
        (46.08481, 6.95672), (46.08597, 6.95555), (46.08682, 6.9536), (46.08717, 6.95166), (46.08797, 6.94842),
        (46.08675, 6.94714), (46.0867, 6.94578), (46.08575, 6.94469), (46.08592, 6.9421), (46.08672, 6.9408),
        (46.08747, 6.93802), (46.08846, 6.93717), (46.08967, 6.93638), (46.08962, 6.93535), (46.08917, 6.93477),
        (46.08809, 6.93446), (46.08665, 6.9355), (46.08562, 6.93655), (46.08455, 6.93746), (46.08283, 6.9367),
        (46.08207, 6.93742), (46.08212, 6.93748),
    ]

    /// The Bel Oiseau line to follow, with the made-up altitudes of `track`.
    static var guide: Guide {
        Guide(ref: "c2c/route/45139", title: "Bel Oiseau : Voie Normale par le Col du Bel Oiseau",
              line: [track(hours: 1, end: .now).map { TrackPoint(lat: $0.lat, lon: $0.lon, ele: $0.ele) }])
    }

    /// Where the Peaks tab stands when there is no GPS: the Emosson dam, facing the Mont Blanc massif.
    static let viewpoint = Fix(point: TrackPoint(lat: 46.0668, lon: 6.9325, ele: 1965, time: .now), accuracy: 5)

    static func folder() -> URL {
        let url = URL.cachesDirectory.appending(path: "DemoActivities")
        try? FileManager.default.removeItem(at: url)
        return url
    }

    /// A climb along the line (and back down when `back`), a point every 12 m or so, ending at `end`.
    /// `turn` and `shift` move the same shape elsewhere so the list does not show six times the same thumbnail.
    static func track(climb: Double = 1250, from base: Double = 1303, hours: Double, end: Date, back: Bool = false,
                      turn: Double = 0, stretch: Double = 1, shift: (Double, Double) = (0, 0)) -> [TrackPoint] {
        let origin = line[0]
        let shaped = line.map { p -> (Double, Double) in
            let dy = (p.0 - origin.0) * stretch, dx = (p.1 - origin.1) * stretch
            return (origin.0 + shift.0 + dy * cos(turn) - dx * sin(turn), origin.1 + shift.1 + dx * cos(turn) + dy * sin(turn))
        }
        var up: [(Double, Double)] = []
        for (a, b) in zip(shaped, shaped.dropFirst()) {
            let steps = max(1, Int(TrackPoint(lat: a.0, lon: a.1).distance(to: TrackPoint(lat: b.0, lon: b.1)) / 12))
            for s in 0..<steps {
                let f = Double(s) / Double(steps)
                up.append((a.0 + (b.0 - a.0) * f, a.1 + (b.1 - a.1) * f))
            }
        }
        up.append(shaped[shaped.count - 1])
        // Climbing takes four fifths of the day when there is a way back.
        let path = back ? up + up.reversed().dropFirst() : up
        let total = hours * 3600, start = end.addingTimeInterval(-total)
        return path.enumerated().map { i, p in
            let upward = i < up.count
            let f = upward ? Double(i) / Double(up.count - 1) : 1 - Double(i - up.count + 1) / Double(up.count - 1)
            let eased = f * f * (3 - 2 * f) // gentle at the valley floor and near the top
            let clock = !back ? Double(i) / Double(path.count - 1)
                : upward ? 0.8 * Double(i) / Double(up.count - 1) : 0.8 + 0.2 * Double(i - up.count + 1) / Double(up.count - 1)
            return TrackPoint(lat: p.0, lon: p.1, ele: base + climb * eased + 6 * sin(Double(i) / 9), time: start + total * clock)
        }
    }

    static func seed(_ store: ActivityStore) {
        // Each outing ends in the early afternoon of its day.
        let day = 86_400.0, now = Calendar.current.startOfDay(for: .now) + 13.4 * 3600
        let samples: [(String, Sport, [TrackPoint])] = [
            ("Bel Oiseau, voie normale", .skitouring, track(hours: 4.6, end: now - 2 * day, back: true)),
            ("Col de la Terrasse", .skitouring,
             track(climb: 1080, hours: 4.1, end: now - 6 * day, back: true, turn: 2.2, shift: (0.02, -0.05))),
            ("Tour du lac d'Emosson", .hiking,
             track(climb: 620, from: 1930, hours: 5.2, end: now - 13 * day, turn: 4.1, stretch: 1.6, shift: (-0.01, -0.03))),
            ("Aiguille du Van", .mountaineering,
             track(climb: 940, from: 1640, hours: 6.3, end: now - 20 * day, back: true, turn: 1.1, stretch: 0.8, shift: (0.03, 0.01))),
            ("Vallon de Bérard", .trailRunning,
             track(climb: 760, from: 1260, hours: 2.2, end: now - 34 * day, turn: 3.2, stretch: 1.9, shift: (-0.06, -0.08))),
            ("Tête de Balme", .skitouring,
             track(climb: 870, from: 1450, hours: 3.4, end: now - 47 * day, back: true, turn: 5.3, shift: (-0.05, 0.02))),
        ]
        for (name, sport, points) in samples {
            try? store.save(Activity(name: name, sport: sport, start: points[0].time ?? now, segments: [points]), segments: [points])
        }
    }

    /// A ski tour two thirds of the way up, then a new point every two seconds for as long as the app is open.
    static func record(into recorder: Recorder) {
        let whole = track(hours: 2.9, end: .now + 0.33 * 2.9 * 3600)
        let done = Array(whole.prefix { ($0.time ?? .now) <= .now })
        recorder.sport = .skitouring
        recorder.guide = guide
        recorder.startDemo(with: done)
        Task {
            for point in whole.dropFirst(done.count) {
                try? await Task.sleep(for: .seconds(2))
                recorder.ingest(Fix(point: TrackPoint(lat: point.lat, lon: point.lon, ele: point.ele, time: .now), accuracy: 5, speed: 1.1))
            }
        }
    }
}

extension AppModel {
    /// What the launch flags ask of the app once it is up: a page opened, a line followed, the map page driven
    /// as a finger would. The waits give the map page the time to load.
    func applyDebugFlags() {
        if let index = options.activity, store.activities.indices.contains(index) { activityPath = [store.activities[index].id] }
        if options.show3D, let first = store.activities.first { try? showIn3D(first) }
        if let ref = options.follow { // "demo": the demo's line, seen from the viewpoint 2 km away
            Task { if let guide = ref == "demo" ? Demo.guide : try? await VersantAPI.guide(ref, server: options.server) { follow(guide) } }
        }
        if options.peak != nil, options.tab == .map { // "See on the 3D map", for Mont Blanc
            Task {
                try? await Task.sleep(for: .seconds(10))
                web.fly(lat: 45.8326, lon: 6.8652)
            }
        }
        if !options.tools.isEmpty {
            Task {
                try? await Task.sleep(for: .seconds(10))
                for tool in options.tools {
                    web.tapTool(tool)
                    try? await Task.sleep(for: .seconds(1.5))
                }
            }
        }
        if !options.sheetDrag.isEmpty {
            Task {
                try? await Task.sleep(for: .seconds(10))
                for dy in options.sheetDrag {
                    web.dragSheet(by: dy)
                    try? await Task.sleep(for: .seconds(1.5))
                }
            }
        }
        if options.keepArea, let here = recorder.latest?.point, let around = Bounds(around: [here])?.grown(by: 8000) {
            Task { await offline.keep(Offline.name(for: around), around) }
        }
        if options.takeLine {
            Task {
                try? await Task.sleep(for: .seconds(12))
                web.takeLine()
            }
        }
        if let later = options.tabAfter {
            Task {
                try? await Task.sleep(for: .seconds(10))
                tab = later
            }
        }
    }
}
#endif
