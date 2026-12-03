import Foundation

/// What a Versant link holds, as the web app writes it: a line someone planned and shared (`?plan=`, the whole
/// line in the address) or an itinerary of the catalogue (`?doc=source/kind/id`).
public enum SharedLink: Sendable, Equatable {
    /// `sport` is the one the line was planned for, when the app has it.
    case plan(name: String?, sport: Sport?, line: Segments)
    case itinerary(ref: String)

    /// Nil for text that is not such a link. Any host: the same page answers at more than one address.
    public init?(_ text: String) {
        guard let link = URLComponents(string: text.trimmingCharacters(in: .whitespacesAndNewlines)),
              link.scheme == "https" || link.scheme == "http" else { return nil }
        func value(_ name: String) -> String? { link.queryItems?.first { $0.name == name }?.value }
        if let plan = value("plan") {
            // "<sport>.<line>"
            let words = plan.split(separator: ".", maxSplits: 1)
            guard let line = decodeLine(String(words.last ?? "")), line.contains(where: { $0.count > 1 }) else { return nil }
            let name = value("name").flatMap { $0.isEmpty ? nil : $0 }
            self = .plan(name: name, sport: words.count > 1 ? Self.sports[String(words[0])] : nil, line: line)
        } else if let doc = value("doc"), Self.isRef(doc) {
            self = .itinerary(ref: doc)
        } else {
            return nil
        }
    }

    /// The web planner's sports (`Discipline` in web/src/geo.ts), in the app's words.
    private static let sports: [String: Sport] = [
        "hike": .hiking, "run": .trailRunning, "mtb": .mtb, "skitour": .skitouring, "snowshoe": .snowshoeing,
    ]

    /// "c2c/route/45139": it goes into an API path, so nothing but three plain words.
    private static func isRef(_ text: String) -> Bool {
        let words = text.split(separator: "/", omittingEmptySubsequences: false)
        return words.count == 3 && words.allSatisfy { word in
            !word.isEmpty && word.allSatisfy { $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "_" || $0 == "-") }
        }
    }
}

/// The line of a shared link, the reverse of `encodeLine` in web/src/geo.ts: per part its point count, then each
/// point as the difference from the one before in 1e-5 degrees (about a metre), zigzag varints, base64url.
/// Nil when the text is not a line.
public func decodeLine(_ text: String) -> Segments? {
    var base64 = text.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
    base64 += String(repeating: "=", count: (4 - base64.count % 4) % 4)
    guard let bytes = Data(base64Encoded: base64).map(Array.init) else { return nil }
    var at = 0
    func next() -> Int? {
        var n = 0, shift = 0
        while at < bytes.count, shift <= 35 { // 35 bits is far past any coordinate: longer is not a line
            let byte = Int(bytes[at])
            at += 1
            n += (byte & 127) << shift
            if byte < 128 { return n % 2 == 1 ? -(n + 1) / 2 : n / 2 }
            shift += 7
        }
        return nil
    }
    var parts: Segments = [], x = 0, y = 0
    while at < bytes.count {
        guard let count = next(), (0...200_000).contains(count) else { return nil }
        var part: [TrackPoint] = []
        for _ in 0..<count {
            guard let dx = next(), let dy = next() else { return nil }
            x += dx
            y += dy
            part.append(TrackPoint(lat: Double(y) / 1e5, lon: Double(x) / 1e5))
        }
        parts.append(part)
    }
    return parts.allSatisfy { $0.allSatisfy { abs($0.lat) <= 90 && abs($0.lon) <= 180 } } ? parts : nil
}
