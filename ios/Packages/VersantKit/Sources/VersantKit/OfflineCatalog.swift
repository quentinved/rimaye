import Foundation

/// The Versant API's answers for the areas kept on the phone, so the map, its lists and an itinerary's page work with
/// no network. An area is what `/api/area` gave for it: its routes and its places to sleep. The answers are worked out
/// as the server works them out (`map_features`, `search`, `doc` and `stays` in server/src/store.rs), from the same
/// fields, so a filter means the same thing with or without network. Outings are not kept.
/// Sendable because nothing in it changes once it is built: its JSON values are only read.
public struct OfflineCatalog: @unchecked Sendable {
    private var areas: [Bounds] = []
    private var routes: [Route] = []
    private var stays: [[String: Any]] = []

    /// Each area's box and its `/api/area` answer. A route in two areas counts once.
    public init(areas packs: [(bounds: Bounds, data: Data)]) {
        var seen = Set<String>(), seenStays = Set<String>()
        for (bounds, data) in packs {
            guard let pack = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { continue }
            areas.append(bounds)
            for case let raw as [String: Any] in pack["routes"] as? [Any] ?? [] {
                if let route = Route(raw), seen.insert(route.ref).inserted { routes.append(route) }
            }
            let features = (pack["stays"] as? [String: Any])?["features"] as? [[String: Any]] ?? []
            for stay in features where seenStays.insert("\(stay["id"] ?? "")").inserted { stays.append(stay) }
        }
    }

    /// The answer to `/api/map`, `/api/search`, `/api/stays` or `/api/doc/<source>/<kind>/<id>`, as JSON. Nil for any
    /// other call, for a box outside every area, and for a document no area holds: the caller then says there is no
    /// network instead of showing an empty map as if there were nothing there.
    public func answer(path: String, query: [String: String]) -> Data? {
        let f = Filters(query)
        if let box = f.bbox, !areas.contains(where: { $0.overlaps(box) }) { return nil }
        let value: Any
        switch path {
        case "/api/map": value = collection(map(f))
        case "/api/search": value = search(f)
        case "/api/stays": value = collection(stays.filter { f.bbox?.holds(Self.point(of: $0)) ?? true })
        default:
            let parts = path.split(separator: "/").map(String.init)
            guard parts.count == 5, parts[1] == "doc", let doc = doc("\(parts[2])/\(parts[3])/\(parts[4])") else { return nil }
            value = doc
        }
        return try? JSONSerialization.data(withJSONObject: value)
    }

    /// Features in view: points when zoomed out, drawn lines closer in; those with a line first, then the best known.
    func map(_ f: Filters) -> [[String: Any]] {
        let lines = f.z >= 10
        let found = f.kinds.contains("route") ? routes.filter { $0.matches(f, boxed: true) } : []
        return found.sorted { ($0.hasLine ? 1 : 0, $0.rank) > ($1.hasLine ? 1 : 0, $1.rank) }
            .prefix(lines ? 1500 : 4000).map { $0.feature(lines: lines) }
    }

    /// Cards of the routes whose title and areas hold every word typed (accents and case ignored); with no text, the
    /// best ones in the box. Nearer the centre of the box ranks higher, as on the server.
    func search(_ f: Filters) -> [[String: Any]] {
        guard f.kinds.contains("route") else { return [] }
        let phrase = Route.folded(f.q), words = phrase.split(separator: " ")
        let found = routes.filter { r in r.matches(f, boxed: words.isEmpty) && words.allSatisfy { r.search.contains($0) } }
        func score(_ r: Route) -> Double {
            let text = words.isEmpty ? r.rank : (r.search.contains(phrase) ? 1.5 : 0) + r.rank * 0.15
            let near = f.bbox.map { 1.5 / (1 + $0.center.distance(to: r.point) / 25_000) } ?? 0
            return text + 1 + near
        }
        let ranked: [Route] = switch f.sort {
        // A weighted draw: a route comes first with a chance proportional to its rank + 1.
        case "random": found.map { ($0, pow(Double.random(in: 0..<1), 1 / ($0.rank + 1))) }.sorted { $0.1 > $1.1 }.map(\.0)
        default: found.map { ($0, score($0)) }.sorted { $0.1 > $1.1 }.map(\.0)
        }
        return ranked.prefix(min(max(f.limit ?? 40, 1), 100)).map(\.card)
    }

    /// An itinerary's page from what the area holds: its card, grades, full summary and line, and whose line it is
    /// when it borrows an outing's track. What Camptocamp sends live (the description, photos, latest outings) needs
    /// the network; a page opened with network is kept whole by the app.
    func doc(_ ref: String) -> [String: Any]? {
        guard let r = routes.first(where: { $0.ref == ref }) else { return nil }
        var doc = r.card
        doc["line"] = r.raw["line"] ?? NSNull()
        doc["ratings"] = r.ratings
        doc["summary"] = r.raw["summary"] ?? NSNull()
        if r.raw["own"] as? Bool == false, let from = r.raw["line_from"] as? [String: Any] { doc["line_from"] = from }
        return doc
    }

    private func collection(_ features: [[String: Any]]) -> [String: Any] {
        ["type": "FeatureCollection", "features": features]
    }

    private static func point(of feature: [String: Any]) -> TrackPoint {
        let xy = (feature["geometry"] as? [String: Any])?["coordinates"] as? [Double] ?? [0, 0]
        return TrackPoint(lat: xy.count > 1 ? xy[1] : 0, lon: xy.first ?? 0)
    }
}

/// What a call to the API asks for, as the server reads it (`Filters` in server/src/api.rs).
struct Filters {
    var bbox: Bounds?
    var z = 12.0
    var activities: Set<String>?
    var kinds: Set<String> = ["route", "outing"]
    var dmin, dmax, emin, emax: Double?
    var asp: Set<String>?
    var ski, hike, rock, alp: String?
    var src: Set<String>?
    var line: Bool?
    var q = ""
    var limit: Int?
    var sort: String?

    init(_ query: [String: String]) {
        func text(_ key: String) -> String? { query[key].flatMap { $0.isEmpty ? nil : $0 } }
        func list(_ key: String) -> Set<String>? { text(key).map { Set($0.split(separator: ",").map(String.init)) } }
        func number(_ key: String) -> Double? { text(key).flatMap(Double.init) }
        let box = (text("bbox") ?? "").split(separator: ",").compactMap { Double($0) }
        if box.count == 4 { bbox = Bounds(south: box[1], west: box[0], north: box[3], east: box[2]) }
        z = number("z") ?? 12
        activities = list("act")
        kinds = list("kind") ?? kinds
        (dmin, dmax, emin, emax) = (number("dmin"), number("dmax"), number("emin"), number("emax"))
        asp = list("asp")
        (ski, hike, rock, alp) = (text("ski_max"), text("hike_max"), text("rock_max"), text("alp_max"))
        src = list("src")
        line = text("line").map { $0 == "true" }
        q = text("q") ?? ""
        limit = text("limit").flatMap { Int($0) }
        sort = text("sort")
    }
}

/// Climbing and alpine grades as Camptocamp writes them, easiest first (`ROCK` and `ALPINE` in server/src/store.rs).
let rockGrades = ["2", "3a", "3b", "3c", "4a", "4b", "4c", "5a", "5a+", "5b", "5b+", "5c", "5c+", "6a", "6a+", "6b", "6b+",
                  "6c", "6c+", "7a", "7a+", "7b", "7b+", "7c", "7c+", "8a", "8a+", "8b", "8b+", "8c", "8c+", "9a", "9a+",
                  "9b", "9b+", "9c"]
let alpineGrades = ["F", "F+", "PD-", "PD", "PD+", "AD-", "AD", "AD+", "D-", "D", "D+", "TD-", "TD", "TD+", "ED-", "ED",
                    "ED+", "ED4", "ED5", "ED6", "ED7"]

/// One route of an area, as `/api/area` gives it.
struct Route {
    let raw: [String: Any]
    let card: [String: Any]
    let ratings: [String: Any]
    /// "source/kind/id", as `/api/doc/` and the web app's `?doc=` name it.
    let ref: String
    let box: Bounds
    let rank: Double
    let point: TrackPoint
    /// Its title and areas, accents and case folded.
    let search: String

    init?(_ raw: [String: Any]) {
        guard let card = raw["card"] as? [String: Any], let source = card["source"] as? String,
              let kind = card["kind"] as? String, let id = card["id"] as? Int,
              let lon = card["lon"] as? Double, let lat = card["lat"] as? Double else { return nil }
        self.raw = raw
        self.card = card
        ratings = raw["ratings"] as? [String: Any] ?? [:]
        ref = "\(source)/\(kind)/\(id)"
        point = TrackPoint(lat: lat, lon: lon)
        let b = raw["box"] as? [Double] ?? []
        box = b.count == 4 ? Bounds(south: b[1], west: b[0], north: b[3], east: b[2]) : Bounds(south: lat, west: lon, north: lat, east: lon)
        rank = (raw["rank"] as? NSNumber)?.doubleValue ?? 0
        let areas = card["areas"] as? [String] ?? []
        search = Self.folded(([card["title"] as? String ?? ""] + areas).joined(separator: " "))
    }

    var hasLine: Bool { raw["line"] is [String: Any] }

    static func folded(_ text: String) -> String {
        text.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: nil).trimmingCharacters(in: .whitespaces)
    }

    /// The server's filters (`extra_sql`): a route without the value does not match a filter that is set.
    func matches(_ f: Filters, boxed: Bool) -> Bool {
        func number(_ key: String) -> Double? { (card[key] as? NSNumber)?.doubleValue }
        func within(_ value: Double?, _ low: Double?, _ high: Double?) -> Bool {
            guard low != nil || high != nil else { return true }
            guard let value else { return false }
            return value >= (low ?? -.infinity) && value <= (high ?? .infinity)
        }
        func atMost(_ key: String, _ max: String?, scale: [String]? = nil) -> Bool {
            guard let max else { return true }
            guard let grade = ratings[key] as? String else { return false }
            guard let scale else { return grade <= max }
            guard let a = scale.firstIndex(of: grade), let b = scale.firstIndex(of: max) else { return false }
            return a <= b
        }
        let activities = Set(card["activities"] as? [String] ?? []), aspects = Set(card["orientations"] as? [String] ?? [])
        return (!boxed || f.bbox.map(box.overlaps) ?? true)
            && f.activities.map { !$0.isDisjoint(with: activities) } ?? true
            && within(number("height_diff_up"), f.dmin, f.dmax) && within(number("elevation_max"), f.emin, f.emax)
            && f.asp.map { !$0.isDisjoint(with: aspects) } ?? true
            && atMost("ski_rating", f.ski) && atMost("hiking_rating", f.hike)
            && atMost("rock_free_rating", f.rock, scale: rockGrades) && atMost("global_rating", f.alp, scale: alpineGrades)
            && f.src.map { $0.contains(card["source"] as? String ?? "") } ?? true
            && f.line.map { $0 == (card["has_line"] as? Bool ?? false) } ?? true
    }

    /// The route as `/api/map` draws it. Skitour's ids are offset, as on the server: both sources count from 1.
    func feature(lines: Bool) -> [String: Any] {
        let point: [String: Any] = ["type": "Point", "coordinates": [self.point.lon, self.point.lat]]
        let geometry = lines ? raw["line"] as? [String: Any] ?? point : point
        let id = (card["id"] as? Int ?? 0) + (card["source"] as? String == "c2c" ? 0 : 2_000_000_000)
        func field(_ key: String) -> Any { card[key] ?? NSNull() }
        return ["type": "Feature", "id": id, "geometry": geometry, "properties": [
            "source": field("source"), "kind": field("kind"), "id": field("id"), "title": field("title"),
            "activity": (card["activities"] as? [Any])?.first ?? NSNull(), "grade": field("grade"), "date": field("date"),
            "condition": field("condition"), "rank": rank, "line": geometry["type"] as? String != "Point",
            "own": raw["own"] ?? false, "up": field("height_diff_up"), "top": field("elevation_max"),
            "asp": (card["orientations"] as? [String] ?? []).joined(separator: " "), "author": field("author"),
        ] as [String: Any]]
    }
}

extension Bounds {
    func overlaps(_ other: Bounds) -> Bool {
        west <= other.east && other.west <= east && south <= other.north && other.south <= north
    }

    func holds(_ p: TrackPoint) -> Bool {
        (south...north).contains(p.lat) && (west...east).contains(p.lon)
    }
}
