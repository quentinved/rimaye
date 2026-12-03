import Foundation

/// How numbers are written everywhere in the app. Metric only.
/// shortcut: no miles or feet, add a units setting when someone outside the metric world asks.
enum Format {
    /// "12.4" below 100 km, "124" above. The unit is drawn apart, smaller.
    static func km(_ metres: Double) -> String {
        let km = metres / 1000
        return km.formatted(.number.precision(.fractionLength(km < 100 ? (km < 10 ? 2 : 1) : 0)))
    }

    /// "240 m" to the nearest ten, "1.35 km" from a kilometre: how far away something is.
    static func distance(_ metres: Double) -> String {
        metres < 1000 ? "\(Self.metres((metres / 10).rounded() * 10)) m" : "\(km(metres)) km"
    }

    static func metres(_ value: Double?) -> String {
        guard let value else { return "–" }
        return value.rounded().formatted(.number.precision(.fractionLength(0)))
    }

    /// "1.0 (20261127.0206)": the App Store version and the build, as TestFlight shows them.
    static let appVersion: String = {
        let info = Bundle.main.infoDictionary
        return "\(info?["CFBundleShortVersionString"] as? String ?? "?") (\(info?["CFBundleVersion"] as? String ?? "?"))"
    }()

    /// "1:42:07", or "42:07" under an hour.
    static func clock(_ seconds: TimeInterval) -> String {
        let s = Int(max(0, seconds).rounded(.down))
        return s >= 3600 ? String(format: "%d:%02d:%02d", s / 3600, s / 60 % 60, s % 60) : String(format: "%02d:%02d", s / 60, s % 60)
    }

    /// "5 h 12" for totals and summaries, where seconds are noise.
    static func hours(_ seconds: TimeInterval) -> String {
        let minutes = Int((seconds / 60).rounded())
        return minutes >= 60 ? String(format: "%d h %02d", minutes / 60, minutes % 60) : "\(minutes) min"
    }

    /// Kilometres per hour from metres per second.
    static func kmh(_ metresPerSecond: Double) -> String {
        (metresPerSecond * 3.6).formatted(.number.precision(.fractionLength(1)))
    }
}
