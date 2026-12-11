import Foundation
import UniformTypeIdentifiers
import VersantKit
import WebKit

/// Serves the web map to its web view at `versant://map/`, so the Map tab opens with no network too: the page from its
/// host, with a copy kept on the phone for the days without one; `/api/` from our server or, with no network, from
/// the areas kept on the phone; and the tiles of `Tiles.hosts` from those areas first, then their sites.
final class PageServer: NSObject, WKURLSchemeHandler {
    static let scheme = "versant"
    private static let pages = URL.applicationSupportDirectory.appending(path: "Page")

    /// Where the page and the API really live (`LaunchOptions.web` and `.server`).
    let web: URL
    let server: URL
    let offline: Offline
    private var running: [ObjectIdentifier: Task<Void, Never>] = [:]

    init(web: URL, server: URL, offline: Offline) {
        self.web = web
        self.server = server
        self.offline = offline
    }

    /// The same page at this server's address: `https://versant.quentinvedrenne.com/?doc=c2c/route/1` → `versant://map/?doc=c2c/route/1`.
    static func local(_ url: URL) -> URL {
        var parts = URLComponents(url: url, resolvingAgainstBaseURL: false) ?? URLComponents()
        parts.scheme = scheme
        parts.host = "map"
        parts.port = nil
        if parts.path.isEmpty { parts.path = "/" }
        return parts.url ?? URL(string: "\(scheme)://map/")!
    }

    func webView(_ webView: WKWebView, start task: any WKURLSchemeTask) {
        let request = task.request
        let id = ObjectIdentifier(task)
        running[id] = Task {
            let answer = await answer(request)
            // A task the web view stopped must not be answered: WebKit raises on it.
            guard running.removeValue(forKey: id) != nil else { return }
            guard let answer, let url = request.url else {
                return task.didFailWithError(URLError(.notConnectedToInternet))
            }
            var headers = ["Access-Control-Allow-Origin": "*"]
            headers["Content-Type"] = answer.type
            task.didReceive(HTTPURLResponse(url: url, statusCode: answer.status, httpVersion: "HTTP/1.1", headerFields: headers)!)
            task.didReceive(answer.data)
            task.didFinish()
        }
    }

    func webView(_ webView: WKWebView, stop task: any WKURLSchemeTask) {
        running.removeValue(forKey: ObjectIdentifier(task))?.cancel()
    }

    private struct Answer {
        var status = 200
        var type: String?
        var data = Data()
    }

    /// Nil when there is nothing to answer: the web view then sees the network as down.
    private func answer(_ request: URLRequest) async -> Answer? {
        guard let url = request.url else { return nil }
        let path = url.path(percentEncoded: true)
        if path.hasPrefix("/net/") { return await tile(url) }
        if path.hasPrefix("/api/") { return await api(request, url) }
        return await page(request, url)
    }

    private func page(_ request: URLRequest, _ url: URL) async -> Answer? {
        var path = url.path(percentEncoded: false)
        if path.hasSuffix("/") { path += "index.html" }
        guard let kept = Self.pages.holding(String(path.dropFirst())) else { return Answer(status: 403) }
        let type = Self.type(of: kept)
        // The page itself changes with every release; the files it loads never do (their names carry their content),
        // so only the page is asked fresh when a copy is already here.
        if kept.pathExtension != "html", let data = await Self.read(kept) { return Answer(type: type, data: data) }
        if offline.online, let (data, response) = try? await VersantAPI.forward(request, to: remote(web, url), timeout: 8),
           response.statusCode == 200 {
            Tiles.store(data, at: kept)
            return Answer(type: response.value(forHTTPHeaderField: "Content-Type") ?? type, data: data)
        }
        return await Self.read(kept).map { Answer(type: type, data: $0) }
    }

    private func api(_ request: URLRequest, _ url: URL) async -> Answer {
        // A host with no API behind it (a static site) answers with its page: that is no answer, the kept areas are.
        if offline.online, let (data, response) = try? await VersantAPI.forward(request, to: remote(server, url), timeout: 20),
           response.mimeType == "application/json" {
            if response.statusCode == 200, url.path().hasPrefix("/api/doc/") { offline.keepPage(url, data) }
            return Answer(status: response.statusCode, type: response.value(forHTTPHeaderField: "Content-Type"), data: data)
        }
        if let data = await offline.answer(url) { return Answer(type: "application/json", data: data) }
        let error = offline.online ? VersantAPI.Failure.notOnline.localizedDescription
            : String(localized: "No network. The areas kept from Offline (in the map's Tools, or on the Record tab) work without it.")
        return Answer(status: 503, type: "application/json", data: (try? JSONEncoder().encode(["error": error])) ?? Data())
    }

    private func tile(_ url: URL) async -> Answer {
        guard let upstream = Tiles.upstream(url), let file = Tiles.file(upstream) else { return Answer(status: 403) }
        let fresh = Tiles.changes(upstream) && offline.online
        if !fresh, let data = await Self.read(file) { return Answer(type: Tiles.type(of: file), data: data) }
        if offline.online, let (data, response) = await Tiles.fetch(upstream) {
            return Answer(status: response.statusCode, type: response.value(forHTTPHeaderField: "Content-Type"), data: data)
        }
        if let data = await Self.read(file) { return Answer(type: Tiles.type(of: file), data: data) }
        // What a site answers past the edge of what it has: the map then draws the layer below, or the coarser terrain.
        return Answer(status: 404)
    }

    /// `url`'s path and query on the real host.
    private func remote(_ host: URL, _ url: URL) -> URL {
        var parts = URLComponents(url: host, resolvingAgainstBaseURL: false) ?? URLComponents()
        parts.percentEncodedPath = url.path(percentEncoded: true)
        parts.percentEncodedQuery = url.query(percentEncoded: true)
        return parts.url ?? host
    }

    /// Off the main thread: a 3D map in motion asks for tiles by the hundred.
    @concurrent private nonisolated static func read(_ file: URL) async -> Data? {
        try? Data(contentsOf: file)
    }

    private static func type(of file: URL) -> String {
        guard let type = UTType(filenameExtension: file.pathExtension)?.preferredMIMEType else { return "application/octet-stream" }
        return type.hasPrefix("text/") || type.hasSuffix("javascript") ? type + "; charset=utf-8" : type
    }
}

/// The page lived at its host's own address before the app served it: what it kept there (saved lines, settings) is
/// carried once to `versant://map/`, as a script that sets each key the new address does not have yet.
enum PageStorage {
    private static let carried = "pageStorageCarried"

    static func carry(from page: URL) async -> WKUserScript? {
        guard !UserDefaults.standard.bool(forKey: carried), let scheme = page.scheme, let host = page.host(),
              let origin = URL(string: "\(scheme)://\(host)\(page.port.map { ":\($0)" } ?? "")/") else { return nil }
        // A blank page at the old address reads its storage, with no network: the web views share one data store.
        let reader = WKWebView()
        let loaded = Loaded()
        reader.navigationDelegate = loaded
        reader.loadHTMLString("<html></html>", baseURL: origin)
        await loaded.wait()
        let script = "return JSON.stringify(Object.fromEntries(Object.entries(localStorage)))"
        guard let json = try? await reader.callAsyncJavaScript(script, contentWorld: .page) as? String else { return nil }
        // Only a read that worked is final: one that failed is tried again at the next launch.
        UserDefaults.standard.set(true, forKey: carried)
        guard json != "{}" else { return nil }
        return WKUserScript(source: """
        if (!localStorage.getItem('versant-carried')) {
          for (const [k, v] of Object.entries(\(json))) if (localStorage.getItem(k) === null) localStorage.setItem(k, v);
          localStorage.setItem('versant-carried', '1');
        }
        """, injectionTime: .atDocumentStart, forMainFrameOnly: true)
    }

    private final class Loaded: NSObject, WKNavigationDelegate {
        private var waiting: CheckedContinuation<Void, Never>?
        private var done = false

        func wait() async {
            if done { return }
            await withCheckedContinuation { waiting = $0 }
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { finish() }
        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: any Error) { finish() }
        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: any Error) { finish() }
        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { finish() }

        private func finish() {
            done = true
            waiting?.resume()
            waiting = nil
        }
    }
}
