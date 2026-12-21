// swift-tools-version: 6.0
import Foundation
import PackageDescription

// Flutter symlinks plugin packages under ios/Flutter/ephemeral/Packages/.packages/.
// Resolve symlinks from #filePath so the local dependency always locates the MobileUse repo root.
let repoRoot = URL(fileURLWithPath: #filePath)
    .resolvingSymlinksInPath()
    .deletingLastPathComponent() // mobileuse_flutter
    .deletingLastPathComponent() // ios
    .deletingLastPathComponent() // mobileuse_flutter
    .deletingLastPathComponent() // flutter
    .deletingLastPathComponent() // sdk
    .deletingLastPathComponent() // MobileUse
    .path

let package = Package(
    name: "mobileuse_flutter",
    platforms: [
        .iOS(.v15),
    ],
    products: [
        .library(name: "mobileuse-flutter", targets: ["mobileuse_flutter"]),
    ],
    dependencies: [
        .package(name: "FlutterFramework", path: "../FlutterFramework"),
        .package(name: "MobileUse", path: repoRoot),
    ],
    targets: [
        .target(
            name: "MobileUseFlutterObjC",
            dependencies: [
                .product(name: "FlutterFramework", package: "FlutterFramework"),
            ],
            publicHeadersPath: "include"
        ),
        .target(
            name: "mobileuse_flutter",
            dependencies: [
                .product(name: "FlutterFramework", package: "FlutterFramework"),
                .product(name: "MobileUse", package: "MobileUse"),
                .product(name: "MobileUseProtocol", package: "MobileUse"),
                "MobileUseFlutterObjC",
            ]
        ),
    ]
)
