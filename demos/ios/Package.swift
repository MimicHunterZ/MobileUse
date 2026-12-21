// swift-tools-version: 6.0
import Foundation
import PackageDescription

let environment = ProcessInfo.processInfo.environment
let linkSDK = environment["LINK_MOBILEUSE"] == "1"
let checkStartup = environment["CHECK_STARTUP"] == "1"
var settings: [SwiftSetting] = []
if let host = environment["MUSE_IOS_HOST"] {
    settings.append(.define(host))
}
var dependencies: [Target.Dependency] = []
if linkSDK {
    dependencies.append(.product(name: "MobileUse", package: "MobileUse"))
    dependencies.append(.product(name: "MobileUseProtocol", package: "MobileUse"))
}
if checkStartup {
    dependencies.append("StartupCheck")
    settings.append(.define("CHECK_STARTUP"))
}

let package = Package(
    name: "Host",
    platforms: [.iOS(.v15)],
    dependencies: linkSDK ? [.package(name: "MobileUse", path: "../..")] : [],
    targets: [
        .executableTarget(
            name: "Host",
            dependencies: dependencies,
            swiftSettings: settings,
            linkerSettings: linkSDK ? [.unsafeFlags(["-Xlinker", "-ObjC"])] : []
        ),
        .target(name: "StartupCheck", publicHeadersPath: "."),
    ]
)
