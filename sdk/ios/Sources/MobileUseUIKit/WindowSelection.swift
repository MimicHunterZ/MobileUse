#if DEBUG && ((os(iOS) && targetEnvironment(simulator)) || MOBILEUSE_REPLAY)
import Foundation
#if !MOBILEUSE_SINGLE_MODULE
import MobileUseCore
#endif

@MainActor
protocol WindowReading {
    var windowClass: String { get }
    var sceneID: String? { get }
    var level: CGFloat { get }
    var alpha: CGFloat { get }
    var bounds: CGRect { get }
    var isHidden: Bool { get }
}

extension WindowReading {
    var visibleForSnapshot: Bool { !isHidden && alpha > 0 && !bounds.isEmpty }
}

@MainActor
protocol WindowSceneReading {
    associatedtype Window: WindowReading
    var applicationRole: Bool { get }
    var foregroundActive: Bool { get }
    var windows: [Window] { get }
}

// Do not enumerate scenes while the application is inactive. Only consult
// the legacy delegate when there are no active application scenes.
@MainActor
func selectWindows<Scene: WindowSceneReading>(
    active: Bool, scenes: @autoclosure () -> [Scene], delegate: @autoclosure () -> Scene.Window?
) throws -> [Scene.Window] {
    guard active else { throw CaptureError(.appNotForeground, "App is not active") }
    let foreground = scenes().filter { $0.applicationRole && $0.foregroundActive }
    let candidates = foreground.map { $0.windows.filter { $0.visibleForSnapshot } }.filter { windows in
        // Keep the editing overlay for occlusion but never qualify a scene on it alone.
        windows.contains { $0.windowClass != "UITextEffectsWindow" }
    }
    guard candidates.count <= 1 else {
        let ids = candidates.compactMap { $0.first?.sceneID }.sorted()
        throw CaptureError(.ambiguous, "Multiple foreground application scenes: \(ids.joined(separator: ", "))")
    }
    if let visible = candidates.first { return visible.sorted { $0.level < $1.level } }
    if foreground.isEmpty, let window = delegate(), window.sceneID == nil, window.visibleForSnapshot {
        return [window]
    }
    throw CaptureError(.appNotForeground, "No visible foreground application windows")
}
#endif
