import Foundation

extension Sport {
    /// The sport type Strava files an upload under. It has none for mountaineering: a climb on foot is a hike there.
    public var stravaType: String {
        switch self {
        case .skitouring: "BackcountrySki"
        case .hiking, .mountaineering: "Hike"
        case .trailRunning: "TrailRun"
        case .snowshoeing: "Snowshoe"
        case .mtb: "MountainBikeRide"
        case .climbing: "RockClimbing"
        case .other: "Workout"
        }
    }
}

/// What lets the app add activities to an athlete's Strava account. An access token lasts six hours, and Strava
/// gives a new refresh token with each one: the pair is always kept whole.
public struct StravaTokens: Codable, Sendable, Equatable {
    public var accessToken: String
    public var refreshToken: String
    /// Seconds since 1970, as Strava gives it.
    public var expiresAt: Int

    public init(accessToken: String, refreshToken: String, expiresAt: Int) {
        self.accessToken = accessToken
        self.refreshToken = refreshToken
        self.expiresAt = expiresAt
    }

    /// A minute early: an upload must not start with a token about to run out.
    public func expired(at now: Date = .now) -> Bool { Double(expiresAt) - now.timeIntervalSince1970 < 60 }

    private enum CodingKeys: String, CodingKey {
        case accessToken = "access_token", refreshToken = "refresh_token", expiresAt = "expires_at"
    }
}

/// The address Strava sends the athlete back to once they answered its question.
public enum StravaCallback {
    public enum Refusal: Error, Equatable {
        /// The athlete said no, or closed the page.
        case declined
        /// They agreed but unticked the one right the app needs.
        case noUploadRight
        /// Not the answer to the question this app asked.
        case notOurs
    }

    /// The code to exchange for tokens. `state` is what the app sent with its question.
    public static func code(in url: URL, state: String) throws(Refusal) -> String {
        let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
        func value(_ name: String) -> String? { items.first { $0.name == name }?.value }
        guard value("state") == state else { throw .notOurs }
        guard value("error") == nil, let code = value("code"), !code.isEmpty else { throw .declined }
        let rights = (value("scope") ?? "").split { $0 == "," || $0 == " " }
        guard rights.contains("activity:write") else { throw .noUploadRight }
        return code
    }
}

/// Where an upload stands, as Strava answers when it takes a file and each time it is asked after.
public struct StravaUpload: Sendable, Equatable {
    /// To ask after it again.
    public var id: String?
    /// The activity, once Strava made it.
    public var activity: Int?
    /// Why there will be none: Strava's own sentence, in English.
    public var error: String?

    /// Nil when the answer is none of Strava's.
    public init?(_ answer: Data) {
        struct Said: Decodable {
            var id: Int?, idStr: String?, activityId: Int?, error: String?, message: String?
            enum CodingKeys: String, CodingKey { case id, idStr = "id_str", activityId = "activity_id", error, message }
        }
        guard let said = try? JSONDecoder().decode(Said.self, from: answer) else { return nil }
        let words = said.error ?? said.message
        id = said.idStr ?? said.id.map(String.init)
        // A file Strava already has is its activity, not an error. It says so in a sentence, with or without a
        // link: "x.gpx duplicate of activity 123", "duplicate of <a href='/activities/123'>Morning Hike</a>".
        activity = said.activityId ?? words?.firstMatch(of: #/duplicate of\D*(\d+)/#).flatMap { Int($0.1) }
        // Its sentences may carry HTML.
        error = activity == nil ? words?.replacing(#/<[^>]*>/#, with: "") : nil
        if id == nil, activity == nil, error == nil { return nil }
    }
}

/// A form with one file in it (multipart/form-data), as Strava takes an upload.
public enum Multipart {
    public static func body(fields: KeyValuePairs<String, String>, file: Data, named name: String, boundary: String) -> Data {
        var body = Data()
        for (field, value) in fields {
            body.append(Data("--\(boundary)\r\nContent-Disposition: form-data; name=\"\(field)\"\r\n\r\n\(value)\r\n".utf8))
        }
        body.append(Data("--\(boundary)\r\nContent-Disposition: form-data; name=\"file\"; filename=\"\(name)\"\r\n".utf8))
        body.append(Data("Content-Type: application/octet-stream\r\n\r\n".utf8))
        body.append(file)
        body.append(Data("\r\n--\(boundary)--\r\n".utf8))
        return body
    }
}

/// A gzip file (RFC 1952). A GPX shrinks about ten times, which matters on a mountain's network, and Strava
/// takes it as it is.
public enum Gzip {
    public static func pack(_ data: Data) throws -> Data {
        // Ten bytes of header: gzip, deflate, no name, no date, written on no system in particular.
        var out = Data([0x1f, 0x8b, 8, 0, 0, 0, 0, 0, 0, 255])
        out.append(try (data as NSData).compressed(using: .zlib) as Data) // Apple's "zlib" is bare deflate
        for number in [crc32(data), UInt32(truncatingIfNeeded: data.count)] {
            withUnsafeBytes(of: number.littleEndian) { out.append(contentsOf: $0) }
        }
        return out
    }

    /// The checksum gzip ends a file with.
    static func crc32(_ data: Data) -> UInt32 {
        var crc: UInt32 = 0xFFFF_FFFF
        for byte in data {
            crc ^= UInt32(byte)
            for _ in 0..<8 { crc = (crc >> 1) ^ (0xEDB8_8320 & (0 &- (crc & 1))) }
        }
        return ~crc
    }
}
