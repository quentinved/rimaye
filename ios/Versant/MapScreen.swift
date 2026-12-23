import Observation
import os
import SwiftUI
import VersantKit
import WebKit

/// What the native screens know about the web map, and how they talk to it: hand it a trace to show in 3D, send
/// it to a summit, and take from it the line someone chose (an itinerary or one drawn with Plan) to follow.
@Observable
final class WebMapModel {
    /// A GPX file the page just produced, read as a line to follow.
    struct Offer: Identifiable {
        let id = UUID()
        let file: URL
        let guide: Guide
    }

    /// The itinerary open in the web map, as "source/kind/id", read from the page's `?doc=`.
    private(set) var openDoc: String?
    /// The page's own GPX button was pressed: follow the line, or share the file?
    var offer: Offer?
    /// A file from the page that is not a line: the share sheet takes it.
    var download: URL?
    /// The line was asked for and the page had none.
    var noLine = false
    /// Waiting for the page to export its line.
    private(set) var taking = false
    /// The page's Offline tool was pressed: the sheet that keeps areas opens over the map.
    var keepingOffline = false
    /// The page kept on this phone is from before it could take a recording.
    var outdated = false
    /// Called with the line when it was asked for with `takeLine`.
    @ObservationIgnored var onLine: ((Guide) -> Void)?
    @ObservationIgnored let location = PageLocation()
    @ObservationIgnored fileprivate weak var view: WKWebView?
    @ObservationIgnored private var loaded = false
    @ObservationIgnored private var pending: (script: String, arguments: [String: Any], then: ((Any?) -> Void)?)?
    @ObservationIgnored private var wanted: UUID?

    /// Draws a trace on the 3D map. Asked before the page is up, it waits for it.
    func show(gpx: String, name: String) {
        // The web planner already imports GPX from a file input: hand it the file the way a person would.
        run("""
        const input = document.querySelector('#import');
        if (!input) return false;
        const files = new DataTransfer();
        files.items.add(new File([gpx], name + '.gpx', { type: 'application/gpx+xml' }));
        input.files = files.files;
        input.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
        """, ["gpx": gpx, "name": name])
    }

    /// Hands a whole recording and its cut to the page (web/src/outings.ts), to be told and published.
    func publish(_ activity: Activity, recording: Segments) {
        let detail: [String: Any] = [
            "id": activity.id.uuidString, "name": activity.name, "sport": activity.sport.rawValue,
            "followed": activity.followed ?? NSNull(),
            "marks": activity.marks.map { ["start": $0.start, "top": $0.top, "down": $0.down, "end": $0.end] } ?? NSNull(),
            "segments": recording.map { $0.map { p -> [Any] in
                [p.lon, p.lat, p.ele ?? NSNull(), p.time?.timeIntervalSince1970 ?? NSNull()]
            } },
        ]
        guard let json = try? JSONSerialization.data(withJSONObject: detail) else { return }
        // The page says it took it by keeping the event to itself.
        run("return !dispatchEvent(new CustomEvent('versant:activity', { detail: JSON.parse(json), cancelable: true }));",
            ["json": String(decoding: json, as: UTF8.self)]) { [weak self] taken in
            if taken as? Bool != true { self?.outdated = true }
        }
    }

    /// Flies the 3D map to a place, seen from a little above. The page follows its own `#zoom/lat/lon/bearing/pitch`.
    func fly(lat: Double, lon: Double) {
        run("location.hash = hash; return true;", ["hash": String(format: "#13.5/%.5f/%.5f/0/60", lat, lon)])
    }

    /// The ground worth keeping for what the map shows, nil before the page has a camera.
    var shownArea: Bounds? {
        guard let view, let hash = view.url?.fragment(), let camera = MapView(hash: hash) else { return nil }
        return camera.ground(width: view.bounds.width, height: view.bounds.height)
    }

    /// Moves the map so that all of `area` is in sight.
    func frame(_ area: Bounds) {
        let size = view?.bounds.size ?? CGSize(width: 393, height: 852)
        run("location.hash = hash; return true;", ["hash": "#" + MapView(framing: area, width: size.width, height: size.height).hash])
    }

    /// Asks the page for the line on screen: the open itinerary's, else the one drawn with Plan. The page exports
    /// it as GPX, which comes back through the download below; `noLine` turns true when nothing comes.
    func takeLine() {
        guard loaded, let view else { return noLine = true }
        let ticket = UUID()
        wanted = ticket
        taking = true
        let script = """
        const shown = (el) => el && !el.disabled && el.offsetParent !== null;
        const ofItinerary = document.querySelector('[data-action="gpx"]');
        if (shown(ofItinerary)) { ofItinerary.click(); return 'itinerary'; }
        const ofPlan = document.querySelector('#export');
        if (ofPlan) { ofPlan.click(); return 'plan'; }
        return 'none';
        """
        view.callAsyncJavaScript(script, arguments: [:], in: nil, in: .page)
        Task {
            try? await Task.sleep(for: .seconds(10)) // the page reads the altitudes of the line before it exports
            if wanted == ticket {
                wanted = nil
                taking = false
                noLine = true
            }
        }
    }

    #if DEBUG
    /// A finger dragging the panel's handle by `dy` points (up is positive), for screenshots of the panel's heights.
    func dragSheet(by dy: Double) {
        run("""
        const grab = document.querySelector('#sheet-grab');
        const box = grab.getBoundingClientRect(), x = box.left + box.width / 2, y = box.top + 12;
        const send = (type, at) => grab.dispatchEvent(new PointerEvent(type, {
            bubbles: true, clientX: x, clientY: at, pointerId: 9, pointerType: 'touch',
        }));
        send('pointerdown', y);
        for (let i = 1; i <= 8; i++) send('pointermove', y - dy * i / 8);
        send('pointerup', y - dy);
        return document.body.className;
        """, ["dy": dy])
    }

    /// A tap on the page's Tools button ("open") or on one of its tools ("sun", "avalanche"...), for screenshots.
    func tapTool(_ name: String) {
        run("document.querySelector(name === 'open' ? '.dock-fold' : `[data-tool=\"${name}\"]`)?.click(); return true;", ["name": name])
    }
    #endif

    /// The page's "Y aller": the line it sends, as GPX, is followed at once.
    fileprivate func received(line message: Any) {
        guard let message = message as? [String: Any], let gpx = message["gpx"] as? String,
              let doc = try? GPX.parse(Data(gpx.utf8)), doc.segments.contains(where: { $0.count > 1 }) else { return noLine = true }
        let title = (message["title"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? doc.name ?? String(localized: "Shared itinerary")
        onLine?(Guide(ref: message["ref"] as? String ?? openDoc ?? "line", title: title, line: doc.segments))
    }

    fileprivate func downloaded(_ url: URL) {
        let asked = wanted != nil
        wanted = nil
        taking = false
        guard let doc = try? GPX.parse(Data(contentsOf: url)) else {
            if asked { noLine = true } else { download = url }
            return
        }
        let name = doc.name ?? url.deletingPathExtension().lastPathComponent
        let guide = Guide(ref: openDoc ?? "line", title: name, line: doc.segments)
        if asked { onLine?(guide) } else { offer = Offer(file: url, guide: guide) }
    }

    fileprivate func pageLoaded() {
        loaded = true
        // The page's modules finish wiring the map a moment after the load event.
        Task {
            try? await Task.sleep(for: .seconds(1.5))
            flush()
        }
    }

    /// The page is gone and being loaded again: what is asked of it meanwhile waits, as at launch.
    fileprivate func pageLost() { loaded = false }

    fileprivate func urlChanged(_ url: URL?) {
        let doc = url.flatMap { URLComponents(url: $0, resolvingAgainstBaseURL: false) }?.queryItems?.first { $0.name == "doc" }?.value
        if doc != openDoc { openDoc = doc }
    }

    private func run(_ script: String, _ arguments: [String: Any], then: ((Any?) -> Void)? = nil) {
        pending = (script, arguments, then)
        flush()
    }

    private func flush() {
        guard loaded, let view, let pending else { return }
        self.pending = nil
        view.callAsyncJavaScript(pending.script, arguments: pending.arguments, in: nil, in: .page) { answer in
            pending.then?(try? answer.get())
        }
    }
}

/// What the map page hands over, wherever in the app it arrives: a line to follow, a file to share, or the news
/// that it has no line. Hung on the tab bar so it shows from any tab; nothing is drawn over the web map itself,
/// whose own toolbar fills the top of a phone screen.
struct MapHandOff: ViewModifier {
    @Bindable var web: WebMapModel
    let follow: (Guide) -> Void

    func body(content: Content) -> some View {
        content
            .confirmationDialog(web.offer?.guide.title ?? "",
                                isPresented: Binding(get: { web.offer != nil }, set: { if !$0 { web.offer = nil } }),
                                titleVisibility: .visible, presenting: web.offer) { offer in
                Button("Follow this line while recording") { follow(offer.guide) }
                Button("Share the GPX file") { Share.present(offer.file) }
            }
            .alert("No line to follow yet", isPresented: $web.noLine) {
                Button("OK") {}
            } message: {
                Text("On the Map tab, open an itinerary or draw a line with Plan. Then come back here and take it.")
            }
            .alert("The map needs an update", isPresented: $web.outdated) {
                Button("OK") {}
            } message: {
                Text("Open the Map tab with a network connection, then try again.")
            }
            .onChange(of: web.download) { _, file in
                if let file { Share.present(file) }
                web.download = nil
            }
    }
}

/// The share sheet, from wherever: Files, AirDrop, a watch app, another map.
enum Share {
    static func present(_ file: URL) {
        let scene = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first
        guard var top = scene?.keyWindow?.rootViewController else { return }
        while let next = top.presentedViewController { top = next }
        let sheet = UIActivityViewController(activityItems: [file], applicationActivities: nil)
        sheet.popoverPresentationController?.sourceView = top.view
        top.present(sheet, animated: true)
    }
}

/// The Versant web map, edge to edge, with a native screen when it cannot be reached.
/// The 3D map stays the web engine because no native map SDK draws terrain this detailed yet.
struct MapScreen: View {
    @Environment(AppModel.self) private var app
    let options: LaunchOptions
    let model: WebMapModel
    @State private var failure: String?
    @State private var attempt = 0

    var body: some View {
        ZStack {
            Color("LaunchBackground").ignoresSafeArea()
            WebMap(url: options.start, model: model, server: PageServer(web: options.web, server: options.server, offline: app.offline),
                   failure: $failure)
                .id(attempt) // a retry builds a fresh web view
                .ignoresSafeArea(edges: .top)
                .opacity(failure == nil ? 1 : 0)
                .onAppear { model.location.resume() }
                .onDisappear { model.location.pause() }
                .sheet(isPresented: Bindable(model).keepingOffline) { OfflineSheet(visible: model.shownArea, fromMap: true) }
            if let failure {
                ContentUnavailableView {
                    Label("Can't reach Rimaye", systemImage: "mountain.2")
                } description: {
                    Text(failure)
                } actions: {
                    Button("Try again") {
                        self.failure = nil
                        attempt += 1
                    }
                    .buttonStyle(.borderedProminent)
                    // This map is a web page. The Record tab has one that is drawn on the phone.
                    Button("Open the offline map") { app.tab = .record }
                }
            }
        }
        .statusBarShade()
    }
}

private struct WebMap: UIViewRepresentable {
    let url: URL
    let model: WebMapModel
    let server: PageServer
    @Binding var failure: String?

    func makeCoordinator() -> Coordinator { Coordinator(model: model, failure: $failure) }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.allowsInlineMediaPlayback = true
        // The page and what it asks for go through the app, which answers with no network from the areas kept here.
        config.setURLSchemeHandler(server, forURLScheme: PageServer.scheme)
        // The page's Beta sheet shows which app it runs in, and feedback says so too.
        config.applicationNameForUserAgent = "Mobile/15E148 VersantApp/\(Format.appVersion)"
        // The page's bottom panel, reshaped for a phone that has the app's tab bar under it: see the file.
        if let file = Bundle.main.url(forResource: "MapPhone", withExtension: "js"),
           let source = try? String(contentsOf: file, encoding: .utf8) {
            config.userContentController.addUserScript(WKUserScript(source: source, injectionTime: .atDocumentEnd, forMainFrameOnly: true))
        }
        config.userContentController.addUserScript(PageLocation.script)
        config.userContentController.addScriptMessageHandler(model.location, contentWorld: .page, name: PageLocation.handler)
        // The phone's taptic engine, for what the page switches on and off (MapPhone.js).
        config.userContentController.add(context.coordinator, name: "haptic")
        // The page's Offline tool (web/src/sites/phone.ts) opens the sheet that keeps the area for the days without network.
        config.userContentController.add(context.coordinator, name: "offline")
        // The page's "Y aller" (web/src/sites/phone.ts) hands its line to the Record tab, ready to start.
        config.userContentController.add(context.coordinator, name: "follow")
        #if DEBUG
        // The page's errors in the app's log: `log show --predicate 'subsystem == "com.quentinvedrenne.versant"'`.
        config.userContentController.addUserScript(WKUserScript(source: """
        const tell = (text) => webkit.messageHandlers.page.postMessage(String(text).slice(0, 2000));
        for (const level of ['error', 'warn']) {
          const was = console[level];
          console[level] = (...a) => { tell(level + ': ' + a.join(' ')); was(...a); };
        }
        addEventListener('error', (e) => tell('error: ' + e.message + ' ' + e.filename + ':' + e.lineno));
        addEventListener('unhandledrejection', (e) => tell('rejection: ' + e.reason));
        """, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        config.userContentController.add(context.coordinator, name: "page")
        #endif
        let view = WKWebView(frame: .zero, configuration: config)
        view.navigationDelegate = context.coordinator
        view.uiDelegate = context.coordinator
        view.isOpaque = false
        view.backgroundColor = .clear
        view.scrollView.bounces = false
        view.scrollView.contentInsetAdjustmentBehavior = .never // the page handles the safe areas itself
        view.allowsBackForwardNavigationGestures = false
        view.allowsLinkPreview = false // a long press on a card is not a web link to peek at
        model.location.view = view
        #if DEBUG
        view.isInspectable = true
        #endif
        context.coordinator.watch(view)
        Task {
            if let carried = await PageStorage.carry(from: url) { view.configuration.userContentController.addUserScript(carried) }
            view.load(URLRequest(url: PageServer.local(url)))
        }
        return view
    }

    func updateUIView(_ view: WKWebView, context: Context) {}

    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate, WKScriptMessageHandler {
        let model: WebMapModel
        @Binding var failure: String?
        private var urlWatch: NSKeyValueObservation?
        private var downloaded: URL?
        private var reloadedAt = Date.distantPast

        init(model: WebMapModel, failure: Binding<String?>) {
            self.model = model
            _failure = failure
        }

        func watch(_ view: WKWebView) {
            model.view = view
            // The page keeps `?doc=` in step with the open itinerary through history.replaceState.
            urlWatch = view.observe(\.url) { [model] view, _ in
                MainActor.assumeIsolated { model.urlChanged(view.url) }
            }
        }

        private let haptic = UISelectionFeedbackGenerator()

        func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
            if message.name == "offline" { return model.keepingOffline = true }
            if message.name == "follow" { return model.received(line: message.body) }
            guard message.name == "haptic" else {
                return Logger(subsystem: "com.quentinvedrenne.versant", category: "page")
                    .notice("\(String(describing: message.body), privacy: .public)")
            }
            haptic.selectionChanged()
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            model.pageLoaded()
        }

        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
            failure = error.localizedDescription
        }

        // iOS ends the page's process when memory runs short, a 3D map being heavy: without this the tab stays blank.
        // A page that dies again within the minute is left alone, or it would be loaded in a loop.
        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
            model.pageLost()
            guard Date.now.timeIntervalSince(reloadedAt) > 60 else { return }
            reloadedAt = .now
            webView.reload()
        }

        // Links out (Camptocamp, Skitour, credits) open in Safari; the map itself stays in the app.
        // The page's "GPX" buttons download a blob: without this a web view drops it silently.
        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
            if action.shouldPerformDownload || action.request.url?.scheme == "blob" { return .download }
            guard let target = action.request.url, action.navigationType == .linkActivated,
                  target.host != webView.url?.host else { return .allow }
            await UIApplication.shared.open(target)
            return .cancel
        }

        func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                     for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
            if let target = action.request.url { UIApplication.shared.open(target) } // target="_blank" links
            return nil
        }

        func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
            download.delegate = self
        }

        func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String) async -> URL? {
            let url = URL.temporaryDirectory.appending(path: suggestedFilename)
            try? FileManager.default.removeItem(at: url) // a download refuses to overwrite
            downloaded = url
            return url
        }

        func downloadDidFinish(_ download: WKDownload) {
            if let downloaded { model.downloaded(downloaded) }
        }
    }
}
