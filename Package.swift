// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "MobileUse",
    platforms: [
        .iOS(.v15),
        .macOS(.v13),
    ],
    products: [
        .library(name: "MobileUse", targets: ["MobileUse"]),
        .library(name: "MobileUseProtocol", targets: ["MobileUseProtocol"]),
        .library(name: "MobileUseCore", targets: ["MobileUseCore"]),
    ],
    targets: [
        .target(
            name: "MobileUseProtocol",
            path: "sdk/ios/Sources/MobileUseProtocol"
        ),
        .target(
            name: "MobileUseRuntime",
            path: "sdk/ios/Sources/MobileUseRuntime",
            publicHeadersPath: "include"
        ),
        .target(
            name: "MobileUseCore",
            dependencies: ["MobileUseProtocol", "MobileUseRuntime"],
            path: "sdk/ios/Sources/MobileUseCore"
        ),
        .target(
            name: "MobileUseUIKit",
            dependencies: ["MobileUseCore", "MobileUseProtocol"],
            path: "sdk/ios/Sources/MobileUseUIKit"
        ),
        .target(
            name: "MobileUse",
            dependencies: ["MobileUseCore", "MobileUseUIKit"],
            path: "sdk/ios/Sources/MobileUse"
        ),
        .testTarget(
            name: "MobileUseCoreTests",
            dependencies: ["MobileUseCore", "MobileUseProtocol"],
            path: "sdk/ios/Tests/MobileUseCoreTests"
        ),
        .testTarget(
            name: "MobileUseProtocolTests",
            dependencies: ["MobileUseProtocol"],
            path: "sdk/ios/Tests/MobileUseProtocolTests"
        ),
    ]
)
