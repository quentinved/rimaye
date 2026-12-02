import CoreLocation
import WebKit

/// The map page's `navigator.geolocation`, answered from the phone's own location. Left to WebKit, the page asks in
/// a web alert naming "map", again after every load, though the app already has the permission.
final class PageLocation: NSObject, WKScriptMessageHandlerWithReply, CLLocationManagerDelegate {
    static let handler = "geo"
    weak var view: WKWebView?
    private let manager = CLLocationManager()
    /// The page is waiting for positions (a watch, or a single fix not given yet).
    private var wanted = false
    /// The Map tab is out of sight: the GPS rests until it is back.
    private var paused = false

    override init() {
        super.init()
        manager.delegate = self
        manager.desiredAccuracy = kCLLocationAccuracyBest
    }

    func pause() {
        paused = true
        manager.stopUpdatingLocation()
    }

    func resume() {
        paused = false
        if wanted { manager.startUpdatingLocation() }
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping @MainActor @Sendable (Any?, String?) -> Void) {
        switch message.body as? String {
        case "state":
            return replyHandler(state, nil)
        case "start":
            wanted = true
            switch manager.authorizationStatus {
            case .notDetermined: manager.requestWhenInUseAuthorization()
            case .denied, .restricted: refuse()
            default:
                // What the phone already knows answers at once; the GPS sharpens it after.
                if let last = manager.location, last.timestamp.timeIntervalSinceNow > -120 { send(last) }
            }
            if wanted, !paused { manager.startUpdatingLocation() }
        case "stop":
            wanted = false
            manager.stopUpdatingLocation()
        default:
            break
        }
        replyHandler(nil, nil)
    }

    func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        if wanted, state == "denied" { refuse() }
    }

    func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        if let last = locations.last { send(last) }
    }

    func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
        // Only a refusal is final; any other failure is followed by the next try.
        if (error as? CLError)?.code == .denied { refuse() }
    }

    private var state: String {
        switch manager.authorizationStatus {
        case .authorizedWhenInUse, .authorizedAlways: "granted"
        case .denied, .restricted: "denied"
        default: "prompt"
        }
    }

    private func send(_ fix: CLLocation) {
        let position: [String: Any] = [
            "latitude": fix.coordinate.latitude, "longitude": fix.coordinate.longitude, "accuracy": fix.horizontalAccuracy,
            "altitude": fix.verticalAccuracy > 0 ? fix.altitude : NSNull(),
            "altitudeAccuracy": fix.verticalAccuracy > 0 ? fix.verticalAccuracy : NSNull(),
            "heading": fix.course >= 0 ? fix.course : NSNull(), "speed": fix.speed >= 0 ? fix.speed : NSNull(),
            "timestamp": fix.timestamp.timeIntervalSince1970 * 1000,
        ]
        view?.callAsyncJavaScript("window.__versantGeo?.fix(position)", arguments: ["position": position], in: nil, in: .page)
    }

    private func refuse() {
        wanted = false
        manager.stopUpdatingLocation()
        view?.callAsyncJavaScript("window.__versantGeo?.fail(1, 'Location access is off for Versant in Settings')",
                                  arguments: [:], in: nil, in: .page)
    }

    /// Run before the page's own scripts, so the map's locate button never meets WebKit's geolocation.
    static let script = WKUserScript(source: """
    (() => {
      const ask = (m) => webkit.messageHandlers.geo.postMessage(m);
      const codes = { PERMISSION_DENIED: 1, POSITION_UNAVAILABLE: 2, TIMEOUT: 3 };
      const watches = new Map();
      let next = 1;
      const stopIfIdle = () => { if (!watches.size) ask('stop'); };
      window.__versantGeo = {
        fix(p) {
          const position = { coords: { ...p, toJSON: () => p }, timestamp: p.timestamp, toJSON: () => p };
          for (const [id, w] of watches) {
            if (w.once) watches.delete(id);
            w.ok(position);
          }
          stopIfIdle();
        },
        fail(code, message) {
          for (const w of watches.values()) w.fail?.({ code, message, ...codes });
          watches.clear();
        },
      };
      const watch = (ok, fail, options, once) => {
        const id = next++;
        watches.set(id, { ok, fail, once });
        if (once && Number.isFinite(options?.timeout))
          setTimeout(() => {
            if (!watches.delete(id)) return;
            fail?.({ code: 3, message: 'No position in time', ...codes });
            stopIfIdle();
          }, options.timeout);
        ask('start');
        return id;
      };
      const geolocation = {
        getCurrentPosition: (ok, fail, options) => void watch(ok, fail, options, true),
        watchPosition: (ok, fail, options) => watch(ok, fail, options, false),
        clearWatch: (id) => { watches.delete(id); stopIfIdle(); },
      };
      Object.defineProperty(navigator, 'geolocation', { value: geolocation, configurable: true });
      const permissions = navigator.permissions;
      if (permissions) {
        const query = permissions.query.bind(permissions);
        permissions.query = (what) => what?.name === 'geolocation'
          ? ask('state').then((state) => ({ state, onchange: null, addEventListener() {}, removeEventListener() {} }))
          : query(what);
      }
    })();
    """, injectionTime: .atDocumentStart, forMainFrameOnly: true)
}
