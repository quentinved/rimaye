import Foundation

public extension URL {
    /// `rest` under this folder, or nil when it climbs out of it: an address that holds "..%2F" must not reach the
    /// app's other files.
    func holding(_ rest: String) -> URL? {
        let file = appending(path: rest)
        let root = standardizedFileURL.path(percentEncoded: false)
        let inside = file.standardizedFileURL.path(percentEncoded: false).hasPrefix(root.hasSuffix("/") ? root : root + "/")
        return inside ? file : nil
    }
}
