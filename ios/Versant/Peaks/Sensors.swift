import AVFoundation
import CoreMotion
import Observation
import SwiftUI
import VersantKit

/// How the phone is held, from its gyroscope, accelerometer and compass fused by iOS, with north as reference.
@Observable
final class MotionFeed {
    /// Nil on a device without motion sensors (the simulator), and until the first reading.
    private(set) var attitude: Sight.Attitude?
    @ObservationIgnored private let manager = CMMotionManager()

    func start() {
        guard manager.isDeviceMotionAvailable, !manager.isDeviceMotionActive else { return }
        // True north needs the position; magnetic north is a few degrees off in the Alps and is the fallback.
        let frames = CMMotionManager.availableAttitudeReferenceFrames()
        let frame: CMAttitudeReferenceFrame = frames.contains(.xTrueNorthZVertical) ? .xTrueNorthZVertical : .xMagneticNorthZVertical
        manager.deviceMotionUpdateInterval = 1 / 30
        manager.startDeviceMotionUpdates(using: frame, to: .main) { [weak self] motion, _ in
            guard let r = motion?.attitude.rotationMatrix else { return }
            let rows = [r.m11, r.m12, r.m13, r.m21, r.m22, r.m23, r.m31, r.m32, r.m33]
            MainActor.assumeIsolated { self?.attitude = Sight.Attitude(rows: rows) }
        }
    }

    func stop() {
        manager.stopDeviceMotionUpdates()
        attitude = nil
    }
}

/// The back camera, for its picture and for how wide it sees.
@Observable
final class Camera {
    enum State { case idle, running, denied, unavailable }

    private(set) var state = State.idle
    /// Degrees seen along the long side of the picture, and the picture's long side over its short one.
    private(set) var fieldOfView = 69.0
    private(set) var aspect = 16.0 / 9
    @ObservationIgnored let session = AVCaptureSession()
    @ObservationIgnored private var configured = false
    /// False once the screen has gone away: a start still under way then leaves the camera off.
    @ObservationIgnored private var wanted = false

    func start() async {
        wanted = true
        guard state != .running else { return }
        if AVCaptureDevice.authorizationStatus(for: .video) == .notDetermined {
            _ = await AVCaptureDevice.requestAccess(for: .video)
        }
        guard AVCaptureDevice.authorizationStatus(for: .video) == .authorized else { return state = .denied }
        guard let device = AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: .back),
              let input = try? AVCaptureDeviceInput(device: device) else { return state = .unavailable }
        if !configured {
            session.beginConfiguration()
            session.sessionPreset = .high
            if session.canAddInput(input) { session.addInput(input) }
            session.commitConfiguration()
            configured = true
        }
        fieldOfView = Double(device.activeFormat.videoFieldOfView)
        let size = CMVideoFormatDescriptionGetDimensions(device.activeFormat.formatDescription)
        if size.height > 0 { aspect = Double(size.width) / Double(size.height) }
        // Starting the session blocks for a moment: not on the main thread.
        nonisolated(unsafe) let session = session
        await Task.detached { session.startRunning() }.value
        state = .running
        if !wanted { stop() }
    }

    func stop() {
        wanted = false
        guard state == .running else { return }
        nonisolated(unsafe) let session = session
        Task.detached { session.stopRunning() }
        state = .idle
    }

    /// The distance, in points, at which a portrait screen of this size shows the picture at its true angles.
    /// The picture fills the screen, so its long side covers the screen's height or more.
    func focal(width: Double, height: Double) -> Double {
        max(height, width * aspect) / 2 / tan(fieldOfView * .pi / 360)
    }
}

struct CameraPreview: UIViewRepresentable {
    let session: AVCaptureSession

    func makeUIView(context: Context) -> Preview {
        let view = Preview()
        view.preview.session = session
        view.preview.videoGravity = .resizeAspectFill
        return view
    }

    func updateUIView(_ view: Preview, context: Context) {}

    final class Preview: UIView {
        override static var layerClass: AnyClass { AVCaptureVideoPreviewLayer.self }
        // swiftlint:disable:next force_cast
        var preview: AVCaptureVideoPreviewLayer { layer as! AVCaptureVideoPreviewLayer } // layerClass makes it one

        override func layoutSubviews() {
            super.layoutSubviews()
            // The sensor is landscape; the app is portrait.
            if let connection = preview.connection, connection.isVideoRotationAngleSupported(90) { connection.videoRotationAngle = 90 }
        }
    }
}
