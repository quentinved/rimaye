import Foundation

/// GPX 1.1 out and in: the format every mountain app and watch reads.
public enum GPX {
    public struct Document: Sendable, Equatable {
        public var name: String?
        public var sport: Sport?
        public var segments: Segments
    }

    public enum ParseError: Error, Equatable {
        case notGPX
        case empty
    }

    /// A GPX track, one `<trkseg>` per segment, with altitude and UTC time where the points have them.
    public static func write(name: String, sport: Sport, segments: Segments) -> String {
        let iso = ISO8601DateFormatter()
        var out = """
        <?xml version="1.0" encoding="UTF-8"?>
        <gpx version="1.1" creator="Versant" xmlns="http://www.topografix.com/GPX/1/1">

        """
        if let start = segments.first?.first?.time {
            out += "  <metadata><time>\(iso.string(from: start))</time></metadata>\n"
        }
        out += "  <trk>\n    <name>\(escape(name))</name>\n    <type>\(sport.rawValue)</type>\n"
        for segment in segments where !segment.isEmpty {
            out += "    <trkseg>\n"
            for p in segment {
                out += "      <trkpt lat=\"\(coordinate(p.lat))\" lon=\"\(coordinate(p.lon))\">"
                if let ele = p.ele { out += "<ele>\(String(format: "%.1f", ele))</ele>" }
                if let time = p.time { out += "<time>\(iso.string(from: time))</time>" }
                out += "</trkpt>\n"
            }
            out += "    </trkseg>\n"
        }
        out += "  </trk>\n</gpx>\n"
        return out
    }

    /// Reads tracks (`trkpt`) and, when a file has none, routes (`rtept`). Waypoints are ignored.
    public static func parse(_ data: Data) throws -> Document {
        let reader = Reader()
        let parser = XMLParser(data: data)
        parser.delegate = reader
        guard parser.parse(), reader.sawGPX else { throw ParseError.notGPX }
        var segments = reader.tracks.filter { !$0.isEmpty }
        if segments.isEmpty, !reader.route.isEmpty { segments = [reader.route] }
        guard !segments.isEmpty else { throw ParseError.empty }
        return Document(name: reader.name, sport: reader.type.flatMap(Sport.init(rawValue:)), segments: segments)
    }

    // 7 decimals is about a centimetre; a locale-free format keeps the decimal point a point.
    private static func coordinate(_ v: Double) -> String { String(format: "%.7f", v) }

    private static func escape(_ s: String) -> String {
        s.replacingOccurrences(of: "&", with: "&amp;")
            .replacingOccurrences(of: "<", with: "&lt;")
            .replacingOccurrences(of: ">", with: "&gt;")
    }

    private final class Reader: NSObject, XMLParserDelegate {
        var sawGPX = false
        var name: String?
        var type: String?
        var tracks: Segments = []
        var route: [TrackPoint] = []
        private var point: TrackPoint?
        private var text = ""
        private var path: [String] = []
        // Watches write fractional seconds, most apps do not.
        private let plain = ISO8601DateFormatter()
        private let fractional: ISO8601DateFormatter = {
            let f = ISO8601DateFormatter()
            f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
            return f
        }()

        func parser(_ parser: XMLParser, didStartElement element: String, namespaceURI: String?, qualifiedName: String?,
                    attributes: [String: String]) {
            path.append(element)
            text = ""
            switch element {
            case "gpx": sawGPX = true
            case "trkseg": tracks.append([])
            case "trkpt", "rtept":
                if let lat = attributes["lat"].flatMap(Double.init), let lon = attributes["lon"].flatMap(Double.init),
                   (-90...90).contains(lat), (-180...180).contains(lon) {
                    point = TrackPoint(lat: lat, lon: lon)
                }
            default: break
            }
        }

        func parser(_ parser: XMLParser, foundCharacters string: String) { text += string }

        func parser(_ parser: XMLParser, didEndElement element: String, namespaceURI: String?, qualifiedName: String?) {
            let value = text.trimmingCharacters(in: .whitespacesAndNewlines)
            let parent = path.dropLast().last
            switch element {
            case "ele": point?.ele = Double(value)
            case "time" where point != nil: point?.time = plain.date(from: value) ?? fractional.date(from: value)
            case "name" where parent == "trk" || parent == "rte" || (parent == "metadata" && name == nil):
                if !value.isEmpty { name = value }
            case "type" where parent == "trk": type = value
            case "trkpt":
                if let point {
                    if tracks.isEmpty { tracks.append([]) }
                    tracks[tracks.count - 1].append(point)
                }
                point = nil
            case "rtept":
                if let point { route.append(point) }
                point = nil
            default: break
            }
            path.removeLast()
            text = ""
        }
    }
}
