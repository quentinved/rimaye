import CoreLocation
import Observation
import VersantKit

/// One reading from the GPS.
struct Fix: Equatable {
    var point: TrackPoint
    /// Horizontal accuracy in metres, negative when invalid.
    var accuracy: Double
    /// Metres per second, when the phone knows it.
    var speed: Double?
    /// The direction of travel, in degrees clockwise from north, when moving.
    var course: Double?

    var coordinate: CLLocationCoordinate2D { point.coordinate }
}

extension TrackPoint {
    var coordinate: CLLocationCoordinate2D { CLLocationCoordinate2D(latitude: lat, longitude: lon) }
}

/// The phone's GPS. Asks for "While Using" access only: with the location background mode that is enough to keep
/// recording with the phone locked, and iOS shows its blue indicator while it does.
@Observable
final class LocationFeed: NSObject, CLLocationManagerDelegate {
    private(set) var status: CLAuthorizationStatus
    /// Where the top of the phone points, in degrees clockwise from north; nil until the compass answers.
    private(set) var heading: Double?
    @ObservationIgnored var onFix: ((Fix) -> Void)?
    @ObservationIgnored private let manager = CLLocationManager()

    override init() {
        status = manager.authorizationStatus
        super.init()
        manager.delegate = self
        manager.desiredAccuracy = kCLLocationAccuracyBest
        manager.distanceFilter = kCLDistanceFilterNone // FixFilter decides what is kept
        manager.activityType = .fitness
        #if os(iOS) // a watch never pauses them by itself
        manager.pausesLocationUpdatesAutomatically = false // a long stop at a summit must not end the trace
        #endif
    }

    var denied: Bool { status == .denied || status == .restricted }

    func start() {
        if status == .notDetermined { manager.requestWhenInUseAuthorization() }
        manager.startUpdatingLocation()
    }

    func stop() { manager.stopUpdatingLocation() }

    /// The compass, for as long as something on screen points with it.
    func watchHeading(_ on: Bool) {
        guard CLLocationManager.headingAvailable() else { return }
        manager.headingFilter = 3
        if on { manager.startUpdatingHeading() } else { manager.stopUpdatingHeading() }
    }

    func locationManager(_ manager: CLLocationManager, didUpdateHeading reading: CLHeading) {
        guard reading.headingAccuracy >= 0 else { return } // a compass that needs calibrating says nothing true
        heading = reading.trueHeading >= 0 ? reading.trueHeading : reading.magneticHeading
    }

    /// On for the length of a recording.
    func keepInBackground(_ on: Bool) {
        manager.allowsBackgroundLocationUpdates = on
        #if os(iOS) // a watch has no such indicator to show
        manager.showsBackgroundLocationIndicator = on
        #endif
    }

    func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        status = manager.authorizationStatus
    }

    func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        for location in locations {
            let ele = location.verticalAccuracy > 0 ? location.altitude : nil
            let point = TrackPoint(lat: location.coordinate.latitude, lon: location.coordinate.longitude,
                                   ele: ele, time: location.timestamp)
            onFix?(Fix(point: point, accuracy: location.horizontalAccuracy, speed: location.speed >= 0 ? location.speed : nil,
                       course: location.course >= 0 ? location.course : nil))
        }
    }

    func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
        // A fix that fails is followed by the next try; a refusal arrives through the authorization callback.
    }
}
