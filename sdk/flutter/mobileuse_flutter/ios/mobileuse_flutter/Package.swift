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

// The Flutter 3.35 toolchain supplies Flutter through Xcode build settings.
// Check the injected sibling package before resolving the plugin symlink.
let frameworkManifest = URL(fileURLWithPath: #filePath)
    .deletingLastPathComponent()
    .deletingLastPathComponent()
    .appendingPathComponent("FlutterFramework/Package.swift")
let hasFrameworkPackage = FileManager.default.fileExists(atPath: frameworkManifest.path)
let frameworkPackages: [Package.Dependency] = hasFrameworkPackage
    ? [.package(name: "FlutterFramework", path: "../FlutterFramework")] : []

let package = Package(
    name: "mobileuse_flutter",
    platforms: [
        .iOS(.v15),
    ],
    products: [
        .library(name: "mobileuse-flutter", targets: ["mobileuse_flutter"]),
    ],
    dependencies: frameworkPackages + [
        .package(name: "MobileUse", path: repoRoot),
    ],
    targets: [
        .target(
            name: "MobileUseFlutterObjC",
            dependencies: hasFrameworkPackage
                ? [.product(name: "FlutterFramework", package: "FlutterFramework")] : [],
            publicHeadersPath: "include"
        ),
        .target(
            name: "mobileuse_flutter",
            dependencies: [
                .product(name: "MobileUse", package: "MobileUse"),
                .product(name: "MobileUseProtocol", package: "MobileUse"),
                "MobileUseFlutterObjC",
            ] + (hasFrameworkPackage
                ? [.product(name: "FlutterFramework", package: "FlutterFramework")] : [])
        ),
    ]
)
