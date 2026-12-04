import Foundation
import VersantKit

/// Strava (strava.com), asked from the phone with the athlete's own token: handing it a recording, following what
/// becomes of it, taking the app off the account. The two steps that need the application's secret go through our
/// server (`VersantAPI`, `server/src/strava.rs`) and nothing else does: Apple's review rule 5.1.1(v) wants a social
/// network's tokens kept on the device and used from the app itself, and a track has no reason to pass by us.
///
/// Strava's terms (API Agreement and API Policy of 1 June 2026, developers.strava.com):
/// - The whole application has 200 requests a quarter of an hour and 2,000 a day, 100 and 1,000 for everything but
///   uploads; asking after an upload counts there. So an upload is asked after every 2 s, 15 times at most.
/// - The link back to an activity reads "View on Strava"; no Strava logo but the buttons Strava gives.
/// - The app asks for `activity:write` alone and reads nothing of the athlete. All it keeps of Strava is an
///   activity's id, forgotten with the connection.
enum Strava {
    /// Why a recording did not reach Strava.
    enum Failure: LocalizedError {
        case notSetUp, refused, busy, down
        /// Strava's own words, in English.
        case said(String)
        var errorDescription: String? {
            switch self {
            case .notSetUp: String(localized: "Strava is not set up on the Rimaye server yet.")
            case .refused: String(localized: "Strava refused the connection. Send again to connect.")
            case .busy: String(localized: "Strava takes no more uploads from Rimaye for now. Try again in a quarter of an hour.")
            case .down: String(localized: "Strava is not answering. Try again later.")
            case .said(let words): words
            }
        }
    }

    /// Hands Strava the gzipped GPX of an activity. Its id on the phone names the file there: Strava tells a file it
    /// already has by it.
    static func upload(_ gpx: Data, of activity: Activity, token: String, site: URL) async throws -> StravaUpload {
        let boundary = UUID().uuidString, id = activity.id.uuidString
        var request = URLRequest(url: site.appending(path: "api/v3/uploads"))
        request.httpMethod = "POST"
        request.setValue("multipart/form-data; boundary=\(boundary)", forHTTPHeaderField: "Content-Type")
        request.httpBody = Multipart.body(
            fields: ["data_type": "gpx.gz", "name": activity.name, "sport_type": activity.sport.stravaType, "external_id": id],
            file: gpx, named: "\(id).gpx.gz", boundary: boundary)
        request.timeoutInterval = 60 // a long day on a mountain's network
        return try await read(request, token: token)
    }

    static func status(of upload: String, token: String, site: URL) async throws -> StravaUpload {
        try await read(URLRequest(url: site.appending(path: "api/v3/uploads/\(upload)")), token: token)
    }

    /// Takes the app off the athlete's Strava account: every token Strava gave for it stops working.
    // shortcut: Strava closes this address on 1 June 2027 for /oauth/revoke, which wants the application's
    // secret; a route on our server by then.
    static func deauthorize(token: String, site: URL) async throws {
        // Strava reads the token from the address here. It is void once this answers.
        let address = site.appending(path: "oauth/deauthorize").appending(queryItems: [URLQueryItem(name: "access_token", value: token)])
        var request = URLRequest(url: address)
        request.httpMethod = "POST"
        _ = try await ask(request, token: token)
    }

    private static func read(_ request: URLRequest, token: String) async throws -> StravaUpload {
        // A file Strava cannot read comes back as a 400 in the same shape as an upload it took.
        guard let upload = StravaUpload(try await ask(request, token: token)) else { throw Failure.down }
        return upload
    }

    private static func ask(_ request: URLRequest, token: String) async throws -> Data {
        var request = request
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        let (data, response) = try await URLSession.shared.data(for: request)
        switch (response as? HTTPURLResponse)?.statusCode ?? 0 {
        // The athlete took the app off their account in Strava's settings.
        case 401, 403: throw Failure.refused
        case 429: throw Failure.busy
        case 500...: throw Failure.down
        default: return data
        }
    }
}
