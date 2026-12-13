// swift-tools-version: 6.0
import Foundation
import PackageDescription

let environment = ProcessInfo.processInfo.environment
let linkSDK = environment["LINK_MOBILEUSE"] == "1"
let checkStartup = environment["CHECK_STARTUP"] == "1"
var dependencies: [Target.Dependency] = []
if linkSDK {
    dependencies.append(.product(name: "MobileUse", package: "MobileUse"))
}
if checkStartup {
    dependencies.append("StartupCheck")
}

let package = Package(
    name: "Host",
    platforms: [.iOS(.v15)],
    dependencies: linkSDK ? [.package(name: "MobileUse", path: "../..")] : [],
    targets: [
        .executableTarget(
            name: "Host",
            dependencies: dependencies,
            swiftSettings: checkStartup ? [.define("CHECK_STARTUP")] : [],
            linkerSettings: linkSDK ? [.unsafeFlags(["-Xlinker", "-ObjC"])] : []
        ),
        .target(name: "StartupCheck", publicHeadersPath: "."),
    ]
)
