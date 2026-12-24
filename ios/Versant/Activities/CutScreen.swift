import Charts
import MapKit
import SwiftUI
import VersantKit

/// Cuts a recording to the day itself: where it starts, reaches the top, starts down and ends. The marks come
/// placed; a finger on the profile moves the nearest one. Nothing is lost: the points left out stay on the phone.
struct CutScreen: View {
    @Environment(ActivityStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let activity: Activity

    @State private var recording: Segments = []
    @State private var points: [TrackPoint] = []
    /// Where each point stands on the profile: seconds from the first, or metres when nothing was timed.
    @State private var across: [Double] = []
    /// The ranks drawn: enough for a profile and a line, whatever the length of the recording.
    @State private var drawn: [Int] = []
    @State private var marks: Marks?
    @State private var held: Marks.Name?
    /// The map on what is kept: framed on the drive home, the day would be a dot.
    @State private var camera = MapCameraPosition.automatic
    @State private var failure: String?

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                if let marks {
                    map(marks)
                    ScrollView {
                        VStack(spacing: 14) {
                            profile(marks)
                            VStack(spacing: 0) { ForEach(Marks.Name.allCases) { row($0, marks) } }
                            PhasesRow(points: points, marks: marks)
                            HStack(spacing: 10) {
                                choice("Find them for me") { Marks.suggested(for: recording, sport: activity.sport) }
                                choice("Keep it all") { whole(marks) }
                            }
                        }
                        .padding(16)
                    }
                    .scrollBounceBehavior(.basedOnSize)
                } else {
                    ProgressView().frame(maxHeight: .infinity)
                }
                if let failure { Text(failure).font(.footnote).foregroundStyle(.red).padding() }
            }
            .background(Theme.background)
            .navigationTitle("Cut the recording")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) { Button("Save", action: save).disabled(marks == nil) }
            }
        }
        .task { load() }
        .sensoryFeedback(.selection, trigger: held)
    }

    private func load() {
        do {
            recording = try store.recording(of: activity)
        } catch {
            return failure = String(localized: "The trace of this activity could not be read.")
        }
        points = recording.flatMap { $0 }
        guard points.count > 1, let found = activity.marks ?? Marks.suggested(for: recording, sport: activity.sport) else {
            return failure = String(localized: "This recording is too short to cut.")
        }
        if points.allSatisfy({ $0.time != nil }), let first = points[0].time {
            across = points.map { $0.time?.timeIntervalSince(first) ?? 0 }
        } else {
            across = zip(points, points.dropFirst()).reduce(into: [0]) { $0.append(($0.last ?? 0) + $1.0.distance(to: $1.1)) }
        }
        drawn = Array(stride(from: 0, to: points.count - 1, by: max(1, points.count / 600))) + [points.count - 1]
        marks = found
        camera = framing(found)
    }

    private func framing(_ marks: Marks) -> MapCameraPosition {
        let kept = drawn.filter { (marks.start...marks.end).contains($0) }.map { MKMapPoint(points[$0].coordinate) }
        let area = kept.reduce(MKMapRect.null) { $0.union(MKMapRect(origin: $1, size: MKMapSize())) }
        return .rect(area.insetBy(dx: -area.width * 0.2 - 500, dy: -area.height * 0.2 - 500))
    }

    private func save() {
        guard let marks else { return }
        do {
            try store.update(activity.cut(at: marks, of: recording))
            dismiss()
        } catch {
            failure = error.localizedDescription
        }
    }

    /// The same turning points, with nothing left out.
    private func whole(_ marks: Marks) -> Marks { Marks(start: 0, top: marks.top, down: marks.down, end: points.count - 1) }

    // MARK: Pieces

    private func map(_ marks: Marks) -> some View {
        let line = { (range: ClosedRange<Int>) in
            ([range.lowerBound] + drawn.filter { range.contains($0) } + [range.upperBound]).map { points[$0].coordinate }
        }
        return Map(position: $camera) {
            MapPolyline(coordinates: line(0...marks.start)).stroke(.white.opacity(0.6), style: StrokeStyle(lineWidth: 3, dash: [4, 6]))
            MapPolyline(coordinates: line(marks.end...(points.count - 1)))
                .stroke(.white.opacity(0.6), style: StrokeStyle(lineWidth: 3, dash: [4, 6]))
            MapPolyline(coordinates: line(marks.start...marks.end))
                .stroke(Theme.trace, style: StrokeStyle(lineWidth: 4, lineCap: .round, lineJoin: .round))
            ForEach(Marks.Name.allCases) { name in
                Annotation("", coordinate: points[marks[name]].coordinate, anchor: .center) {
                    Circle().fill(name.colour).frame(width: 15, height: 15).overlay(Circle().strokeBorder(.white, lineWidth: 2.5))
                }
            }
        }
        .mapStyle(.hybrid(elevation: .flat))
        .frame(minHeight: 160, maxHeight: 300)
        .accessibilityHidden(true)
    }

    private func profile(_ marks: Marks) -> some View {
        let heights = drawn.map { points[$0].ele ?? 0 }
        let low = heights.min() ?? 0, high = max(heights.max() ?? 0, low + 50)
        return Chart {
            ForEach(drawn, id: \.self) { i in
                AreaMark(x: .value("Time", across[i]), yStart: .value("Floor", low), yEnd: .value("Altitude", points[i].ele ?? low))
                    .foregroundStyle(Theme.trace.opacity(0.3))
            }
            RectangleMark(xStart: .value("Time", 0), xEnd: .value("Time", across[marks.start])).foregroundStyle(Theme.background.opacity(0.75))
            RectangleMark(xStart: .value("Time", across[marks.end]), xEnd: .value("Time", across.last ?? 0))
                .foregroundStyle(Theme.background.opacity(0.75))
            ForEach(Marks.Name.allCases) { name in
                RuleMark(x: .value("Time", across[marks[name]]))
                    .foregroundStyle(name.colour)
                    .lineStyle(StrokeStyle(lineWidth: held == name ? 4 : 2))
            }
        }
        .chartXScale(domain: 0...max(across.last ?? 1, 1))
        .chartYScale(domain: low...high)
        .chartXAxis(.hidden)
        .chartYAxis(.hidden)
        .chartOverlay { proxy in
            GeometryReader { box in
                let left = proxy.plotFrame.map { box[$0].minX } ?? 0
                Rectangle().fill(.clear).contentShape(.rect)
                    .gesture(DragGesture(minimumDistance: 0).onChanged { finger in
                        guard let now = self.marks, let x: Double = proxy.value(atX: finger.location.x - left) else { return }
                        if held == nil || finger.translation == .zero { held = nearest(to: x, now) }
                        if let held { self.marks = now.moving(held, to: rank(at: x), in: points) }
                    }.onEnded { _ in held = nil })
            }
        }
        .frame(height: 130)
        .background(Theme.card, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .accessibilityHidden(true) // the rows below say and move the same four marks
    }

    private func nearest(to x: Double, _ marks: Marks) -> Marks.Name? {
        Marks.Name.allCases.min { abs(across[marks[$0]] - x) < abs(across[marks[$1]] - x) }
    }

    private func rank(at x: Double) -> Int {
        var low = 0, high = across.count - 1
        while low < high {
            let middle = (low + high) / 2
            if across[middle] < x { low = middle + 1 } else { high = middle }
        }
        return low
    }

    private func row(_ name: Marks.Name, _ marks: Marks) -> some View {
        let point = points[marks[name]]
        return HStack(spacing: 10) {
            Circle().fill(name.colour).frame(width: 11, height: 11)
            Text(name.label).lineLimit(1).minimumScaleFactor(0.8)
            Spacer(minLength: 4)
            VStack(alignment: .trailing, spacing: 0) {
                if let time = point.time { Text(time, format: .dateTime.hour().minute()).fontWeight(.semibold) }
                if point.ele != nil { Text("\(Format.metres(point.ele)) m").font(.caption).foregroundStyle(.secondary) }
            }
            .monospacedDigit()
            step(name, -1, "minus", "Earlier")
            step(name, 1, "plus", "Later")
        }
        .frame(minHeight: 48)
    }

    private func step(_ name: Marks.Name, _ way: Int, _ symbol: String, _ label: LocalizedStringKey) -> some View {
        Button { marks = marks?.stepping(name, way, in: points) } label: {
            Image(systemName: symbol).font(.subheadline.weight(.semibold)).frame(width: 44, height: 40).background(Theme.card, in: Capsule())
        }
        .buttonRepeatBehavior(.enabled)
        .foregroundStyle(.white)
        .accessibilityLabel(Text(name.label) + Text(", ") + Text(label))
    }

    private func choice(_ title: LocalizedStringKey, _ pick: @escaping () -> Marks?) -> some View {
        Button {
            guard let picked = pick() else { return }
            withAnimation {
                marks = picked
                camera = framing(picked)
            }
        } label: {
            Text(title).font(.subheadline.weight(.semibold)).frame(maxWidth: .infinity).frame(height: 44)
                .background(Theme.card, in: Capsule())
        }
        .foregroundStyle(.white)
    }
}

/// How long the climb, the break at the top and the way down took.
struct PhasesRow: View {
    let points: [TrackPoint]
    let marks: Marks

    var body: some View {
        if let start = points[marks.start].time, let top = points[marks.top].time, let down = points[marks.down].time,
           let end = points[marks.end].time {
            HStack(spacing: 12) {
                StatTile(label: "Climb", value: Format.hours(top.timeIntervalSince(start)), size: 20)
                StatTile(label: "At the top", value: Format.hours(down.timeIntervalSince(top)), size: 20)
                StatTile(label: "Way down", value: Format.hours(end.timeIntervalSince(down)), size: 20)
            }
        }
    }
}

private extension Marks.Name {
    var label: LocalizedStringKey {
        switch self {
        case .start: "Departure"
        case .top: "Summit"
        case .down: "Start of the descent"
        case .end: "Arrival"
        }
    }

    /// As on the web page (web/src/outings.ts).
    var colour: Color {
        switch self {
        case .start: Color(red: 0.09, green: 0.64, blue: 0.29)
        case .top: Color(red: 0.88, green: 0.2, blue: 0.3)
        case .down: Color(red: 0.55, green: 0.36, blue: 0.96)
        case .end: Color(red: 0.96, green: 0.62, blue: 0.04)
        }
    }
}
