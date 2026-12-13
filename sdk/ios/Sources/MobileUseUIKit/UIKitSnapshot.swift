#if DEBUG && os(iOS)
import MobileUseCore
import MobileUseProtocol
import UIKit

@MainActor
extension MobileUseUIKit {
    package static func screenInfo(scene: UIWindowScene?) -> ScreenInfo {
        screenInfo(scene: scene, screen: scene?.screen ?? UIScreen.main, origin: .zero)
    }

    private static func screenInfo(scene: UIWindowScene?, screen: UIScreen, origin: CGPoint) -> ScreenInfo {
        let orientation: UIInterfaceOrientation?
        if #available(iOS 16, *) {
            orientation = scene?.effectiveGeometry.interfaceOrientation
        } else {
            orientation = scene?.interfaceOrientation
        }
        let rotation: Int = switch orientation {
        case .landscapeRight: 90
        case .portraitUpsideDown: 180
        case .landscapeLeft: 270
        default: 0
        }
        return ScreenInfo(
            width: Int(screen.bounds.width), height: Int(screen.bounds.height),
            unit: .pt, scale: screen.scale, rotation: rotation,
            windowOrigin: origin == .zero ? nil : Point(x: origin.x, y: origin.y)
        )
    }

    package static func getTree(_ params: UiGetTreeParams) throws -> UiGetTreeResult {
        #if MOBILEUSE_PERFORMANCE
        let started = DispatchTime.now().uptimeNanoseconds
        defer {
            let duration = DispatchTime.now().uptimeNanoseconds - started
            FileHandle.standardOutput.write(Data("capture \(duration)\n".utf8))
        }
        #endif
        try Task.checkCancellation()
        let app = UIApplication.shared
        guard app.applicationState == .active else {
            throw CaptureError(.appNotForeground, "App is not active")
        }
        let scenes = app.connectedScenes.compactMap { $0 as? UIWindowScene }
            .filter { $0.session.role == .windowApplication && $0.activationState == .foregroundActive }
        let candidates = scenes.map { $0.windows.filter(isVisible) }.filter { !$0.isEmpty }
        guard candidates.count <= 1 else {
            let ids = candidates.compactMap { $0.first?.windowScene?.session.persistentIdentifier }.sorted()
            throw CaptureError(.ambiguous, "Multiple foreground application scenes: \(ids.joined(separator: ", "))")
        }

        let windows: [UIWindow]
        if let visible = candidates.first {
            windows = visible.sorted { $0.windowLevel < $1.windowLevel }
        } else if scenes.isEmpty, let window = app.delegate?.window ?? nil,
                  window.windowScene == nil, isVisible(window) {
            windows = [window]
        } else {
            throw CaptureError(.appNotForeground, "No visible foreground application windows")
        }

        let first = windows[0]
        let screen = first.screen
        let origin = first.convert(first.bounds, to: screen.coordinateSpace).origin
        let reader = SnapshotReader(screen: screen, includeHidden: params.includeHidden ?? true)
        let roots = try windows.compactMap {
            try reader.visit($0, source: nil, clip: screen.bounds, parentHidden: false, parent: .init(), mounts: nil)
        }
        let pages = try windows.compactMap(\.rootViewController).compactMap { try reader.page($0) }
        return UiGetTreeResult(
            screen: screenInfo(scene: first.windowScene, screen: screen, origin: origin),
            maxLocalId: reader.lastID, roots: try reader.occlusion.apply(roots, windows: windows, views: reader.views),
            pages: pages
        )
    }

    private static func isVisible(_ window: UIWindow) -> Bool {
        !window.isHidden && window.alpha > 0 && !window.bounds.isEmpty
    }
}

@MainActor
private final class SnapshotReader {
    let screen: UIScreen
    let includeHidden: Bool
    private(set) var lastID = 0
    let occlusion = Occlusion()
    private(set) var views: [ObjectIdentifier: Int] = [:]
    private let accessibility = AccessibilityElements()
    private var controllers: Set<ObjectIdentifier> = []

    init(screen: UIScreen, includeHidden: Bool) {
        self.screen = screen
        self.includeHidden = includeHidden
    }

    private func issueID() -> Int {
        lastID += 1
        return lastID
    }

    func page(_ controller: UIViewController) throws -> PageNode? {
        try Task.checkCancellation()
        guard controllers.insert(ObjectIdentifier(controller)).inserted else { return nil }
        let contained: [UIViewController]
        switch controller {
        case let tabs as UITabBarController:
            contained = [tabs.selectedViewController].compactMap { $0 }
        case let navigation as UINavigationController:
            contained = [navigation.topViewController].compactMap { $0 }
        default:
            contained = controller.children
        }
        var children = try contained.compactMap { try page($0) }
        // UIKit also returns presentations inherited from a container.
        if let modal = controller.presentedViewController, modal.presentingViewController === controller,
           let child = try page(modal) {
            children.append(child)
        }
        let root = controller.viewIfLoaded.flatMap { views[ObjectIdentifier($0)] }
        guard root != nil || !children.isEmpty else { return nil }
        return PageNode(
            id: issueID(), className: NSStringFromClass(type(of: controller)),
            simpleName: String(describing: type(of: controller)), rootId: root,
            children: children.isEmpty ? nil : children
        )
    }

    func visit(
        _ object: NSObject, source: String?, clip: CGRect, parentHidden: Bool, parent: UIKitControl.Context,
        mounts: SwiftUIMounts?
    ) throws -> RawNode? {
        try Task.checkCancellation()
        let view = object as? UIView
        let hidden = parentHidden || view?.isHidden == true || view?.alpha == 0
        guard includeHidden || !hidden else { return nil }
        let id = issueID()
        let control = UIKitControl(object, parent: parent)
        let frame: CGRect
        let testID: String?
        let childClip: CGRect
        var children: [RawNode] = []
        if let view {
            views[ObjectIdentifier(view)] = id
            testID = view.accessibilityIdentifier ?? mounts?.identifier(for: view, control: control)
            frame = view.convert(view.bounds, to: screen.coordinateSpace)
            childClip = view is UIWindow || view.clipsToBounds ? clip.intersection(frame) : clip
            let provider = try SwiftUIProvider(view, screen: screen)
            let childMounts = provider?.mounts ?? mounts
            children = try view.subviews.compactMap {
                try visit($0, source: nil, clip: childClip, parentHidden: hidden, parent: control.context, mounts: childMounts)
            }
            if let provider {
                if includeHidden, provider.mounts.hasUnresolvedAssignments {
                    throw CaptureError(.internal, "SwiftUI snapshot merge failed: native mount disappeared")
                }
                children += try provider.freeze(
                    host: view, screen: screen, clip: childClip, occlusion: occlusion, issueID: issueID
                ) { bounds, clip in
                    hidden ? .hidden(.init()) : offscreen(bounds, clip: clip)
                }
            }
        } else {
            testID = (object as? UIAccessibilityIdentification)?.accessibilityIdentifier
            frame = accessibility.frame(of: object, screen: screen)
            childClip = clip
        }
        children += try accessibility.children(of: object) { child, source in
            try visit(child, source: source, clip: childClip, parentHidden: hidden, parent: control.context, mounts: nil)
        }
        let node = RawNode(
            id: id, className: NSStringFromClass(type(of: object)), simpleName: String(describing: type(of: object)),
            role: control.state.checked == nil ? nil : "switch", text: control.text, label: control.label,
            hint: control.hint, value: control.value, testId: testID,
            bounds: Rect(x: frame.minX, y: frame.minY, width: frame.width, height: frame.height),
            state: control.state, visibility: hidden ? .hidden(.init()) : offscreen(frame, clip: clip),
            actions: control.actions, origin: view == nil ? "a11y" : MobileUseUIKit.providerId,
            source: source, children: children.isEmpty ? nil : children
        )
        if let view {
            _ = occlusion.register(node, owner: view, rect: frame.intersection(clip))
            if mounts?.attach(node, for: view) == true { return nil }
        }
        return node
    }

    private func offscreen(_ frame: CGRect, clip: CGRect) -> NodeVisibility? {
        guard !frame.isEmpty, frame.intersection(clip).isEmpty else { return nil }
        let direction: OffscreenDirection?
        if clip.isEmpty { direction = nil }
        else if frame.maxY <= clip.minY { direction = .above }
        else if frame.minY >= clip.maxY { direction = .below }
        else if frame.maxX <= clip.minX { direction = .left }
        else if frame.minX >= clip.maxX { direction = .right }
        else { direction = nil }
        return .offscreen(.init(direction: direction))
    }
}
#endif
