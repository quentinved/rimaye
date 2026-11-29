import SwiftUI
import VersantKit

/// The look of the web app carried over: near-black surfaces, one orange accent, big tight numbers.
enum Theme {
    // Named, not Color.accentColor: map content does not inherit the tint and would fall back to blue.
    static let accent = Color("AccentColor")
    static let background = Color("LaunchBackground")
    static let card = Color.white.opacity(0.06)
    static let hairline = Color.white.opacity(0.1)
    static let radius: CGFloat = 18

    /// Numbers: heavy, tight, and steady in width so a ticking clock does not shake.
    static func number(_ size: CGFloat) -> Font {
        .system(size: size, weight: .bold).monospacedDigit()
    }
}

extension View {
    func card(padding: CGFloat = 16) -> some View {
        self.padding(padding)
            .background(Theme.card, in: RoundedRectangle(cornerRadius: Theme.radius, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: Theme.radius, style: .continuous).strokeBorder(Theme.hairline))
    }
}

/// A number with its unit and what it measures: the building block of the record panel and the activity page.
struct StatTile: View {
    let label: LocalizedStringKey
    let value: String
    var unit: String = ""
    var size: CGFloat = 26

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(label)
                .font(.caption2.weight(.semibold))
                .textCase(.uppercase)
                .kerning(0.6)
                .foregroundStyle(.secondary)
            HStack(alignment: .firstTextBaseline, spacing: 3) {
                Text(value)
                    .font(Theme.number(size))
                    .kerning(-0.5)
                    .contentTransition(.numericText())
                if !unit.isEmpty {
                    Text(unit).font(.caption.weight(.semibold)).foregroundStyle(.secondary)
                }
            }
            .lineLimit(1)
            .minimumScaleFactor(0.6)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
    }
}

/// The face of a wide button at the foot of a page: filled for the main way on, quiet for the other.
struct ActionLabel: View {
    let title: LocalizedStringKey
    let symbol: String
    let filled: Bool

    var body: some View {
        Label(title, systemImage: symbol)
            .font(.headline)
            .frame(maxWidth: .infinity)
            .frame(height: 52)
            .background(filled ? AnyShapeStyle(Theme.accent) : AnyShapeStyle(Theme.card), in: Capsule())
            .overlay(Capsule().strokeBorder(Theme.hairline))
    }
}

/// A trace drawn on its own, without a map behind: the thumbnail of an activity.
nonisolated struct TraceShape: Shape {
    /// [lat, lon] pairs.
    let points: [[Double]]

    func path(in rect: CGRect) -> Path {
        var path = Path()
        // The pairs come from a file on disk: one cut short is left out, not trusted.
        let points = points.filter { $0.count >= 2 }
        let lats = points.map { $0[0] }, lons = points.map { $0[1] }
        guard points.count > 1, let minLat = lats.min(), let maxLat = lats.max(),
              let minLon = lons.min(), let maxLon = lons.max() else { return path }
        // A degree of longitude is shorter than one of latitude away from the equator.
        let squeeze = cos(lats[0] * .pi / 180)
        let width = max((maxLon - minLon) * squeeze, 1e-9), height = max(maxLat - minLat, 1e-9)
        let scale = min(rect.width / width, rect.height / height)
        let dx = rect.midX - width * scale / 2, dy = rect.midY - height * scale / 2
        for (i, p) in points.enumerated() {
            let spot = CGPoint(x: dx + (p[1] - minLon) * squeeze * scale, y: dy + (maxLat - p[0]) * scale)
            if i == 0 { path.move(to: spot) } else { path.addLine(to: spot) }
        }
        return path
    }
}

extension Sport {
    var label: LocalizedStringResource {
        switch self {
        case .skitouring: "Ski touring"
        case .hiking: "Hiking"
        case .mountaineering: "Mountaineering"
        case .trailRunning: "Trail running"
        case .snowshoeing: "Snowshoeing"
        case .mtb: "Mountain biking"
        case .climbing: "Climbing"
        case .other: "Other"
        }
    }
}
