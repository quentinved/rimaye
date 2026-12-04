import AuthenticationServices
import SwiftUI
import VersantKit

/// Sending a recording to the athlete's own Strava account. Rimaye asks Strava for one right, adding activities,
/// and keeps what proves it in the Keychain of this phone, nowhere else.
enum StravaLink {
    /// Where Strava shows an activity. Its terms ask that the link reads "View on Strava".
    static func page(of activity: Int) -> URL { URL(string: "https://www.strava.com/activities/\(activity)")! }

    static var connected: Bool { tokens != nil }

    /// The activity's id on Strava. The first time, Strava's own page asks the athlete to let Rimaye in.
    static func send(_ activity: Activity, gpx: URL, server: URL, strava: URL, signIn: WebAuthenticationSession) async throws -> Int {
        var access: StravaTokens
        if let known = tokens { access = known } else { access = try await connect(server: server, signIn: signIn) }
        do {
            if access.expired() {
                access = try await VersantAPI.stravaTokens(refresh: access.refreshToken, server: server)
                tokens = access
            }
            let file = try Gzip.pack(Data(contentsOf: gpx))
            var upload = try await Strava.upload(file, of: activity, token: access.accessToken, site: strava)
            // Strava reads a file in a couple of seconds and asks not to be asked more than once a second.
            for _ in 0..<15 {
                guard upload.activity == nil, upload.error == nil, let id = upload.id else { break }
                try await Task.sleep(for: .seconds(2))
                upload = try await Strava.status(of: id, token: access.accessToken, site: strava)
            }
            if let id = upload.activity { return id }
            // Sent again, the file is one Strava already has: it answers with the activity.
            throw Strava.Failure.said(upload.error ?? String(localized: "Strava is still reading the file. Send again in a minute to get its link."))
        } catch Strava.Failure.refused {
            tokens = nil // taken back from Strava's settings: the next send asks again
            throw Strava.Failure.refused
        }
    }

    /// Takes Rimaye off the athlete's Strava account. The phone forgets its access whatever Strava answers.
    static func disconnect(server: URL, strava: URL) async throws {
        guard var access = tokens else { return }
        tokens = nil
        // Strava takes the app off for a token that still works.
        if access.expired() { access = try await VersantAPI.stravaTokens(refresh: access.refreshToken, server: server) }
        try await Strava.deauthorize(token: access.accessToken, site: strava)
    }

    private static func connect(server: URL, signIn: WebAuthenticationSession) async throws -> StravaTokens {
        let state = UUID().uuidString
        let page = try await VersantAPI.stravaAuthorize(state: state, server: server)
        let back: URL
        do {
            // A private page: no "wants to use strava.com to sign in" alert, and nothing left in Safari.
            // shortcut: Strava's web page only, where a password is typed once; hand over to the Strava app
            // (strava://oauth/mobile/authorize) if that turns people away.
            back = try await signIn.authenticate(using: page, callbackURLScheme: "versant", preferredBrowserSession: .ephemeral)
        } catch let error as ASWebAuthenticationSessionError where error.code != .canceledLogin {
            throw Strava.Failure.said(String(localized: "Strava did not connect."))
        }
        let code: String
        do { code = try StravaCallback.code(in: back, state: state) } catch StravaCallback.Refusal.noUploadRight {
            throw Strava.Failure.said(String(localized: "Rimaye needs the right to upload activities: leave it ticked on Strava's page."))
        } catch {
            throw Strava.Failure.said(String(localized: "Strava did not connect."))
        }
        let fresh = try await VersantAPI.stravaTokens(code: code, server: server)
        tokens = fresh
        return fresh
    }

    // MARK: The tokens, in the Keychain

    private static let entry: [CFString: Any] = [kSecClass: kSecClassGenericPassword, kSecAttrService: "com.quentinvedrenne.versant.strava"]
    /// The Keychain's copy, read once. A build with no signature (the simulator's) has no Keychain: there the
    /// connection lasts until the app quits.
    private static var read = false
    private static var kept: StravaTokens?

    private static var tokens: StravaTokens? {
        get {
            if read { return kept }
            var found: AnyObject?
            let asked = entry.merging([kSecReturnData: true]) { $1 }
            let stored = SecItemCopyMatching(asked as CFDictionary, &found) == errSecSuccess ? found as? Data : nil
            kept = stored.flatMap { try? JSONDecoder().decode(StravaTokens.self, from: $0) }
            read = true
            return kept
        }
        set {
            kept = newValue
            read = true
            SecItemDelete(entry as CFDictionary)
            guard let newValue, let data = try? JSONEncoder().encode(newValue) else { return }
            // Readable with the phone locked, as an upload may end in a pocket; never copied to another device.
            let added = entry.merging([kSecValueData: data, kSecAttrAccessible: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly]) { $1 }
            SecItemAdd(added as CFDictionary, nil)
        }
    }
}
