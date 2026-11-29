import Foundation

/// A square of the web map pyramid.
public struct TileID: Hashable, Sendable, Codable {
    public var z: Int
    public var x: Int
    public var y: Int

    public init(z: Int, x: Int, y: Int) {
        self.z = z
        self.x = x
        self.y = y
    }

    /// The tile of a coarser zoom that holds this one.
    public func ancestor(at zoom: Int) -> TileID {
        TileID(z: zoom, x: x >> (z - zoom), y: y >> (z - zoom))
    }

    /// Metres on the ground for one pixel of a 512 px tile, at the tile's own latitude.
    public var metresPerPixel: Double {
        let n = Double(1 << z)
        let lat = atan(sinh(.pi * (1 - 2 * (Double(y) + 0.5) / n)))
        return 2 * .pi * TrackPoint.earthRadius * cos(lat) / n / 512
    }
}

/// A box on the map, in degrees.
public struct Bounds: Codable, Sendable, Equatable {
    public var south: Double
    public var west: Double
    public var north: Double
    public var east: Double

    public init(south: Double, west: Double, north: Double, east: Double) {
        self.south = south
        self.west = west
        self.north = north
        self.east = east
    }

    /// The box that holds every point, nil when there is none.
    public init?(around points: [TrackPoint]) {
        guard let first = points.first else { return nil }
        self.init(south: first.lat, west: first.lon, north: first.lat, east: first.lon)
        for p in points {
            south = min(south, p.lat)
            north = max(north, p.lat)
            west = min(west, p.lon)
            east = max(east, p.lon)
        }
    }

    public var center: TrackPoint { TrackPoint(lat: (south + north) / 2, lon: (west + east) / 2) }

    public func grown(by metres: Double) -> Bounds {
        let dLat = metres / TrackPoint.metresPerDegree, dLon = dLat / cos(center.lat * .pi / 180)
        return Bounds(south: south - dLat, west: west - dLon, north: north + dLat, east: east + dLon)
    }

    public func tiles(zoom: Int) -> [TileID] {
        let a = Sight.tile(lat: north, lon: west, zoom: zoom), b = Sight.tile(lat: south, lon: east, zoom: zoom)
        guard a.x <= b.x, a.y <= b.y else { return [] }
        return (a.x...b.x).flatMap { x in (a.y...b.y).map { TileID(z: zoom, x: x, y: $0) } }
    }
}

/// The map drawn from terrain alone: what an area needs on the phone, and how its pixels are coloured.
public enum Relief {
    /// A pixel is about 13 m at this zoom in the Alps: enough for contours and slope classes.
    public static let detailZoom = 12
    /// A pixel is about 50 m: enough to know which ridge hides which summit, over the peak finder's 40 km.
    public static let wideZoom = 10
    public static let sight = 40_000.0

    /// The terrain tiles that make an area usable with no network: detail inside it, and the wide view from
    /// anywhere in it.
    public static func tiles(for area: Bounds) -> [TileID] {
        area.tiles(zoom: detailZoom) + area.grown(by: sight).tiles(zoom: wideZoom)
    }

    /// The zoom whose stored tiles draw a map tile, nil when the map is too far out to draw.
    public static func sourceZoom(for zoom: Int) -> Int? {
        zoom >= detailZoom ? detailZoom : zoom >= wideZoom ? wideZoom : nil
    }

    /// A rectangle of heights cut from terrain tiles, row by row.
    public struct Patch: Sendable {
        public let width: Int
        public let height: Int
        public var values: [Float]

        public init(width: Int, height: Int, values: [Float]) {
            precondition(values.count == width * height)
            self.width = width
            self.height = height
            self.values = values
        }
    }

    /// Heights for a `size` × `size` picture with `border` more pixels all round, read from a patch of terrain:
    /// the square whose corner is at (`x`, `y`) of the patch and that spans `span` of its pixels, smoothed
    /// between them. A terrain pixel holds the height at its centre.
    public static func window(_ patch: Patch, x: Double, y: Double, span: Double, size: Int, border: Int) -> [Float] {
        let side = size + 2 * border, step = span / Double(size)
        var out = [Float](repeating: 0, count: side * side)
        for row in 0..<side {
            let fy = min(Double(patch.height) - 1.001, max(0, y + (Double(row - border) + 0.5) * step - 0.5))
            let y0 = Int(fy), ty = Float(fy - Double(y0))
            for col in 0..<side {
                let fx = min(Double(patch.width) - 1.001, max(0, x + (Double(col - border) + 0.5) * step - 0.5))
                let x0 = Int(fx), tx = Float(fx - Double(x0))
                let i = y0 * patch.width + x0
                let top = patch.values[i] + (patch.values[i + 1] - patch.values[i]) * tx
                let bottom = patch.values[i + patch.width] + (patch.values[i + patch.width + 1] - patch.values[i + patch.width]) * tx
                out[row * side + col] = top + (bottom - top) * ty
            }
        }
        return out
    }

    /// The colour laid over a slope, by the classes skiers read an avalanche map with; nil under 30°.
    public static func slopeColour(degrees: Double) -> (r: Double, g: Double, b: Double)? {
        switch degrees {
        case ..<30: nil
        case ..<35: (255, 221, 51)
        case ..<40: (255, 150, 31)
        case ..<45: (230, 48, 48)
        default: (150, 60, 190)
        }
    }

    /// Metres between two contour lines, for pixels of `cell` metres; every fifth line is drawn heavier.
    public static func contourInterval(cell: Double) -> Double {
        cell < 20 ? 20 : cell < 40 ? 50 : 100
    }

    /// The picture of a square of ground, as RGBA bytes: tinted by altitude, lit from the north-west, with
    /// slopes of 30° and more coloured and contour lines on top. `heights` is `window`'s grid, `cell` the metres
    /// a pixel covers. The slope is read across `border` pixels each way: on a picture enlarged from coarser
    /// terrain, one terrain pixel, so that it changes smoothly instead of in blocks.
    public static func shade(_ heights: [Float], size: Int, border: Int = 1, cell: Double) -> [UInt8] {
        let side = size + 2 * border, interval = Float(contourInterval(cell: cell)), reach = 2 * Double(border) * cell
        var out = [UInt8](repeating: 255, count: size * size * 4)
        for row in 0..<size {
            for col in 0..<size {
                let i = (row + border) * side + col + border
                let h = heights[i]
                let dx = Double(heights[i + border] - heights[i - border]) / reach
                let dy = Double(heights[i + border * side] - heights[i - border * side]) / reach
                // The ground's normal against a light in the north-west, 45° up: x east, y south.
                let light = (-dx * -0.5 + -dy * -0.5 + 0.7071) / (dx * dx + dy * dy + 1).squareRoot()
                var colour = tint(Double(h)) * (0.45 + 0.75 * max(0, light))
                if let slope = slopeColour(degrees: atan((dx * dx + dy * dy).squareRoot()) * 180 / .pi) {
                    colour = colour.mixed(with: Colour(slope.r, slope.g, slope.b), 0.4)
                }
                let level = (h / interval).rounded(.down)
                if level != (heights[i + 1] / interval).rounded(.down) || level != (heights[i + side] / interval).rounded(.down) {
                    let index = max(level, (heights[i + 1] / interval).rounded(.down), (heights[i + side] / interval).rounded(.down))
                    colour = colour.mixed(with: Colour(96, 72, 52), index.truncatingRemainder(dividingBy: 5) == 0 ? 0.75 : 0.4)
                }
                let o = (row * size + col) * 4
                out[o] = colour.byte(\.r)
                out[o + 1] = colour.byte(\.g)
                out[o + 2] = colour.byte(\.b)
            }
        }
        return out
    }

    private struct Colour {
        var r, g, b: Double
        init(_ r: Double, _ g: Double, _ b: Double) {
            self.r = r
            self.g = g
            self.b = b
        }

        static func * (c: Colour, k: Double) -> Colour { Colour(c.r * k, c.g * k, c.b * k) }
        func mixed(with other: Colour, _ t: Double) -> Colour {
            Colour(r + (other.r - r) * t, g + (other.g - g) * t, b + (other.b - b) * t)
        }

        func byte(_ channel: KeyPath<Colour, Double>) -> UInt8 { UInt8(max(0, min(255, self[keyPath: channel]))) }
    }

    /// Valley green, alpine meadow, rock, snow: the altitude read at a glance, with no land cover to go by.
    private static func tint(_ metres: Double) -> Colour {
        let stops: [(Double, Colour)] = [(600, Colour(190, 210, 170)), (1700, Colour(222, 218, 190)), (2500, Colour(208, 203, 197)),
                                         (3200, Colour(244, 246, 250))]
        guard metres > stops[0].0 else { return stops[0].1 }
        for (low, high) in zip(stops, stops.dropFirst()) where metres <= high.0 {
            return low.1.mixed(with: high.1, (metres - low.0) / (high.0 - low.0))
        }
        return stops[stops.count - 1].1
    }
}

extension Bounds {
    /// The part of this box inside `other`, nil when they do not meet.
    public func clipped(to other: Bounds) -> Bounds? {
        let b = Bounds(south: max(south, other.south), west: max(west, other.west), north: min(north, other.north), east: min(east, other.east))
        return b.south < b.north && b.west < b.east ? b : nil
    }

    /// The tiles of every zoom in `zooms` over this box, stopping before the first zoom that would take their number
    /// past `budget`: a larger area keeps a coarser picture instead of none.
    public func pyramid(_ zooms: ClosedRange<Int>, budget: Int) -> [TileID] {
        var tiles: [TileID] = []
        for zoom in zooms {
            let level = self.tiles(zoom: zoom)
            guard tiles.count + level.count <= budget else { break }
            tiles += level
        }
        return tiles
    }
}
