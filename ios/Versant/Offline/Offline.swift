import Foundation
import Network
import Observation
import UIKit
import VersantKit

/// An area whose map is on the phone: the 3D map with its itineraries and huts, the Relief map and the peak finder
/// work there with no network.
struct OfflineArea: Codable, Identifiable, Equatable {
    var id = UUID()
    var name: String
    var bounds: Bounds
    var created: Date
    var bytes: Int
    /// How many itineraries were kept with it; nil when our server could not give them.
    var routes: Int?
}

/// What the phone keeps for the days without signal: the areas, the room they take, and whether there is
/// network right now. With none, it answers the map page's API calls from those areas.
@Observable
final class Offline {
    private(set) var areas: [OfflineArea] = []
    /// 0 to 1 while an area is being fetched.
    private(set) var progress: Double?
    var failure: String?
    private(set) var online = true
    /// Everything kept: areas, the terrain kept while browsing, and the itinerary pages opened.
    private(set) var bytes = 0
    @ObservationIgnored private let monitor = NWPathMonitor()
    @ObservationIgnored private let server: URL
    @ObservationIgnored private var catalog: OfflineCatalog?
    @ObservationIgnored private var stopping = false
    private static let list = TerrainStore.folder.appending(path: "areas.json")
    /// Each area's itineraries and huts, as `/api/area` gave them.
    private nonisolated static let packs = URL.applicationSupportDirectory.appending(path: "Areas")
    /// The itinerary pages opened with network, as `/api/doc/` gave them.
    private nonisolated static let pages = URL.applicationSupportDirectory.appending(path: "Itineraries")

    /// The most terrain one area may ask for: about 150 km across at the detail zoom.
    private static let limit = 600

    /// `server`: where `/api/area` is asked. `forced` is the launch flag that plays a phone with no network.
    init(server: URL, forced: Bool = false) {
        self.server = server
        areas = (try? JSONDecoder().decode([OfflineArea].self, from: Data(contentsOf: Self.list))) ?? []
        measure()
        if forced {
            heard(online: false)
            return
        }
        monitor.pathUpdateHandler = { [weak self] path in
            let online = path.status == .satisfied
            Task { @MainActor in self?.heard(online: online) }
        }
        monitor.start(queue: .global(qos: .utility))
    }

    private func heard(online: Bool) {
        self.online = online
        Task { await TerrainStore.shared.setOffline(!online) }
    }

    /// Fetches an area and lists it: its terrain, its photos and names, then its itineraries. An area is listed only
    /// when all its tiles are on the phone; without its itineraries (our server unreachable) it says so.
    func keep(_ name: String, _ bounds: Bounds) async {
        guard progress == nil else { return }
        guard Relief.tiles(for: bounds).count <= Self.limit else {
            failure = String(localized: "This area is too large to keep. Zoom in and try again.")
            return
        }
        failure = nil
        stopping = false
        progress = 0
        // A locked phone stops the download: the screen stays on until it is done.
        UIApplication.shared.isIdleTimerDisabled = true
        defer { UIApplication.shared.isIdleTimerDisabled = false }
        // The names' TileJSON says where this week's tiles are: asked fresh, kept for the page to read offline.
        if let (data, response) = await Tiles.fetch(Self.planet), response.statusCode == 200, let file = Tiles.file(Self.planet) {
            Tiles.store(data, at: file)
        }
        let names = Self.namesTemplate()
        let tiles = Self.tiles(for: bounds, names: names ?? Self.anyWeek)
        var done = 0, missing = 0
        // OpenFreeMap takes 4 requests at a time; the photo sites more (swisstopo's are spaced out in `Tiles.keep`).
        let hosts = Set(Self.photos.map(\.host)), isPhoto = { (url: URL) in hosts.contains(url.host() ?? "") }
        for (urls, parallel) in [(tiles.filter { !isPhoto($0) }, Tiles.parallel), (tiles.filter(isPhoto), 8)] {
            await withTaskGroup(of: Bool.self) { group in
                var waiting = urls[...]
                for _ in 0..<parallel { if !stopping, let url = waiting.popFirst() { group.addTask { await Tiles.keep(url) } } }
                for await kept in group {
                    done += 1
                    if !kept { missing += 1 }
                    progress = Double(done) / Double(tiles.count + 1) // the last step is the itineraries
                    if !stopping, let url = waiting.popFirst() { group.addTask { await Tiles.keep(url) } }
                }
            }
        }
        let id = UUID()
        let routes = stopping ? nil : await keepItineraries(of: bounds, as: id)
        progress = nil
        guard missing == 0, names != nil, !stopping else {
            try? FileManager.default.removeItem(at: Self.pack(id))
            measure()
            failure = stopping ? String(localized: "Stopped. What arrived is kept: keep the area again to finish it.")
                : String(localized: "The download stopped before the end. What arrived is kept: try again to finish it.")
            return
        }
        for old in areas where old.bounds == bounds { try? FileManager.default.removeItem(at: Self.pack(old.id)) }
        areas.removeAll { $0.bounds == bounds }
        let room = await Self.size(of: tiles.compactMap(Tiles.file) + [Self.pack(id)])
        areas.insert(OfflineArea(id: id, name: name, bounds: bounds, created: .now, bytes: room, routes: routes), at: 0)
        catalog = nil
        save()
        measure()
        if routes == nil {
            failure = String(localized: "The map of this area is kept, but not its itineraries: our server could not be reached. Keep the area again later.")
        }
    }

    /// Stops the download under way once the tiles already asked for arrive.
    func stop() { stopping = true }

    /// Takes an area off the phone, except what another area still needs.
    func remove(_ area: OfflineArea) {
        areas.removeAll { $0.id == area.id }
        let needed = Set(areas.flatMap { Self.tiles(for: $0.bounds, names: Self.anyWeek) }.compactMap(Tiles.file))
        let gone = Self.tiles(for: area.bounds, names: Self.anyWeek).compactMap(Tiles.file).filter { !needed.contains($0) }
        catalog = nil
        save()
        Task {
            await Self.delete(gone + [Self.pack(area.id)])
            forget()
        }
    }

    func removeAll() {
        areas = []
        catalog = nil
        Task {
            await Self.delete([TerrainStore.folder, Tiles.folder, Self.packs, Self.pages])
            forget()
        }
    }

    /// What the API would answer, from what the phone keeps; nil when it holds nothing for that call.
    func answer(_ url: URL) async -> Data? {
        let path = url.path()
        let query = Dictionary((URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []).map { ($0.name, $0.value ?? "") },
                               uniquingKeysWith: { $1 })
        if path.hasPrefix("/api/doc/"), let page = try? Data(contentsOf: Self.page(path)) { return page }
        if path == "/api/places" { return Self.places(query) }
        if catalog == nil {
            catalog = await Self.catalog(areas.map { ($0.bounds, Self.pack($0.id)) })
        }
        guard let catalog else { return nil }
        return await Self.answer(catalog, path, query)
    }

    /// An itinerary page opened with network, kept whole (its description, photos, latest outings) to open again
    /// without. The 300 opened last are kept.
    func keepPage(_ url: URL, _ data: Data) {
        Tiles.store(data, at: Self.page(url.path()))
        Task { await Self.trim(Self.pages, to: 300) }
    }

    /// The best known summit in an area, to call it by.
    static func name(for bounds: Bounds) -> String {
        let center = bounds.center
        let reach = center.distance(to: TrackPoint(lat: bounds.north, lon: bounds.east))
        let inside = Peak.near(center, within: reach).filter {
            $0.kind == .summit && (bounds.south...bounds.north).contains($0.lat) && (bounds.west...bounds.east).contains($0.lon)
        }
        return inside.max { ($0.routes, $0.ele) < ($1.routes, $1.ele) }?.name ?? String(localized: "Offline area")
    }

    private func keepItineraries(of bounds: Bounds, as id: UUID) async -> Int? {
        guard let data = try? await VersantAPI.area(bounds, server: server), Tiles.store(data, at: Self.pack(id)) else { return nil }
        return await Self.count(data)
    }

    private func forget() {
        measure()
        Task { await TerrainStore.shared.forget() }
    }

    private func save() {
        try? FileManager.default.createDirectory(at: TerrainStore.folder, withIntermediateDirectories: true)
        try? JSONEncoder().encode(areas).write(to: Self.list, options: .atomic)
    }

    private func measure() {
        Task { bytes = await Self.size(of: [TerrainStore.folder, Tiles.folder, Self.packs, Self.pages]) }
    }

    // MARK: What an area keeps, as the web map asks for it (web/src/map.ts: the addresses must match)

    private nonisolated static let terrain = "https://tiles.mapterhorn.com/{z}/{x}/{y}.webp"
    /// The open aerial photos, each over its own country: IGN's (Licence Ouverte) and swisstopo's (free since 2021).
    private nonisolated static let photos: [(template: String, over: Bounds, host: String)] = [
        ("https://data.geopf.fr/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=ORTHOIMAGERY.ORTHOPHOTOS&STYLE=normal"
            + "&TILEMATRIXSET=PM&FORMAT=image/jpeg&TILEMATRIX={z}&TILECOL={x}&TILEROW={y}",
         Bounds(south: 41.2, west: -5.5, north: 51.2, east: 9.8), "data.geopf.fr"),
        ("https://wmts.geo.admin.ch/1.0.0/ch.swisstopo.swissimage/default/current/3857/{z}/{x}/{y}.jpeg",
         Bounds(south: 45.75, west: 5.9, north: 47.85, east: 10.6), "wmts.geo.admin.ch"),
    ]
    private static let planet = URL(string: "https://tiles.openfreemap.org/planet")!
    /// Name tiles are kept without their week (`Tiles.file`), so any week finds the files of an area.
    private static let anyWeek = "https://tiles.openfreemap.org/planet/any/{z}/{x}/{y}.pbf"
    /// The map's three fonts (`text-font` in map.ts), over Latin, its accents, Greek and punctuation.
    private nonisolated static let glyphs = ["Noto%20Sans%20Regular", "Noto%20Sans%20Bold", "Noto%20Sans%20Italic"].flatMap { font in
        [0, 256, 512, 768, 7936, 8192, 8448].compactMap { URL(string: "https://tiles.openfreemap.org/fonts/\(font)/\($0)-\($0 + 255).pbf") }
    }

    private static func namesTemplate() -> String? {
        guard let file = Tiles.file(planet), let data = try? Data(contentsOf: file),
              let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return nil }
        return (json["tiles"] as? [String])?.first
    }

    /// Every tile an area keeps. Terrain: every zoom over it, so the map has its ground from far out, with the Relief
    /// map's. Photos: down to zoom 16 (about 1.6 m a pixel in the Alps), coarser for a larger area, 8,000 tiles a
    /// country at most. Names: down to zoom 14, 1,500 tiles at most, inside OpenFreeMap's 3,000 tiles and 50 MB.
    private nonisolated static func tiles(for area: Bounds, names: String) -> [URL] {
        func urls(_ template: String, _ tiles: some Sequence<TileID>) -> [URL] {
            tiles.compactMap {
                URL(string: template.replacing("{z}", with: "\($0.z)").replacing("{x}", with: "\($0.x)").replacing("{y}", with: "\($0.y)"))
            }
        }
        var all = urls(terrain, Set(Relief.tiles(for: area) + area.pyramid(6...11, budget: .max)))
        for (template, country, _) in photos {
            if let part = area.clipped(to: country) { all += urls(template, part.pyramid(8...16, budget: 8000)) }
        }
        return all + urls(names, area.pyramid(6...14, budget: 1500)) + glyphs
    }

    // MARK: Off the main thread: a pack is megabytes of JSON, an area thousands of files

    private nonisolated static func pack(_ id: UUID) -> URL { packs.appending(path: "\(id.uuidString).json") }

    private nonisolated static func page(_ path: String) -> URL {
        pages.appending(path: path.dropFirst("/api/doc/".count).replacing("/", with: "_") + ".json")
    }

    @concurrent private nonisolated static func catalog(_ areas: [(Bounds, URL)]) async -> OfflineCatalog? {
        let packs = areas.compactMap { bounds, file in (try? Data(contentsOf: file)).map { (bounds: bounds, data: $0) } }
        return packs.isEmpty ? nil : OfflineCatalog(areas: packs)
    }

    @concurrent private nonisolated static func answer(_ catalog: OfflineCatalog, _ path: String, _ query: [String: String]) async -> Data? {
        catalog.answer(path: path, query: query)
    }

    @concurrent private nonisolated static func count(_ data: Data) async -> Int? {
        ((try? JSONSerialization.jsonObject(with: data)) as? [String: Any])?["routes"].flatMap { $0 as? [Any] }?.count
    }

    /// Bytes in these files, or in every file under these folders.
    @concurrent private nonisolated static func size(of urls: [URL]) async -> Int {
        let manager = FileManager.default
        return urls.reduce(0) { total, url in
            let inside = manager.enumerator(at: url, includingPropertiesForKeys: [.fileSizeKey])?.allObjects as? [URL] ?? []
            return total + (inside.isEmpty ? [url] : inside).reduce(0) { $0 + ((try? $1.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0) }
        }
    }

    @concurrent private nonisolated static func delete(_ urls: [URL]) async {
        for url in urls { try? FileManager.default.removeItem(at: url) }
    }

    /// Keeps the `count` files of a folder changed last.
    @concurrent private nonisolated static func trim(_ folder: URL, to count: Int) async {
        let files = (try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: [.contentModificationDateKey])) ?? []
        guard files.count > count else { return }
        let date = { (url: URL) in (try? url.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast }
        for old in files.sorted(by: { date($0) > date($1) }).dropFirst(count) { try? FileManager.default.removeItem(at: old) }
    }

    /// The search box with no network: the places bundled with the app (`Peak.all`), as `/api/places` lists them.
    /// `q`: names holding the text, those starting with it and the best known first; `lon`/`lat` alone: within ~500 m.
    private static func places(_ query: [String: String]) -> Data? {
        let limit = min(max(Int(query["limit"] ?? "") ?? 8, 1), 30)
        let fold = { (name: String) in name.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: nil) }
        let text = fold(query["q"] ?? "").trimmingCharacters(in: .whitespaces)
        let found: [Peak]
        if !text.isEmpty {
            let named = Peak.all.compactMap { peak -> (Peak, Int)? in
                let name = fold(peak.name)
                return name.contains(text) ? (peak, name.hasPrefix(text) ? 1 : 0) : nil
            }
            found = named.sorted { ($0.1, $0.0.routes) > ($1.1, $1.0.routes) }.map(\.0)
        } else if let lon = Double(query["lon"] ?? ""), let lat = Double(query["lat"] ?? "") {
            found = Peak.near(TrackPoint(lat: lat, lon: lon), within: 500)
        } else {
            return nil
        }
        let kinds: [Peak.Kind: String] = [.summit: "summit", .pass: "pass", .hut: "hut"]
        let list: [[String: Any]] = found.prefix(limit).map {
            ["source": "c2c", "id": $0.id, "kind": kinds[$0.kind] ?? "summit", "name": $0.name, "names": [$0.name], "elevation": $0.ele,
             "lon": $0.lon, "lat": $0.lat, "areas": NSNull(), "routes": $0.routes, "url": $0.page.absoluteString]
        }
        return try? JSONSerialization.data(withJSONObject: list)
    }
}
