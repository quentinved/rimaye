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
    @ObservationIgnored var onFix: ((Fix) -> Void)?
    @ObservationIgnored private let manager = CLLocationManager()

    override init() {
        status = manager.authorizationStatus
        super.init()
        manager.delegate = self
        manager.desiredAccuracy = kCLLocationAccuracyBest
        manager.distanceFilter = kCLDistanceFilterNone // FixFilter decides what is kept
        manager.activityType = .fitness
        manager.pausesLocationUpdatesAutomatically = false // a long stop at a summit must not end the trace
    }

    var denied: Bool { status == .denied || status == .restricted }

    func start() {
        if status == .notDetermined { manager.requestWhenInUseAuthorization() }
        manager.startUpdatingLocation()
    }

    func stop() { manager.stopUpdatingLocation() }

    /// On for the length of a recording.
    func keepInBackground(_ on: Bool) {
        manager.allowsBackgroundLocationUpdates = on
        manager.showsBackgroundLocationIndicator = on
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
