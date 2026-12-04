import Foundation
import VersantKit

/// An itinerary as the Versant server lists it in a search.
struct Itinerary: Decodable, Identifiable, Hashable {
    var source: String
    var kind: String
    var number: Int
    var title: String
    var areas: [String]
    var grade: String?
    var heightDiffUp: Int?

    /// "source/kind/id", as in the web app's `?doc=`.
    var id: String { "\(source)/\(kind)/\(number)" }

    private enum CodingKeys: String, CodingKey {
        case source, kind, number = "id", title, areas, grade
        case heightDiffUp = "height_diff_up"
    }
}

/// The two calls the native screens make to the Versant server (the web map makes its own).
enum VersantAPI {
    enum Failure: LocalizedError {
        case noLine, notOnline
        var errorDescription: String? {
            switch self {
            case .noLine: String(localized: "This itinerary has no line to follow.")
            case .notOnline: String(localized: "The Rimaye server is not online yet.")
            }
        }
    }

    /// Itineraries that have a line to follow, best match first.
    static func search(_ text: String, server: URL) async throws -> [Itinerary] {
        let url = server.appending(path: "api/search").appending(queryItems: [
            URLQueryItem(name: "q", value: text), URLQueryItem(name: "kind", value: "route"),
            URLQueryItem(name: "line", value: "true"), URLQueryItem(name: "limit", value: "25"),
        ])
        return try JSONDecoder().decode([Itinerary].self, from: try await get(url))
    }

    /// The line of an itinerary, to draw on the record map. `ref` is "source/kind/id".
    static func guide(_ ref: String, server: URL) async throws -> Guide {
        struct Doc: Decodable {
            var title: String
            var line: Line?
        }
        struct Line: Decodable {
            var parts: [[[Double]]]
            private enum CodingKeys: String, CodingKey { case coordinates }
            init(from decoder: Decoder) throws {
                let box = try decoder.container(keyedBy: CodingKeys.self)
                // A LineString, or a MultiLineString when the itinerary is drawn in several parts.
                if let one = try? box.decode([[Double]].self, forKey: .coordinates) {
                    parts = [one]
                } else {
                    parts = try box.decode([[[Double]]].self, forKey: .coordinates)
                }
            }
        }
        let doc = try JSONDecoder().decode(Doc.self, from: try await get(server.appending(path: "api/doc/\(ref)")))
        let line = (doc.line?.parts ?? []).map { part in
            part.filter { $0.count >= 2 }.map { TrackPoint(lat: $0[1], lon: $0[0], ele: $0.count > 2 ? $0[2] : nil) }
        }.filter { $0.count > 1 }
        guard !line.isEmpty else { throw Failure.noLine }
        return Guide(ref: ref, title: doc.title, line: line)
    }

    /// What the map page asks of our hosts, sent on its behalf to `url`: the page itself, or the API. Any answer
    /// comes back, an error status included; only a failed connection throws.
    nonisolated static func forward(_ request: URLRequest, to url: URL, timeout: TimeInterval) async throws -> (Data, HTTPURLResponse) {
        var sent = URLRequest(url: url)
        sent.httpMethod = request.httpMethod
        sent.timeoutInterval = timeout
        for name in ["Content-Type", "Authorization", "Accept"] {
            sent.setValue(request.value(forHTTPHeaderField: name), forHTTPHeaderField: name)
        }
        // A web view hands a fetch's body over as a stream.
        sent.httpBody = request.httpBody ?? request.httpBodyStream.map(Data.init(reading:))
        let (data, response) = try await URLSession.shared.data(for: sent)
        guard let http = response as? HTTPURLResponse else { throw URLError(.badServerResponse) }
        return (data, http)
    }

    /// Every itinerary and hut of an area, to answer the map with no network (`/api/area`).
    static func area(_ bounds: Bounds, server: URL) async throws -> Data {
        let box = [bounds.west, bounds.south, bounds.east, bounds.north].map { String(format: "%.5f", $0) }.joined(separator: ",")
        var request = URLRequest(url: server.appending(path: "api/area").appending(queryItems: [URLQueryItem(name: "bbox", value: box)]))
        request.timeoutInterval = 120 // a busy massif is a few megabytes, built on the spot
        let (data, response) = try await URLSession.shared.data(for: request)
        guard (response as? HTTPURLResponse)?.statusCode == 200,
              (response as? HTTPURLResponse)?.mimeType == "application/json" else { throw URLError(.badServerResponse) }
        return data
    }

    // MARK: Strava's two steps that need its application's secret, kept on our server (server/src/strava.rs).
    // The rest is asked of Strava itself, in Strava.swift.

    /// Strava's page that asks the athlete to let Rimaye add activities. `state` comes back with the answer.
    static func stravaAuthorize(state: String, server: URL) async throws -> URL {
        struct Answer: Decodable { var authorize: URL }
        let url = server.appending(path: "api/strava/connect").appending(queryItems: [URLQueryItem(name: "state", value: state)])
        return try JSONDecoder().decode(Answer.self, from: try await strava(URLRequest(url: url))).authorize
    }

    /// Tokens for the code Strava gave, or new ones for a refresh token.
    static func stravaTokens(code: String? = nil, refresh: String? = nil, server: URL) async throws -> StravaTokens {
        var request = URLRequest(url: server.appending(path: "api/strava/token"))
        request.httpMethod = "POST"
        request.httpBody = try JSONEncoder().encode(["code": code, "refresh_token": refresh].compactMapValues { $0 })
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        return try JSONDecoder().decode(StravaTokens.self, from: try await strava(request))
    }

    private static func strava(_ request: URLRequest) async throws -> Data {
        let (data, response) = try await URLSession.shared.data(for: request)
        switch (response as? HTTPURLResponse)?.statusCode {
        case 200: return data
        case 401: throw Strava.Failure.refused
        case 429: throw Strava.Failure.busy
        // A server from before this feature knows no such address.
        case 404, 501: throw Strava.Failure.notSetUp
        default: throw Strava.Failure.down
        }
    }

    private static func get(_ url: URL) async throws -> Data {
        var request = URLRequest(url: url)
        request.timeoutInterval = 20
        let (data, response) = try await URLSession.shared.data(for: request)
        // A static host (Cloudflare Pages) answers every /api/ path with its page, status 200.
        guard let http = response as? HTTPURLResponse, http.mimeType == "application/json" else { throw Failure.notOnline }
        guard http.statusCode == 200 else { throw URLError(.badServerResponse) }
        return data
    }
}

private extension Data {
    nonisolated init(reading stream: InputStream) {
        self.init()
        stream.open()
        defer { stream.close() }
        var buffer = [UInt8](repeating: 0, count: 16384)
        while stream.hasBytesAvailable {
            let read = stream.read(&buffer, maxLength: buffer.count)
            guard read > 0 else { break }
            append(buffer, count: read)
        }
    }
}
