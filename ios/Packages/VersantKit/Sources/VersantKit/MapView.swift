import Foundation

/// The web map's camera, as its address writes it after the `#`: `zoom/lat/lon/bearing/pitch` (MapLibre's own hash,
/// bearing and pitch left out when they are 0).
public struct MapView: Equatable, Sendable {
    public var zoom: Double
    public var lat: Double
    public var lon: Double
    public var bearing: Double
    public var pitch: Double

    public init(zoom: Double, lat: Double, lon: Double, bearing: Double = 0, pitch: Double = 0) {
        self.zoom = zoom
        self.lat = lat
        self.lon = lon
        self.bearing = bearing
        self.pitch = pitch
    }

    /// Nil when the text is not such a camera.
    public init?(hash: String) {
        let parts = hash.drop { $0 == "#" }.split(separator: "/").map { Double($0) }
        guard (3...5).contains(parts.count), let zoom = parts[0], let lat = parts[1], let lon = parts[2],
              abs(lat) <= 90, abs(lon) <= 180 else { return nil }
        self.init(zoom: zoom, lat: lat, lon: lon, bearing: parts.count > 3 ? parts[3] ?? 0 : 0, pitch: parts.count > 4 ? parts[4] ?? 0 : 0)
    }

    /// The camera that shows all of `area` on a screen `width` × `height` points, a little tilted.
    public init(framing area: Bounds, width: Double, height: Double) {
        let center = area.center
        let across = (area.east - area.west) * TrackPoint.metresPerDegree * cos(center.lat * .pi / 180)
        let tall = (area.north - area.south) * TrackPoint.metresPerDegree
        // A tenth of the screen left around it.
        let perPoint = max(across / (width * 0.9), tall / (height * 0.9), 0.1)
        self.init(zoom: Self.zoom(lat: center.lat, metresPerPoint: perPoint), lat: center.lat, lon: center.lon, pitch: 40)
    }

    public var hash: String {
        String(format: "%.2f/%.5f/%.5f/%.0f/%.0f", zoom, lat, lon, bearing, pitch)
    }

    /// The ground worth keeping for what a screen `width` × `height` points shows: a square around the middle of
    /// the map, as wide as the screen's longer side seen from above, stretched as the map tilts towards the horizon.
    public func ground(width: Double, height: Double) -> Bounds {
        let tilt = cos(min(pitch, 70) * .pi / 180)
        let side = max(width, height) * metresPerPoint / tilt
        return Bounds(south: lat, west: lon, north: lat, east: lon).grown(by: side / 2)
    }

    /// MapLibre's tiles are 512 points wide: at zoom 0 the world is one of them.
    private static let worldAtZero = 40_075_016.686 / 512

    var metresPerPoint: Double { Self.worldAtZero * cos(lat * .pi / 180) / pow(2, zoom) }

    private static func zoom(lat: Double, metresPerPoint: Double) -> Double {
        log2(worldAtZero * cos(lat * .pi / 180) / metresPerPoint)
    }
}
