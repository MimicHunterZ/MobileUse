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
            name: "MobileUseTransport",
            dependencies: ["MobileUseProtocol", "MobileUseCore"],
            path: "sdk/ios/Sources/MobileUseTransport"
        ),
        .target(
            name: "MobileUseUIKit",
            dependencies: ["MobileUseCore", "MobileUseProtocol", "MobileUseRuntime"],
            path: "sdk/ios/Sources/MobileUseUIKit"
        ),
        .target(
            name: "MobileUse",
            dependencies: ["MobileUseCore", "MobileUseProtocol", "MobileUseTransport", "MobileUseUIKit"],
            path: "sdk/ios/Sources/MobileUse"
        ),
        .testTarget(
            name: "FlutterSnapshotDecoderTests",
            dependencies: ["MobileUse", "MobileUseProtocol"],
            path: "sdk/flutter/mobileuse_flutter/ios/mobileuse_flutter",
            exclude: [
                "Package.swift",
                "Sources/MobileUseFlutterObjC",
                "Sources/mobileuse_flutter/FlutterProvider.swift",
                "Sources/mobileuse_flutter/MobileUsePlugin.swift",
            ],
            sources: [
                "Sources/mobileuse_flutter/FlutterEvalBridge.swift",
                "Sources/mobileuse_flutter/FlutterSnapshotDecoder.swift",
                "Sources/mobileuse_flutter/GeneratedFlutterBridge.swift",
                "Tests",
            ]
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
        .testTarget(
            name: "MobileUseTransportTests",
            dependencies: ["MobileUseTransport", "MobileUseCore", "MobileUseProtocol"],
            path: "sdk/ios/Tests/MobileUseTransportTests"
        ),
        .testTarget(
            name: "MobileUseUIKitTests",
            dependencies: ["MobileUseUIKit", "MobileUseCore", "MobileUseProtocol"],
            path: "sdk/ios/Tests/MobileUseUIKitTests"
        ),
    ]
)
