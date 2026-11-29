import Foundation

/// The geometry of looking at mountains: where a summit is in the sky, whether a ridge hides it, and where it
/// lands on a phone screen. Directions use the frame CoreMotion calls xTrueNorthZVertical: x north, y west, z up.
public enum Sight {
    public struct Vector: Sendable, Equatable {
        public var x, y, z: Double
        public init(_ x: Double, _ y: Double, _ z: Double) {
            self.x = x
            self.y = y
            self.z = z
        }
    }

    /// Light bends a little towards the ground, which lets one see slightly past the geometric horizon:
    /// the usual allowance is an Earth 1 / (1 - 0.13) times bigger.
    static let effectiveRadius = TrackPoint.earthRadius / (1 - 0.13)

    /// Compass bearing from `a` to `b`, in degrees clockwise from north, 0..<360.
    public static func bearing(from a: TrackPoint, to b: TrackPoint) -> Double {
        let p1 = a.lat * .pi / 180, p2 = b.lat * .pi / 180, dl = (b.lon - a.lon) * .pi / 180
        let degrees = atan2(sin(dl) * cos(p2), cos(p1) * sin(p2) - sin(p1) * cos(p2) * cos(dl)) * 180 / .pi
        return (degrees + 360).truncatingRemainder(dividingBy: 360)
    }

    /// How far to turn from bearing `a` to face bearing `b`, in degrees, -180..<180: positive is clockwise.
    public static func turn(from a: Double, to b: Double) -> Double {
        let d = (b - a).truncatingRemainder(dividingBy: 360)
        return d >= 180 ? d - 360 : d < -180 ? d + 360 : d
    }

    /// The nearest of the eight compass points to a bearing in degrees: N, NE, E...
    public static func compassPoint(_ bearing: Double) -> String {
        let points = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"]
        return points[(Int((bearing / 45).rounded()) % 8 + 8) % 8]
    }

    /// The angle above the horizontal, in radians, at which something `distance` metres away and at altitude
    /// `target` is seen from altitude `eye`. The Earth's curve drops far things below where a flat map puts them.
    public static func elevationAngle(distance: Double, eye: Double, target: Double) -> Double {
        atan2(target - eye - distance * distance / (2 * effectiveRadius), distance)
    }

    /// True when no terrain stands between the eye and the target. `height` gives the ground altitude at a
    /// place, or nil where it is not known (those samples are skipped). The last stretch before the target is
    /// not tested: it is the mountain's own flank.
    public static func isVisible(from eye: TrackPoint, to target: TrackPoint, step: Double = 200,
                                 height: (_ lat: Double, _ lon: Double) -> Double?) -> Bool {
        guard let eyeHeight = eye.ele, let targetHeight = target.ele else { return true }
        let distance = eye.distance(to: target)
        let line = elevationAngle(distance: distance, eye: eyeHeight, target: targetHeight)
        var along = max(step, 300.0)
        while along < distance * 0.95 {
            let f = along / distance
            if let ground = height(eye.lat + (target.lat - eye.lat) * f, eye.lon + (target.lon - eye.lon) * f),
               elevationAngle(distance: along, eye: eyeHeight, target: ground) > line + 0.003 { // 0.17°: the grid's own roughness
                return false
            }
            along += step
        }
        return true
    }

    /// The direction of a compass bearing (degrees) and an angle above the horizontal (radians).
    public static func direction(bearing: Double, elevation: Double) -> Vector {
        let b = bearing * .pi / 180
        return Vector(cos(elevation) * cos(b), -cos(elevation) * sin(b), sin(elevation))
    }

    /// How a phone is held, as the 3 × 3 matrix (row by row) that turns a direction of the world into one of the
    /// device: x to the right of the screen, y to its top, z out of it towards the face. It is what
    /// `CMAttitude.rotationMatrix` holds.
    public struct Attitude: Sendable, Equatable {
        public var m: [Double]

        public init(rows m: [Double]) {
            precondition(m.count == 9)
            self.m = m
        }

        /// A phone held upright in portrait, its back camera aimed at a compass bearing (degrees), tilted up by
        /// `pitch` radians: what a hand does, written down, for looking around without motion sensors.
        public init(bearing: Double, pitch: Double) {
            let b = bearing * .pi / 180
            let forward = Sight.direction(bearing: bearing, elevation: pitch)
            let right = Vector(-sin(b), -cos(b), 0)
            // up = back × right, with back = -forward
            let up = Vector(-forward.y * right.z + forward.z * right.y,
                            -forward.z * right.x + forward.x * right.z,
                            -forward.x * right.y + forward.y * right.x)
            m = [right.x, right.y, right.z, up.x, up.y, up.z, -forward.x, -forward.y, -forward.z]
        }

        func device(_ v: Vector) -> Vector {
            Vector(m[0] * v.x + m[1] * v.y + m[2] * v.z, m[3] * v.x + m[4] * v.y + m[5] * v.z, m[6] * v.x + m[7] * v.y + m[8] * v.z)
        }
    }

    /// Where a direction of the world lands on a portrait screen of `width` × `height` points, seen through the
    /// back camera; nil when it is behind the phone. `focal` is the distance, in points, at which the screen
    /// would have to stand from the eye to match the camera's field of view. Points may fall outside the screen.
    public static func project(_ direction: Vector, attitude: Attitude, focal: Double,
                               width: Double, height: Double) -> (x: Double, y: Double)? {
        let v = attitude.device(direction)
        guard v.z < -0.05 else { return nil } // the camera looks along -z
        return (width / 2 + focal * v.x / -v.z, height / 2 - focal * v.y / -v.z)
    }

    /// The compass bearing (degrees) and pitch (radians) the back camera points at.
    public static func aim(of attitude: Attitude) -> (bearing: Double, pitch: Double) {
        let fx = -attitude.m[6], fy = -attitude.m[7], fz = -attitude.m[8]
        let degrees = atan2(-fy, fx) * 180 / .pi
        return ((degrees + 360).truncatingRemainder(dividingBy: 360), asin(max(-1, min(1, fz))))
    }

    /// The terrain tile (Web Mercator, at `zoom`) that holds a place, and the pixel of it, for tiles `size` wide.
    public static func tile(lat: Double, lon: Double, zoom: Int, size: Int = 512) -> (x: Int, y: Int, px: Int, py: Int) {
        let n = Double(1 << zoom)
        let xf = (lon + 180) / 360 * n
        let clamped = max(-85.05, min(85.05, lat)) * .pi / 180
        let yf = (1 - asinh(tan(clamped)) / .pi) / 2 * n
        let x = Int(xf.rounded(.down)), y = Int(yf.rounded(.down))
        return (x, y, min(size - 1, Int((xf - Double(x)) * Double(size))), min(size - 1, Int((yf - Double(y)) * Double(size))))
    }
}
