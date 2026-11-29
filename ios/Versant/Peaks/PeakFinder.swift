import Foundation
import ImageIO
import Observation
import VersantKit

/// A summit, a pass or a hut of the list bundled with the app (Camptocamp waypoints, CC BY-SA).
struct Peak: Identifiable, Hashable {
    enum Kind: Int { case summit, pass, hut }

    /// The Camptocamp waypoint.
    let id: Int
    let lat: Double
    let lon: Double
    let ele: Double
    let kind: Kind
    let name: String
    /// How many itineraries Camptocamp has on it: a fair measure of how well known it is.
    let routes: Int

    var point: TrackPoint { TrackPoint(lat: lat, lon: lon, ele: ele) }
    var page: URL { URL(string: "https://www.camptocamp.org/waypoints/\(id)")! }

    /// Resources/Peaks.json, sorted by latitude: rows of [lat, lon, altitude, kind, name, id, itineraries].
    /// It is made from the Versant database by `Tools/make-peaks.sh`; 29,000 places read in a tenth of a second.
    static let all: [Peak] = {
        guard let url = Bundle.main.url(forResource: "Peaks", withExtension: "json"), let data = try? Data(contentsOf: url),
              let rows = try? JSONSerialization.jsonObject(with: data) as? [[Any]] else { return [] }
        return rows.compactMap { row in
            guard row.count == 7, let lat = row[0] as? Double, let lon = row[1] as? Double, let ele = row[2] as? Double,
                  let kind = (row[3] as? Int).flatMap(Kind.init(rawValue:)), let name = row[4] as? String,
                  let id = row[5] as? Int, let routes = row[6] as? Int else { return nil }
            return Peak(id: id, lat: lat, lon: lon, ele: ele, kind: kind, name: name, routes: routes)
        }
    }()

    /// The places within `metres` of a point.
    static func near(_ p: TrackPoint, within metres: Double) -> [Peak] {
        let span = metres / TrackPoint.metresPerDegree
        // The list is sorted by latitude: jump to the band, then test each place in it.
        var low = 0, high = all.count
        while low < high {
            let mid = (low + high) / 2
            if all[mid].lat < p.lat - span { low = mid + 1 } else { high = mid }
        }
        var found: [Peak] = []
        while low < all.count, all[low].lat <= p.lat + span {
            if p.distance(to: all[low].point) <= metres { found.append(all[low]) }
            low += 1
        }
        return found
    }
}

/// The ground, from the same open terrain tiles as the web map (Mapterhorn, Terrarium encoding, 512 px). A tile
/// is looked for in memory, then on the phone, then on the network; whatever the network gives is kept on the
/// phone, which is what makes an area work with no signal.
actor TerrainStore {
    static let shared = TerrainStore()
    nonisolated static let folder = URL.applicationSupportDirectory.appending(path: "Terrain")

    /// Set when the phone has no network, so a missing tile is an answer at once instead of a timeout.
    var offline = false
    private var memory: [TileID: [Float]] = [:]
    private var recent: [TileID] = []
    private var loading: [TileID: Task<[Float]?, Never>] = [:]

    func setOffline(_ offline: Bool) { self.offline = offline }

    nonisolated static func file(_ tile: TileID) -> URL {
        folder.appending(path: "\(tile.z)/\(tile.x)/\(tile.y).webp")
    }

    /// The heights of a tile, in metres, row by row from its north-west corner; nil when it is nowhere to be had.
    func heights(_ tile: TileID) async -> [Float]? {
        if let known = memory[tile] { return known }
        if let running = loading[tile] { return await running.value }
        let offline = offline
        let task = Task.detached { () -> [Float]? in
            if let stored = try? Data(contentsOf: Self.file(tile)), let heights = Self.decode(stored) { return heights }
            guard !offline, let data = await Self.download(tile) else { return nil }
            return Self.decode(data)
        }
        loading[tile] = task
        let heights = await task.value
        loading[tile] = nil
        if let heights {
            memory[tile] = heights
            recent.append(tile)
            // A megabyte a tile: the peak finder's wide view and a screen of map fit, an afternoon of panning does not.
            if recent.count > 40 { memory[recent.removeFirst()] = nil }
        }
        return heights
    }

    /// The ground over `metres` around a point at the wide zoom, to be read without waiting.
    func field(around p: TrackPoint, within metres: Double) async -> HeightField {
        let area = Bounds(south: p.lat, west: p.lon, north: p.lat, east: p.lon).grown(by: metres)
        var field = HeightField(zoom: Relief.wideZoom)
        await withTaskGroup(of: (TileID, [Float]?).self) { group in
            for tile in area.tiles(zoom: Relief.wideZoom) {
                group.addTask { (tile, await self.heights(tile)) }
            }
            for await (tile, heights) in group { field.tiles[tile] = heights }
        }
        return field
    }

    func forget() {
        memory = [:]
        recent = []
    }

    private nonisolated static func download(_ tile: TileID) async -> Data? {
        guard let url = URL(string: "https://tiles.mapterhorn.com/\(tile.z)/\(tile.x)/\(tile.y).webp"),
              let (data, response) = try? await URLSession.shared.data(from: url),
              (response as? HTTPURLResponse)?.statusCode == 200 else { return nil }
        let file = file(tile)
        try? FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        try? data.write(to: file, options: .atomic)
        return data
    }

    /// Terrarium: altitude = red × 256 + green + blue / 256 − 32768, in metres.
    private nonisolated static func decode(_ data: Data) -> [Float]? {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil),
              let image = CGImageSourceCreateImageAtIndex(source, 0, nil), image.width == 512, image.height == 512 else { return nil }
        var pixels = [UInt8](repeating: 0, count: 512 * 512 * 4)
        // Drawn in the image's own colour space, so the numbers in the pixels arrive untouched.
        let space = image.colorSpace ?? CGColorSpaceCreateDeviceRGB()
        guard let context = CGContext(data: &pixels, width: 512, height: 512, bitsPerComponent: 8, bytesPerRow: 512 * 4, space: space,
                                      bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else { return nil }
        context.draw(image, in: CGRect(x: 0, y: 0, width: 512, height: 512))
        return (0..<512 * 512).map { i -> Float in
            let metres = Int(pixels[i * 4]) * 256 + Int(pixels[i * 4 + 1]) - 32768
            return Float(metres) + Float(pixels[i * 4 + 2]) / 256
        }
    }
}

/// Terrain tiles of one zoom, held to answer "how high is the ground here" many times in a row.
nonisolated struct HeightField: Sendable {
    let zoom: Int
    var tiles: [TileID: [Float]] = [:]

    func height(_ lat: Double, _ lon: Double) -> Double? {
        let t = Sight.tile(lat: lat, lon: lon, zoom: zoom)
        return tiles[TileID(z: zoom, x: t.x, y: t.y)].map { Double($0[t.py * 512 + t.px]) }
    }
}

/// What can be seen from where the phone stands: the places around, each with its direction and its distance,
/// less the ones a ridge hides.
@Observable
final class PeakFinder {
    struct Seen: Identifiable {
        let peak: Peak
        /// Metres, degrees clockwise from north, radians above the horizontal.
        let distance: Double
        let bearing: Double
        let elevation: Double
        /// What gets a label first when two would overlap.
        let score: Double
        var id: Int { peak.id }
    }

    /// The best known first.
    private(set) var seen: [Seen] = []
    /// Where they are seen from, with the altitude of the eye.
    private(set) var eye: TrackPoint?
    private(set) var working = false
    /// False when the terrain could not be fetched: summits behind a ridge are then labelled too.
    private(set) var hasTerrain = false

    /// Works out the view from a position. Called at each GPS fix, it only does something after a real move.
    func look(from fix: Fix) async {
        if let eye, eye.distance(to: fix.point) < 250 { return }
        guard !working else { return }
        working = true
        defer { working = false }
        // A task of its own: the caller's is cancelled by the next fix, a second later, and the downloads with it.
        let terrain = await Task { await TerrainStore.shared.field(around: fix.point, within: Relief.sight) }.value
        hasTerrain = !terrain.tiles.isEmpty
        // Eyes two metres above the ground; the GPS altitude when the ground is not known.
        let ground = terrain.height(fix.point.lat, fix.point.lon) ?? fix.point.ele ?? 0
        let here = TrackPoint(lat: fix.point.lat, lon: fix.point.lon, ele: ground + 2)
        seen = Peak.near(here, within: Relief.sight).compactMap { peak -> Seen? in
            let distance = here.distance(to: peak.point)
            // Passes and huts only when close: from far away they are a detail in a face.
            guard distance > 300, peak.kind == .summit || distance < 12_000 else { return nil }
            // The list and the terrain grid do not always agree on a summit's height: the higher of the two.
            let top = max(peak.ele, terrain.height(peak.lat, peak.lon) ?? 0)
            let target = TrackPoint(lat: peak.lat, lon: peak.lon, ele: top)
            guard Sight.isVisible(from: here, to: target, height: terrain.height) else { return nil }
            let score = peak.ele / 1000 + Double(min(peak.routes, 30)) / 6 + (peak.kind == .summit ? 1 : 0) - distance / 8000
            return Seen(peak: peak, distance: distance, bearing: Sight.bearing(from: here, to: peak.point),
                        elevation: Sight.elevationAngle(distance: distance, eye: ground + 2, target: top), score: score)
        }
        .sorted { $0.score > $1.score }
        eye = here
    }
}
