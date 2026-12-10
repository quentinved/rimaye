import Foundation
import UniformTypeIdentifiers
import VersantKit

/// The web map's tiles that an offline area keeps, and the one place that fetches them: Mapterhorn's terrain, IGN's
/// and swisstopo's photos (open data), and OpenFreeMap's names and paths. Each site allows keeping them on the phone:
/// OpenFreeMap asks for at most 3,000 tiles and 50 MB a download, 4 requests at a time and an app's own User-Agent
/// (URLSession sends "Versant/<build>"), swisstopo for at most 1,200 requests a minute. Esri's satellite pictures and
/// OpenTopoMap forbid it, so the page asks them itself and they are blank with no network.
enum Tiles {
    nonisolated static let hosts: Set<String> = ["tiles.mapterhorn.com", "data.geopf.fr", "wmts.geo.admin.ch", "tiles.openfreemap.org"]
    nonisolated static let folder = URL.applicationSupportDirectory.appending(path: "Tiles")
    /// As many requests at a time as OpenFreeMap allows: its names, and the terrain with them.
    nonisolated static let parallel = 4
    private nonisolated static let swisstopo = Pace(gap: .milliseconds(55))

    /// The site's own address of a tile the page asks for as `versant://map/net/<host>/<path>`; nil for another host.
    nonisolated static func upstream(_ url: URL) -> URL? {
        let rest = url.path(percentEncoded: true).dropFirst("/net/".count)
        guard let host = rest.split(separator: "/").first, hosts.contains(String(host)) else { return nil }
        return URL(string: "https://\(rest)" + (url.query(percentEncoded: true).map { "?\($0)" } ?? ""))
    }

    /// Where a tile is kept. Mapterhorn's terrain shares the folder of the Relief map and the peak finder.
    nonisolated static func file(_ url: URL) -> URL? {
        guard let host = url.host(), hosts.contains(host) else { return nil }
        var path = url.path(percentEncoded: false)
        if host == "tiles.mapterhorn.com" { return TerrainStore.folder.holding(String(path.dropFirst())) }
        if host == "tiles.openfreemap.org" {
            // The names are rebuilt every week in a new folder: a tile kept from an older week still serves.
            path = path.replacing(#/^/planet/[^/]+//#, with: "/planet/")
            if path == "/planet" { path = "/planet.json" }
        }
        if let query = url.query(percentEncoded: false), !query.isEmpty {
            // IGN names a tile in its query: sorted, so the same tile always lands in the same file.
            path += "/" + query.split(separator: "&").sorted().joined(separator: "&").replacing("/", with: "_")
        }
        return folder.holding(host + path)
    }

    /// The one answer of these sites that changes under the same address: the names' TileJSON, which points at
    /// this week's folder. It is asked fresh when there is network; every tile is kept as it was.
    nonisolated static func changes(_ url: URL) -> Bool {
        url.host() == "tiles.openfreemap.org" && url.path() == "/planet"
    }

    nonisolated static func type(of file: URL) -> String {
        file.lastPathComponent == "planet.json" ? "application/json"
            : UTType(filenameExtension: file.pathExtension)?.preferredMIMEType ?? "image/jpeg" // IGN's files have no extension
    }

    /// A tile from its site, as it answers. `paced`: for a download, spaced out under swisstopo's fair-use rate.
    nonisolated static func fetch(_ url: URL, paced: Bool = false) async -> (Data, HTTPURLResponse)? {
        if paced, url.host() == "wmts.geo.admin.ch" { await swisstopo.wait() }
        var request = URLRequest(url: url)
        request.timeoutInterval = 20
        guard let (data, response) = try? await URLSession.shared.data(for: request),
              let http = response as? HTTPURLResponse else { return nil }
        return (data, http)
    }

    /// Puts a tile on the phone. True when it is there afterwards, or when the site has none to give (past the
    /// edge of its pictures, or past the zoom where its terrain detail stops).
    nonisolated static func keep(_ url: URL) async -> Bool {
        guard let file = file(url) else { return false }
        if FileManager.default.fileExists(atPath: file.path) { return true }
        guard let (data, response) = await fetch(url, paced: true) else { return false }
        if [204, 400, 404].contains(response.statusCode) { return true }
        guard response.statusCode == 200 else { return false }
        return store(data, at: file)
    }

    @discardableResult
    nonisolated static func store(_ data: Data, at file: URL) -> Bool {
        try? FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        return (try? data.write(to: file, options: .atomic)) != nil
    }
}

/// Requests spaced by at least `gap`, however many ask at once.
private actor Pace {
    let gap: Duration
    private var next = ContinuousClock.now

    init(gap: Duration) { self.gap = gap }

    func wait() async {
        let now = ContinuousClock.now
        let at = max(next, now)
        next = at + gap
        if at > now { try? await Task.sleep(until: at) }
    }
}
