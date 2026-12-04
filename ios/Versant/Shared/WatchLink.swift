import Foundation
import VersantKit
import WatchConnectivity

/// The Apple Watch app, seen from the phone: the line chosen here goes to the wrist, a recording made there comes
/// back as a GPX file. Both travel as files, which the system carries when the two next meet, the apps open or not.
final class WatchLink: NSObject, WCSessionDelegate {
    /// Keeps a recording from the watch (a GPX file); false when it could not be kept.
    var onRecording: ((URL) -> Bool)?
    /// The last line chosen, sent again when a watch shows up.
    private var guide: Guide?
    /// What the watch sent, until it is safely an activity.
    private nonisolated static let inbox = URL.applicationSupportDirectory.appending(path: "FromWatch")

    func start() {
        guard WCSession.isSupported() else { return }
        WCSession.default.delegate = self
        WCSession.default.activate()
        drain()
    }

    func send(_ guide: Guide) {
        self.guide = guide
        let session = WCSession.default
        guard WCSession.isSupported(), session.activationState == .activated, session.isWatchAppInstalled else { return }
        // A wrist draws a few hundred points; a recorded track can hold ten thousand.
        let light = Guide(ref: guide.ref, title: guide.title, line: guide.line.map { thinned($0, to: 1000) })
        let file = URL.temporaryDirectory.appending(path: "line-\(UUID().uuidString).json")
        guard (try? JSONEncoder().encode(light).write(to: file, options: .atomic)) != nil else { return }
        // Only the last line chosen matters.
        for transfer in session.outstandingFileTransfers { transfer.cancel() }
        session.transferFile(file, metadata: nil)
    }

    /// Brings in what the watch sent. A file leaves the inbox only once it is an activity, so a day that could not be
    /// kept (a full disk) is tried again at the next launch.
    private func drain() {
        let files = (try? FileManager.default.contentsOfDirectory(at: Self.inbox, includingPropertiesForKeys: nil)) ?? []
        var seen = UserDefaults.standard.stringArray(forKey: "watch.received") ?? []
        for file in files where file.pathExtension == "gpx" {
            let id = file.deletingPathExtension().lastPathComponent
            // The watch sends a recording again when it never heard that it arrived: it is kept once.
            guard seen.contains(id) || onRecording?(file) == true else { continue }
            if !seen.contains(id) { seen.append(id) }
            try? FileManager.default.removeItem(at: file)
        }
        UserDefaults.standard.set(Array(seen.suffix(50)), forKey: "watch.received")
    }

    // The system calls these off the main thread.
    nonisolated func session(_ session: WCSession, activationDidCompleteWith state: WCSessionActivationState, error: Error?) {
        resend()
    }

    /// A watch was paired, or the watch app installed, after the line was chosen.
    nonisolated func sessionWatchStateDidChange(_ session: WCSession) { resend() }

    private nonisolated func resend() {
        Task { @MainActor in
            if let guide = self.guide { self.send(guide) }
        }
    }

    nonisolated func sessionDidBecomeInactive(_ session: WCSession) {}

    /// The owner changed watch: the session starts again for the new one.
    nonisolated func sessionDidDeactivate(_ session: WCSession) { session.activate() }

    nonisolated func session(_ session: WCSession, didReceive file: WCSessionFile) {
        // The system removes the file once this returns.
        let id = (file.metadata?["id"] as? String).flatMap(UUID.init(uuidString:)) ?? UUID()
        let kept = Self.inbox.appending(path: "\(id.uuidString).gpx")
        try? FileManager.default.createDirectory(at: Self.inbox, withIntermediateDirectories: true)
        try? FileManager.default.removeItem(at: kept)
        guard (try? FileManager.default.copyItem(at: file.fileURL, to: kept)) != nil else { return }
        Task { @MainActor in self.drain() }
    }
}
