#if os(watchOS)
import Foundation
import WatchConnectivity

/// The iPhone app, seen from the watch: the line chosen on the phone arrives here, a finished recording leaves.
/// Both travel as files, which the system carries when the two next meet, the apps open or not.
final class PhoneLink: NSObject, WCSessionDelegate {
    var onGuide: ((Guide) -> Void)?
    /// The iPhone has the recording with this id.
    var onDelivered: ((UUID) -> Void)?

    func start() {
        guard WCSession.isSupported() else { return }
        WCSession.default.delegate = self
        WCSession.default.activate()
    }

    func send(_ file: URL, id: UUID) {
        WCSession.default.transferFile(file, metadata: ["id": id.uuidString])
    }

    func isSending(_ id: UUID) -> Bool {
        WCSession.default.outstandingFileTransfers.contains { $0.file.metadata?["id"] as? String == id.uuidString }
    }

    /// The session is up: files can be sent.
    var onReady: (() -> Void)?

    // The system calls these off the main thread.
    nonisolated func session(_ session: WCSession, activationDidCompleteWith state: WCSessionActivationState, error: Error?) {
        guard state == .activated else { return }
        Task { @MainActor in self.onReady?() }
    }

    nonisolated func session(_ session: WCSession, didReceive file: WCSessionFile) {
        // The file is gone once this returns.
        guard let data = try? Data(contentsOf: file.fileURL) else { return }
        Task { @MainActor in
            if let guide = try? JSONDecoder().decode(Guide.self, from: data) { self.onGuide?(guide) }
        }
    }

    nonisolated func session(_ session: WCSession, didFinish transfer: WCSessionFileTransfer, error: Error?) {
        // A transfer that failed leaves the recording on the watch: the next launch sends it again.
        guard error == nil, let id = (transfer.file.metadata?["id"] as? String).flatMap(UUID.init(uuidString:)) else { return }
        Task { @MainActor in self.onDelivered?(id) }
    }
}
#endif
