import SwiftUI
import VersantKit

/// The line and the trace around the walker, with no map behind: on a wrist the question is "which way does it go
/// from here", and two strokes answer it in any light and with no network.
struct LineMap: View {
    /// The line to follow, and what was recorded so far.
    let line: Segments
    let trace: Segments
    /// The walker; nil before the first fix, when the whole line is shown instead.
    let here: TrackPoint?
    /// Where the top of the screen looks, in degrees clockwise from north.
    let up: Double
    /// Metres from the walker to the nearest edge of the screen.
    let radius: Double

    var body: some View {
        GeometryReader { geometry in
            let size = geometry.size
            let overview = Bounds(around: line.flatMap { $0 })
            if let centre = here ?? overview.map({ TrackPoint(lat: ($0.south + $0.north) / 2, lon: ($0.west + $0.east) / 2) }) {
                // Before the first fix: the whole line, north up.
                let reach = here != nil ? radius : overview.map { centre.distance(to: TrackPoint(lat: $0.north, lon: $0.east)) } ?? radius
                let turn = here != nil ? up : 0
                let scale = min(size.width, size.height) / 2 / max(reach, 1)
                let spot = { (p: TrackPoint) -> CGPoint in
                    let offset = p.offset(from: centre, up: turn)
                    return CGPoint(x: size.width / 2 + offset.right * scale, y: size.height / 2 - offset.ahead * scale)
                }
                ZStack {
                    path(line, spot).stroke(.white.opacity(0.9), style: StrokeStyle(lineWidth: 4, lineCap: .round, lineJoin: .round))
                    path(trace, spot).stroke(Theme.trace, style: StrokeStyle(lineWidth: 2.5, lineCap: .round, lineJoin: .round))
                    Text(verbatim: "N")
                        .font(.caption2.weight(.heavy))
                        .foregroundStyle(.red)
                        .position(x: size.width / 2 - sin(turn * .pi / 180) * (size.width / 2 - 9),
                                  y: size.height / 2 - cos(turn * .pi / 180) * (size.height / 2 - 9))
                    if here != nil {
                        Image(systemName: "location.north.fill")
                            .font(.system(size: 17, weight: .bold))
                            .foregroundStyle(Theme.accent)
                            .padding(5)
                            .background(.white, in: Circle())
                            .position(x: size.width / 2, y: size.height / 2)
                    }
                }
            }
        }
        .clipped()
        .accessibilityHidden(true)
    }

    private func path(_ segments: Segments, _ spot: (TrackPoint) -> CGPoint) -> Path {
        var path = Path()
        for segment in segments {
            for (i, point) in segment.enumerated() {
                if i == 0 { path.move(to: spot(point)) } else { path.addLine(to: spot(point)) }
            }
        }
        return path
    }
}
