import ImageIO
import MapKit
import SwiftUI
import UniformTypeIdentifiers
import VersantKit

enum MapStyle: String, CaseIterable, Identifiable {
    case satellite, standard, relief

    var id: String { rawValue }

    var label: LocalizedStringResource {
        switch self {
        case .satellite: "Satellite"
        case .standard: "Standard"
        case .relief: "Relief, works offline"
        }
    }

    var symbol: String {
        switch self {
        case .satellite: "globe.europe.africa.fill"
        case .standard: "map"
        case .relief: "mountain.2"
        }
    }
}

/// The map of the Record tab: the line to follow, the trace, the position. Apple's maps need the network; the
/// Relief style is drawn on the phone from the terrain it keeps, and needs none.
struct RecordMap: UIViewRepresentable {
    let style: MapStyle
    let guide: Guide?
    let segments: Segments
    let fix: Fix?
    let headingUp: Bool
    /// Where the line goes on from the position, or where it is when off it: what the map turns to while the GPS
    /// has no direction of travel, standing still.
    let way: Double?
    /// A line that has just been chosen is framed whole; once recording, the position leads.
    let framesGuide: Bool
    /// Recording: once, as it starts, the camera comes down to the position as a navigation app does.
    let navigating: Bool
    /// What the chips at the top and the panel at the bottom cover: the position is centred in what is left.
    let covered: UIEdgeInsets
    /// The map keeps the position centred until it is moved by hand.
    @Binding var following: Bool
    @Binding var visible: Bounds?

    static let guideColour = UIColor(red: 0.2, green: 0.62, blue: 1, alpha: 1)

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIView(context: Context) -> MKMapView {
        let map = LaidOutMap()
        map.onResize = { [coordinator = context.coordinator] in coordinator.update($0) }
        map.delegate = context.coordinator
        map.showsCompass = true
        map.register(PeakLabel.self, forAnnotationViewWithReuseIdentifier: PeakLabel.reuse)
        return map
    }

    func updateUIView(_ map: MKMapView, context: Context) {
        context.coordinator.parent = self
        context.coordinator.update(map)
    }

    final class Coordinator: NSObject, MKMapViewDelegate {
        var parent: RecordMap
        private var style: MapStyle?
        private var guide: Guide?
        private var drawn = (segments: 0, points: 0)
        private var guideLines: [MKPolyline] = []
        /// One line per segment of the trace; nil for a segment too short to draw.
        private var trace: [MKPolyline?] = []
        private var fix: Fix?
        private var wasFollowing = false
        private var wasHeadingUp = false
        /// False until the camera has been placed once: the map's own first framing can be a whole continent.
        private var framed = false
        private let position = MKPointAnnotation()
        private var placed = false
        /// The whole line was just framed and SwiftUI has not yet heard that the position stopped leading.
        private var showingGuide = false
        private var awaitsFraming = false
        private var navigating = false
        /// The distance and tilt of a recording's camera, kept until a finger changes them: the next fixes come while
        /// the camera is still on its way down, and would stop it there.
        private var held: (distance: Double, pitch: Double)?
        /// The way down, waiting for the screen around the map to settle.
        private var descent: Task<Void, Never>?
        private let flag = MKPointAnnotation()
        /// Where the line begins: with the flag at its end, it says which way the line goes.
        private let start = MKPointAnnotation()
        private var relief: ReliefOverlay?
        private static let reliefDistance = 9000.0

        init(_ parent: RecordMap) { self.parent = parent }

        func update(_ map: MKMapView) {
            if map.layoutMargins != parent.covered {
                map.layoutMargins = parent.covered
                fix = nil // placed again, in the new middle
                if descent != nil { descend(on: map) }
            }
            if !parent.following { showingGuide = false }
            if style != parent.style { apply(parent.style, to: map) }
            if guide != parent.guide {
                guide = parent.guide
                drawGuide(on: map)
                awaitsFraming = parent.framesGuide
            }
            let points = parent.segments.reduce(0) { $0 + $1.count }
            if drawn != (parent.segments.count, points) {
                // A recording only grows: fewer points is a new one.
                drawTrace(on: map, anew: parent.segments.count < drawn.segments || points < drawn.points)
                drawn = (parent.segments.count, points)
            }
            if let fix = parent.fix {
                position.coordinate = fix.coordinate
                if !placed { map.addAnnotation(position) }
                placed = true
            }
            // A camera set on a map that has no size yet lands anywhere: `LaidOutMap` calls back when it has one.
            guard !map.bounds.isEmpty else { return }
            if awaitsFraming {
                awaitsFraming = false
                if frameGuide(on: map) { return remember() }
            }
            // Waits for a position: a recording can start before the GPS has one.
            if navigating != parent.navigating, parent.fix != nil {
                navigating = parent.navigating
                held = nil
                descent?.cancel()
                descent = nil
                if navigating {
                    showingGuide = false
                    // Further and flatter than a car's: in steep ground MapKit's 3D terrain draws the position below
                    // where the camera aims (at the foot of the Emosson dam, 170 points at 45°; from 900 m at 60°
                    // it fell out of sight under the panel).
                    held = style == .relief ? (Self.reliefDistance, 0) : (1400, 45)
                    descend(on: map)
                    return remember()
                }
            }
            let moved = fix != parent.fix, turned = wasHeadingUp != parent.headingUp
            if parent.following, !showingGuide, descent == nil, moved || turned || !wasFollowing { follow(on: map, animated: framed) }
            remember()
        }

        /// Comes down once the panel has folded and the banner is up: a flight that is aimed again while the margins
        /// change, the camera still far up, lands away from the position.
        private func descend(on map: MKMapView) {
            descent?.cancel()
            descent = Task { @MainActor in
                try? await Task.sleep(for: .milliseconds(350))
                guard !Task.isCancelled else { return }
                descent = nil
                if parent.following { follow(on: map, animated: true) }
            }
        }

        private func remember() {
            fix = parent.fix
            wasFollowing = parent.following
            wasHeadingUp = parent.headingUp
        }

        private func apply(_ next: MapStyle, to map: MKMapView) {
            held = nil
            if let relief {
                map.removeOverlay(relief)
                map.removeAnnotations(map.annotations.filter { $0 is PeakPin })
                self.relief = nil
            }
            switch next {
            case .satellite: map.preferredConfiguration = MKHybridMapConfiguration(elevationStyle: .realistic)
            case .standard: map.preferredConfiguration = MKStandardMapConfiguration(elevationStyle: .realistic)
            case .relief:
                map.preferredConfiguration = MKStandardMapConfiguration(elevationStyle: .flat)
                let overlay = ReliefOverlay()
                map.insertOverlay(overlay, at: 0, level: .aboveLabels)
                relief = overlay
                // A flat sheet gains nothing from a tilt, and a tilted map asks for zooms the relief does not draw.
                // From further up, too: the terrain is a 13 m grid, soft from close.
                let flat = map.camera
                flat.pitch = 0
                flat.centerCoordinateDistance = max(flat.centerCoordinateDistance, Self.reliefDistance)
                map.camera = flat
                namePeaks(on: map)
            }
            map.isPitchEnabled = next != .relief
            // The relief is drawn from two zooms of terrain: further out there is nothing to draw.
            let far = next == .relief ? 90000 : MKMapCameraZoomDefault
            map.cameraZoomRange = MKMapView.CameraZoomRange(minCenterCoordinateDistance: MKMapCameraZoomDefault, maxCenterCoordinateDistance: far)
            style = next
        }

        private func drawGuide(on map: MKMapView) {
            map.removeOverlays(guideLines)
            map.removeAnnotations([flag, start])
            let parts = guide?.line ?? []
            // A cased line reads on snow and on forest alike.
            guideLines = parts.map { Self.line($0, "casing") } + parts.map { Self.line($0, "guide") }
            let below = trace.lazy.compactMap(\.self).first
            for line in guideLines {
                if let below { map.insertOverlay(line, below: below) } else { map.addOverlay(line, level: .aboveLabels) }
            }
            if let end = parts.last?.last {
                flag.coordinate = end.coordinate
                map.addAnnotation(flag)
            }
            if let first = parts.first?.first {
                start.coordinate = first.coordinate
                map.addAnnotation(start)
            }
        }

        /// Only the last segment grows: the ones before it stay as drawn.
        private func drawTrace(on map: MKMapView, anew: Bool) {
            if anew {
                map.removeOverlays(trace.compactMap(\.self))
                trace = []
            }
            if let last = trace.popLast() ?? nil { map.removeOverlay(last) }
            for segment in parent.segments.dropFirst(trace.count) {
                let line = segment.count > 1 ? Self.line(segment, "trace") : nil
                if let line { map.addOverlay(line, level: .aboveLabels) }
                trace.append(line)
            }
        }

        private static func line(_ points: [TrackPoint], _ kind: String) -> MKPolyline {
            let coordinates = points.map(\.coordinate)
            let polyline = MKPolyline(coordinates: coordinates, count: coordinates.count)
            polyline.title = kind
            return polyline
        }

        /// Shows the whole line. The position stops leading, or the next fix would take the map back to it.
        private func frameGuide(on map: MKMapView) -> Bool {
            let lines = map.overlays.compactMap { $0 as? MKPolyline }.filter { $0.title == "guide" }
            guard let first = lines.first else { return false }
            let rect = lines.reduce(first.boundingMapRect) { $0.union($1.boundingMapRect) }
            map.setVisibleMapRect(rect, edgePadding: UIEdgeInsets(top: 30, left: 50, bottom: 30, right: 50), animated: framed)
            framed = true
            showingGuide = true
            Task { @MainActor in self.parent.following = false }
            return true
        }

        private func follow(on map: MKMapView, animated: Bool) {
            guard let fix = parent.fix else { return }
            let now = map.camera
            let heading = parent.headingUp ? fix.course ?? parent.way ?? now.heading : wasHeadingUp ? 0 : now.heading
            let first: (distance: Double, pitch: Double) = style == .relief ? (Self.reliefDistance, 0) : (2200, 55)
            let camera = MKMapCamera(lookingAtCenter: fix.coordinate,
                                     fromDistance: held?.distance ?? (framed ? now.centerCoordinateDistance : first.distance),
                                     pitch: held?.pitch ?? (framed ? now.pitch : first.pitch), heading: heading)
            map.setCamera(camera, animated: animated)
            framed = true
        }

        /// The summits, passes and huts of the bundled list, on the relief: the map has no labels of its own.
        private func namePeaks(on map: MKMapView) {
            let region = map.region
            let center = TrackPoint(lat: region.center.latitude, lon: region.center.longitude)
            let reach = min(30000, region.span.latitudeDelta * TrackPoint.metresPerDegree / 2 * 1.5)
            let wanted = Peak.near(center, within: reach).sorted { ($0.routes, $0.ele) > ($1.routes, $1.ele) }.prefix(60)
            let shown = map.annotations.compactMap { $0 as? PeakPin }
            let keep = Set(wanted.map(\.id))
            map.removeAnnotations(shown.filter { !keep.contains($0.peak.id) })
            let have = Set(shown.map(\.peak.id))
            map.addAnnotations(wanted.filter { !have.contains($0.id) }.map(PeakPin.init))
        }

        func mapView(_ map: MKMapView, regionWillChangeAnimated animated: Bool) {
            // A change of region that starts under a finger is the walker's, not ours.
            let byHand = map.subviews.first?.gestureRecognizers?.contains { $0.state == .began || $0.state == .ended } ?? false
            if byHand {
                held = nil
                Task { @MainActor in self.parent.following = false }
            }
        }

        func mapView(_ map: MKMapView, regionDidChangeAnimated animated: Bool) {
            let r = map.region
            let bounds = Bounds(south: r.center.latitude - r.span.latitudeDelta / 2, west: r.center.longitude - r.span.longitudeDelta / 2,
                                north: r.center.latitude + r.span.latitudeDelta / 2, east: r.center.longitude + r.span.longitudeDelta / 2)
            Task { @MainActor in self.parent.visible = bounds }
            if style == .relief { namePeaks(on: map) }
        }

        func mapView(_ map: MKMapView, rendererFor overlay: any MKOverlay) -> MKOverlayRenderer {
            if let tiles = overlay as? MKTileOverlay { return MKTileOverlayRenderer(tileOverlay: tiles) }
            guard let line = overlay as? MKPolyline else { return MKOverlayRenderer(overlay: overlay) }
            let renderer = MKPolylineRenderer(polyline: line)
            renderer.lineCap = .round
            renderer.lineJoin = .round
            switch line.title {
            case "casing": (renderer.strokeColor, renderer.lineWidth) = (.white, 7)
            case "guide": (renderer.strokeColor, renderer.lineWidth) = (RecordMap.guideColour, 4)
            default: (renderer.strokeColor, renderer.lineWidth) = (UIColor(Theme.trace), 5)
            }
            return renderer
        }

        func mapView(_ map: MKMapView, viewFor annotation: any MKAnnotation) -> MKAnnotationView? {
            if annotation is PeakPin { return map.dequeueReusableAnnotationView(withIdentifier: PeakLabel.reuse, for: annotation) }
            let view = MKAnnotationView(annotation: annotation, reuseIdentifier: nil)
            view.displayPriority = .required
            if annotation === position {
                let dot = UIView(frame: CGRect(x: 0, y: 0, width: 22, height: 22))
                dot.backgroundColor = UIColor(Theme.accent)
                dot.layer.cornerRadius = 11
                dot.layer.borderColor = UIColor.white.cgColor
                dot.layer.borderWidth = 4
                dot.layer.shadowOpacity = 0.5
                dot.layer.shadowRadius = 4
                dot.layer.shadowOffset = .zero
                view.frame = dot.frame
                view.addSubview(dot)
                view.zPriority = .max
                view.isAccessibilityElement = true
                view.accessibilityLabel = String(localized: "Your position")
            } else {
                let begins = annotation === start
                let symbol = UIImage.SymbolConfiguration(textStyle: begins ? .body : .title2).applying(
                    UIImage.SymbolConfiguration(paletteColors: [.white, RecordMap.guideColour]))
                // shortcut: the 3D satellite map leaves both marks out when it shows the whole line (the simulator,
                // iOS 18.2; Standard and Relief draw them). Draw them as overlays if a phone does the same.
                view.image = UIImage(systemName: begins ? "play.circle.fill" : "flag.checkered.circle.fill", withConfiguration: symbol)
                view.centerOffset = begins ? .zero : CGPoint(x: 0, y: -(view.image?.size.height ?? 0) / 2)
                view.isAccessibilityElement = true
                view.accessibilityLabel = begins ? String(localized: "Start of the line") : String(localized: "End of the line")
            }
            return view
        }
    }
}

/// A map that says when it gets its size, or a new one.
private final class LaidOutMap: MKMapView {
    var onResize: ((MKMapView) -> Void)?
    private var laidOut = CGSize.zero

    override func layoutSubviews() {
        super.layoutSubviews()
        guard bounds.size != laidOut else { return }
        laidOut = bounds.size
        onResize?(self)
    }
}

private final class PeakPin: NSObject, MKAnnotation {
    let peak: Peak
    var coordinate: CLLocationCoordinate2D { peak.point.coordinate }

    init(_ peak: Peak) { self.peak = peak }
}

/// A name and an altitude on the relief. MapKit hides the lesser of two that would overlap.
private final class PeakLabel: MKAnnotationView {
    static let reuse = "peak"
    private let text = UILabel()

    override init(annotation: (any MKAnnotation)?, reuseIdentifier: String?) {
        super.init(annotation: annotation, reuseIdentifier: reuseIdentifier)
        text.numberOfLines = 2
        text.textAlignment = .center
        text.backgroundColor = UIColor.white.withAlphaComponent(0.78)
        text.layer.cornerRadius = 5
        text.layer.masksToBounds = true
        addSubview(text)
        collisionMode = .rectangle
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("not built from a storyboard") }

    override var annotation: (any MKAnnotation)? {
        didSet {
            guard let peak = (annotation as? PeakPin)?.peak else { return }
            let mark = switch peak.kind {
            case .summit: "▲"
            case .pass: "⌒"
            case .hut: "⌂"
            }
            let name = NSMutableAttributedString(string: "\(mark) \(peak.name)\n",
                                                 attributes: [.font: UIFont.systemFont(ofSize: 11, weight: .bold), .foregroundColor: UIColor.black])
            name.append(NSAttributedString(string: "\(Format.metres(peak.ele)) m",
                                           attributes: [.font: UIFont.systemFont(ofSize: 10, weight: .medium), .foregroundColor: UIColor.darkGray]))
            text.attributedText = name
            let fit = text.sizeThatFits(CGSize(width: 150, height: 40))
            text.frame = CGRect(x: 0, y: 0, width: fit.width + 8, height: fit.height + 4)
            frame = text.frame
            displayPriority = MKFeatureDisplayPriority(rawValue: Float(min(999, 300 + peak.routes * 20 + Int(peak.ele) / 10)))
        }
    }
}

/// The relief as map tiles, each drawn when the map asks for it.
private nonisolated final class ReliefOverlay: MKTileOverlay, @unchecked Sendable {
    init() {
        super.init(urlTemplate: nil)
        canReplaceMapContent = true
        minimumZ = Relief.wideZoom
        maximumZ = 18
    }

    override func loadTile(at path: MKTileOverlayPath, result: @escaping (Data?, (any Error)?) -> Void) {
        nonisolated(unsafe) let result = result
        Task.detached(priority: .userInitiated) {
            result(await Self.picture(TileID(z: path.z, x: path.x, y: path.y)) ?? Self.unknown, nil)
        }
    }

    private static let size = 512

    /// Ground the phone has no terrain for.
    private static let unknown = jpeg([UInt8](repeating: 0, count: size * size * 4).enumerated().map { [38, 41, 48, 255][$0.offset % 4] })

    private static func picture(_ tile: TileID) async -> Data? {
        guard let zoom = Relief.sourceZoom(for: tile.z) else { return nil }
        let source = tile.ancestor(at: zoom), across = 1 << (tile.z - zoom), span = 512 / Double(across)
        guard let heights = await TerrainStore.shared.heights(source) else { return nil }
        // A patch a little wider than the square drawn, taking the rows and columns it lacks from the tiles
        // next door, so that slopes and contours run on across a tile's edge.
        let margin = 3, x0 = tile.x % across * 512 / across - margin, y0 = tile.y % across * 512 / across - margin
        let width = Int(span.rounded(.up)) + 2 * margin
        var near: [TileID: [Float]] = [source: heights]
        for dy in -1...1 {
            for dx in -1...1 where (dx != 0 || dy != 0) && touches(x0, width, dx) && touches(y0, width, dy) {
                let next = TileID(z: zoom, x: source.x + dx, y: source.y + dy)
                near[next] = await TerrainStore.shared.heights(next)
            }
        }
        var values = [Float](repeating: 0, count: width * width)
        for row in 0..<width {
            for col in 0..<width {
                let x = x0 + col, y = y0 + row
                let from = TileID(z: zoom, x: source.x + (x < 0 ? -1 : x > 511 ? 1 : 0), y: source.y + (y < 0 ? -1 : y > 511 ? 1 : 0))
                // No tile next door: the edge value, repeated.
                values[row * width + col] = near[from].map { $0[(y + 512) % 512 * 512 + (x + 512) % 512] }
                    ?? heights[min(511, max(0, y)) * 512 + min(511, max(0, x))]
            }
        }
        let border = max(1, size / Int(span.rounded(.up)))
        let window = Relief.window(Relief.Patch(width: width, height: width, values: values), x: Double(margin), y: Double(margin),
                                   span: span, size: size, border: border)
        return jpeg(Relief.shade(window, size: size, border: border, cell: tile.metresPerPixel))
    }

    /// Whether `count` pixels from `start` reach past the tile's own 512 on the side `step` points to.
    private static func touches(_ start: Int, _ count: Int, _ step: Int) -> Bool {
        step == 0 || (step < 0 ? start < 0 : start + count > 512)
    }

    private static func jpeg(_ rgba: [UInt8]) -> Data? {
        guard let provider = CGDataProvider(data: Data(rgba) as CFData),
              let image = CGImage(width: size, height: size, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: size * 4,
                                  space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.noneSkipLast.rawValue),
                                  provider: provider, decode: nil, shouldInterpolate: false, intent: .defaultIntent) else { return nil }
        let data = NSMutableData()
        guard let file = CGImageDestinationCreateWithData(data, UTType.jpeg.identifier as CFString, 1, nil) else { return nil }
        CGImageDestinationAddImage(file, image, [kCGImageDestinationLossyCompressionQuality: 0.85] as CFDictionary)
        return CGImageDestinationFinalize(file) ? data as Data : nil
    }
}
