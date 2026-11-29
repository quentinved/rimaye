import Foundation
import Testing
@testable import VersantKit

private let chamonix = Bounds(south: 45.8, west: 6.8, north: 46.0, east: 7.1)

private func route(_ source: String, _ id: Int, _ title: String, act: String, line: Bool, rank: Double,
                   up: Int? = nil, aspects: [String] = [], ratings: [String: String] = [:], borrowed: Bool = false) -> [String: Any] {
    let lineString: Any = line ? ["type": "LineString", "coordinates": [[6.9, 45.9, 1500], [6.91, 45.91, 2500]]] : NSNull()
    return [
        "card": ["source": source, "kind": "route", "id": id, "title": title, "activities": [act], "areas": ["Mont-Blanc"],
                 "lon": 6.9, "lat": 45.9, "has_line": line, "height_diff_up": up ?? NSNull(), "orientations": aspects,
                 "summary": "short"] as [String: Any],
        "ratings": ratings, "summary": "the whole summary", "rank": rank, "box": [6.9, 45.9, 6.91, 45.91],
        "line": lineString, "own": line && !borrowed,
        "line_from": borrowed ? ["kind": "outing", "id": 77, "title": "A good day"] : NSNull(),
    ]
}

private let catalog: OfflineCatalog = {
    let pack: [String: Any] = [
        "routes": [
            route("c2c", 1, "Col du Tour", act: "skitouring", line: true, rank: 5, up: 1000, aspects: ["N"], ratings: ["ski_rating": "3.1"]),
            route("c2c", 2, "Lac Blanc", act: "hiking", line: false, rank: 9, up: 600, ratings: ["hiking_rating": "T4"]),
            route("skitour", 3, "Couloir Sud", act: "skitouring", line: true, rank: 1, up: 1600, aspects: ["S"],
                  ratings: ["ski_rating": "4.2"], borrowed: true),
            route("c2c", 4, "Aiguillette", act: "rock_climbing", line: false, rank: 3, ratings: ["rock_free_rating": "6a"]),
        ],
        "stays": ["type": "FeatureCollection", "features": [
            ["type": "Feature", "id": 10, "geometry": ["type": "Point", "coordinates": [6.95, 45.95]], "properties": ["name": "Refuge"]],
        ]],
    ]
    let data = try! JSONSerialization.data(withJSONObject: pack)
    // The same area kept twice still lists each route once.
    return OfflineCatalog(areas: [(chamonix, data), (chamonix, data)])
}()

private func answer(_ path: String, _ query: [String: String] = [:]) -> Any? {
    var query = query
    if query["bbox"] == nil { query["bbox"] = "6.85,45.85,6.95,45.95" }
    return catalog.answer(path: path, query: query).flatMap { try? JSONSerialization.jsonObject(with: $0) }
}

private func ids(_ path: String, _ query: [String: String]) -> [Int] {
    let value = answer(path, query)
    let items = (value as? [String: Any])?["features"] as? [[String: Any]] ?? value as? [[String: Any]] ?? []
    return items.compactMap { ($0["properties"] as? [String: Any])?["id"] as? Int ?? $0["id"] as? Int }
}

@Test func theMapKeepsWhatTheFiltersAskFor() {
    #expect(ids("/api/map", ["act": "skitouring", "ski_max": "3.3"]) == [1])
    #expect(ids("/api/map", ["dmin": "800"]) == [1, 3]) // a route with no ascent does not match a set filter
    #expect(ids("/api/map", ["asp": "S,SE"]) == [3])
    #expect(ids("/api/map", ["src": "c2c", "line": "false"]) == [2, 4])
    #expect(ids("/api/map", ["kind": "outing"]).isEmpty) // outings are not kept
}

@Test func climbingGradesFollowTheirScaleNotTheAlphabet() {
    #expect(ids("/api/map", ["rock_max": "5c+"]).isEmpty)
    #expect(ids("/api/map", ["rock_max": "6a+"]) == [4])
}

@Test func theMapDrawsLinesFirstThenTheBestKnown() {
    #expect(ids("/api/map", [:]) == [1, 3, 2, 4])
}

@Test func zoomedOutTheMapDrawsPointsAndSkitourIdsAreOffset() throws {
    let features = try #require((answer("/api/map", ["z": "8"]) as? [String: Any])?["features"] as? [[String: Any]])
    #expect(features.allSatisfy { ($0["geometry"] as? [String: Any])?["type"] as? String == "Point" })
    #expect(features.contains { $0["id"] as? Int == 2_000_000_003 })
}

@Test func searchFoldsAccentsAndNeedsEveryWord() {
    #expect(ids("/api/search", ["q": "LAC blanc"]) == [2])
    #expect(ids("/api/search", ["q": "cöl tour"]) == [1])
    #expect(ids("/api/search", ["q": "col lac"]).isEmpty) // "blanc" alone would match: areas are searched too
    #expect(ids("/api/search", ["kind": "route", "limit": "2"]) == [2, 1]) // no text: the best known in the box
}

@Test func aPageCarriesItsLineAndWhoseItIs() throws {
    let doc = try #require(answer("/api/doc/skitour/route/3") as? [String: Any])
    #expect(doc["summary"] as? String == "the whole summary")
    #expect((doc["line"] as? [String: Any])?["type"] as? String == "LineString")
    #expect((doc["line_from"] as? [String: Any])?["id"] as? Int == 77)
    #expect(answer("/api/doc/c2c/route/99") == nil)
}

@Test func hutsAreThoseInView() {
    #expect(ids("/api/stays", ["bbox": "6.9,45.9,7.0,46.0"]) == [10])
    #expect(ids("/api/stays", ["bbox": "6.8,45.8,6.9,45.9"]).isEmpty)
}

@Test func outsideEveryAreaThereIsNoAnswer() {
    #expect(answer("/api/map", ["bbox": "8,46,8.1,46.1"]) == nil)
    #expect(answer("/api/avalanche/ratings") == nil)
}

@Test func aLargerAreaKeepsACoarserPicture() {
    let wide = Bounds(south: 45.6, west: 6.6, north: 46.1, east: 7.3) // about 55 km across
    #expect(chamonix.pyramid(8...16, budget: 8000).map(\.z).max() == 16)
    #expect(wide.pyramid(8...16, budget: 8000).map(\.z).max() == 15)
    #expect(wide.pyramid(8...16, budget: 8000).count <= 8000)
    #expect(chamonix.clipped(to: Bounds(south: 47, west: 8, north: 48, east: 9)) == nil)
}
