import Foundation

/// Launch flags, so any screen can be opened for a screenshot or a test:
/// `-server http://127.0.0.1:8787` (where the map and its API live), `-open c2c/route/45139` (an itinerary),
/// `-tab map|record|activities`, and in Debug builds `-demo` (sample activities in a folder of their own, the real
/// ones untouched), `-demoRecord` (a simulated recording under way), `-activity 0` (open the nth activity),
/// `-bottom` (show the end of that page), `-show3D` (send the first activity to the 3D map) and `-autostart`
/// (start recording at launch, to test the real GPS path with `dev.sh walk`), `-paused` and `-saveSheet` (the
/// simulated recording paused, with the save sheet up), `-follow c2c/route/45139` (that itinerary as the line to
/// follow; `-follow demo` the demo's line, 2 km from the viewpoint), `-pressStart` (press the Record tab's Start four
/// seconds after it shows), `-pickGuide "bel oiseau"` (the itinerary
/// search, with that text typed; a shared link is read as if pasted) and `-tabAfter record` (switch to
/// that tab after ten seconds, to see what the Record tab offers once the map has an itinerary open),
/// `-takeLine` (ask the map page for its line once it is up, as the Record tab's button does), `-web <url>` (the map
/// page alone), `-bearing 150` (where the Peaks tab looks when there is no motion sensor) and `-peak 0` (open the
/// details of the nth summit in view), and `-sheetDrag 700,-250` (drag the map page's panel up by 700 points then
/// down by 250, starting ten seconds after launch) and `-tools open,sun` (tap the map page's Tools button, then
/// its Sun tool, the same way). For the offline mode: `-keepArea` (keep the area around the position at launch: terrain, photos, names, itineraries),
/// `-offline` (behave as a phone with no network), `-style relief` (the Record map's style) and `-offlineSheet`.
/// `-cut` (with `-demo -activity 0`: the first recording was left running on the way home, and its Cut screen opens)
/// and `-publish` (the same recording handed to the map page's editor).
struct LaunchOptions {
    /// The Versant API (itinerary search and lines), and the page of the web map: one server while developing,
    /// two hosts once published.
    var server: URL
    var web: URL
    var open: String?
    var tab: AppTab
    var demo = false
    var demoRecord = false
    var activity: Int?
    var bottom = false
    var show3D = false
    var autostart = false
    var paused = false
    var saveSheet = false
    var follow: String?
    var pressStart = false
    var pickGuide: String?
    var tabAfter: AppTab?
    var takeLine = false
    var bearing: Double?
    var peak: Int?
    var sheetDrag: [Double] = []
    var offline = false
    var style: String?
    var keepArea = false
    var offlineSheet = false
    var tools: [String] = []
    var cut = false
    var publish = false

    init(arguments: [String] = ProcessInfo.processInfo.arguments) {
        func value(_ flag: String) -> String? {
            guard let i = arguments.firstIndex(of: flag), i + 1 < arguments.count else { return nil }
            return arguments[i + 1]
        }
        #if DEBUG
        let fallback = "http://127.0.0.1:8787" // the simulator shares the Mac's network
        demo = arguments.contains("-demo") || arguments.contains("-demoRecord")
        demoRecord = arguments.contains("-demoRecord")
        activity = value("-activity").flatMap(Int.init)
        bottom = arguments.contains("-bottom")
        show3D = arguments.contains("-show3D")
        autostart = arguments.contains("-autostart")
        saveSheet = arguments.contains("-saveSheet")
        paused = arguments.contains("-paused") || saveSheet
        follow = value("-follow")
        pressStart = arguments.contains("-pressStart")
        pickGuide = value("-pickGuide")
        tabAfter = value("-tabAfter").flatMap(AppTab.init(rawValue:))
        takeLine = arguments.contains("-takeLine")
        bearing = value("-bearing").flatMap(Double.init)
        peak = value("-peak").flatMap(Int.init)
        sheetDrag = (value("-sheetDrag") ?? "").split(separator: ",").compactMap { Double($0) }
        tools = (value("-tools") ?? "").split(separator: ",").map(String.init)
        offline = arguments.contains("-offline")
        style = value("-style")
        keepArea = arguments.contains("-keepArea")
        offlineSheet = arguments.contains("-offlineSheet")
        cut = arguments.contains("-cut")
        publish = arguments.contains("-publish")
        let page = fallback
        #else
        // The server gives the page and its API together, so a web deploy reaches the app without a new build.
        let fallback = "https://versant.quentinvedrenne.com"
        let page = fallback
        #endif
        server = value("-server").flatMap(URL.init(string:)) ?? URL(string: fallback)!
        web = value("-web").flatMap(URL.init(string:)) ?? value("-server").flatMap(URL.init(string:)) ?? URL(string: page)!
        open = value("-open")
        let recording = demoRecord || autostart || follow != nil || pickGuide != nil
        tab = value("-tab").flatMap(AppTab.init(rawValue:)) ?? (recording ? .record : activity != nil ? .activities : .map)
    }

    /// The page to load: the web app, on an itinerary when one is asked for.
    var start: URL {
        guard let open, var parts = URLComponents(url: web, resolvingAgainstBaseURL: false) else { return web }
        parts.queryItems = [URLQueryItem(name: "doc", value: open)]
        return parts.url ?? web
    }
}

enum AppTab: String {
    case map, record, peaks, activities
}
