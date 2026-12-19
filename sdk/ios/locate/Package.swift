// swift-tools-version: 6.0
import Foundation
import PackageDescription

let process = Process()
let output = Pipe()
process.executableURL = URL(fileURLWithPath: "/usr/bin/xcrun")
process.arguments = ["--find", "swiftc"]
process.standardOutput = output
try process.run()
process.waitUntilExit()
let compiler = URL(fileURLWithPath: String(decoding: output.fileHandleForReading.readDataToEndOfFile(),
                                            as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines))
let host = compiler.deletingLastPathComponent().deletingLastPathComponent()
    .appendingPathComponent("lib/swift/host").path
let package = Package(
    name: "MarkViews",
    platforms: [.macOS(.v14)],
    targets: [
        .executableTarget(
            name: "MarkViews",
            swiftSettings: [.unsafeFlags(["-I", host])],
            linkerSettings: [.unsafeFlags(["-L", host, "-Xlinker", "-rpath", "-Xlinker", host])]
        )
    ]
)
