#if DEBUG
import Foundation
import VersantKit

extension AppModel {
    /// What the launch flags ask of the app once it is up: a page opened, a line followed, the map page driven
    /// as a finger would. The waits give the map page the time to load.
    func applyDebugFlags() {
        if let index = options.activity, store.activities.indices.contains(index) { activityPath = [store.activities[index].id] }
        if options.show3D, let first = store.activities.first { try? showIn3D(first) }
        if options.publish, let first = store.activities.first { try? publish(first) }
        if let ref = options.follow { // "demo": the demo's line, seen from the viewpoint 2 km away
            Task { if let guide = ref == "demo" ? Demo.guide : try? await VersantAPI.guide(ref, server: options.server) { follow(guide) } }
        }
        if options.peak != nil, options.tab == .map { // "See on the 3D map", for Mont Blanc
            Task {
                try? await Task.sleep(for: .seconds(10))
                web.fly(lat: 45.8326, lon: 6.8652)
            }
        }
        if !options.tools.isEmpty {
            Task {
                try? await Task.sleep(for: .seconds(10))
                for tool in options.tools {
                    web.tapTool(tool)
                    try? await Task.sleep(for: .seconds(1.5))
                }
            }
        }
        if !options.sheetDrag.isEmpty {
            Task {
                try? await Task.sleep(for: .seconds(10))
                for dy in options.sheetDrag {
                    web.dragSheet(by: dy)
                    try? await Task.sleep(for: .seconds(1.5))
                }
            }
        }
        if options.keepArea, let here = recorder.latest?.point, let around = Bounds(around: [here])?.grown(by: 8000) {
            Task { await offline.keep(Offline.name(for: around), around) }
        }
        if options.takeLine {
            Task {
                try? await Task.sleep(for: .seconds(12))
                web.takeLine()
            }
        }
        if let later = options.tabAfter {
            Task {
                try? await Task.sleep(for: .seconds(10))
                tab = later
            }
        }
    }
}
#endif
