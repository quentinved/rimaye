// swift-tools-version: 6.0
import PackageDescription

// The logic of the Versant app, free of UIKit and CoreLocation so it tests in a second on the Mac:
// what a recording is, how its numbers are worked out, and GPX in and out.
let package = Package(
    name: "VersantKit",
    platforms: [.iOS(.v17), .macOS(.v14), .watchOS(.v10)],
    products: [.library(name: "VersantKit", targets: ["VersantKit"])],
    targets: [
        .target(name: "VersantKit"),
        .testTarget(name: "VersantKitTests", dependencies: ["VersantKit"]),
    ],
    swiftLanguageModes: [.v6]
)
