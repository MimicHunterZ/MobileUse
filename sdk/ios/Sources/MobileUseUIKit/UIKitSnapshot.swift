#if DEBUG && os(iOS)
import MobileUseCore
import MobileUseProtocol
import SwiftUI
import UIKit

private protocol SwiftUIHost {}
extension _UIHostingView: SwiftUIHost {}

@MainActor
extension MobileUseUIKit {
    package static func screenInfo(scene: UIWindowScene?) -> ScreenInfo {
        let screen = scene?.screen ?? UIScreen.main
        let rotation: Int = switch scene?.interfaceOrientation {
        case .landscapeRight: 90
        case .portraitUpsideDown: 180
        case .landscapeLeft: 270
        default: 0
        }
        return ScreenInfo(
            width: Int(screen.bounds.width), height: Int(screen.bounds.height),
            unit: .pt, scale: screen.scale, rotation: rotation
        )
    }

    package static func getTree(_ params: UiGetTreeParams) throws -> UiGetTreeResult {
        try Task.checkCancellation()
        let app = UIApplication.shared
        guard app.applicationState == .active else {
            throw CaptureError(.appNotForeground, "App is not active")
        }
        let scenes = app.connectedScenes.compactMap { $0 as? UIWindowScene }
            .filter { $0.session.role == .windowApplication && $0.activationState == .foregroundActive }
        guard scenes.count <= 1 else {
            throw CaptureError(.ambiguous, "Multiple foreground application scenes")
        }

        let scene = scenes.first
        let windows: [UIWindow]
        if let scene {
            windows = scene.windows
        } else if let window = app.delegate?.window ?? nil, window.windowScene == nil {
            windows = [window]
        } else {
            throw CaptureError(.appNotForeground, "No active application scene")
        }
        let visible = windows.filter { !$0.isHidden && $0.alpha > 0 && !$0.bounds.isEmpty }
            .sorted { $0.windowLevel < $1.windowLevel }
        guard let first = visible.first else {
            throw CaptureError(.appNotForeground, "No visible application windows")
        }

        let reader = SnapshotReader(screen: first.screen, includeHidden: params.includeHidden ?? true)
        let roots = try visible.compactMap { try reader.visit($0, clip: first.screen.bounds) }
        let pages = try visible.compactMap(\.rootViewController).compactMap { try reader.page($0) }
        return UiGetTreeResult(screen: screenInfo(scene: scene), maxLocalId: reader.lastID, roots: roots, pages: pages)
    }
}

@MainActor
private final class SnapshotReader {
    let screen: UIScreen
    let includeHidden: Bool
    private(set) var lastID = 0
    private var views: [ObjectIdentifier: Int] = [:]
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
        var children = try controller.children.compactMap { try page($0) }
        if let modal = controller.presentedViewController, let child = try page(modal) {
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

    func visit(_ view: UIView, clip: CGRect) throws -> RawNode? {
        try Task.checkCancellation()
        guard !(view is any SwiftUIHost) else {
            throw CaptureError(.unsupported, "SwiftUI snapshot capture is not supported")
        }
        let hidden = view.isHidden || view.alpha == 0
        guard includeHidden || !hidden else { return nil }
        let id = issueID()
        views[ObjectIdentifier(view)] = id
        let frame = view.convert(view.bounds, to: screen.coordinateSpace)
        let childClip = view.clipsToBounds ? clip.intersection(frame) : clip
        let children = try view.subviews.compactMap { try visit($0, clip: childClip) }

        let control = view as? UIControl
        let field = view as? UITextField
        let toggle = view as? UISwitch
        let scroll = view as? UIScrollView
        var actions: [NodeActionKind] = []
        if let control, !(control is UITextInput),
           !control.allControlEvents.intersection([.primaryActionTriggered, .touchUpInside]).isEmpty {
            actions.append(.click)
        }
        if let field, field.isEnabled && field.isUserInteractionEnabled { actions.append(.setText) }
        if let scroll, scroll.isScrollEnabled {
            let inset = scroll.adjustedContentInset
            if scroll.contentSize.width + inset.left + inset.right > scroll.bounds.width ||
                scroll.contentSize.height + inset.top + inset.bottom > scroll.bounds.height {
                actions.append(.scroll)
            }
        }
        let text = (view as? UILabel)?.text ?? (view as? UIButton)?.currentTitle ?? field?.text
        let secure = field?.isSecureTextEntry == true
        return RawNode(
            id: id, className: NSStringFromClass(type(of: view)), simpleName: String(describing: type(of: view)),
            role: toggle == nil ? nil : "switch", text: secure ? nil : text, label: view.accessibilityLabel,
            hint: field?.placeholder ?? view.accessibilityHint, value: secure ? nil : view.accessibilityValue,
            testId: view.accessibilityIdentifier,
            bounds: Rect(x: frame.minX, y: frame.minY, width: frame.width, height: frame.height),
            state: NodeState(
                enabled: control?.isEnabled ?? true, checked: toggle?.isOn, selected: control?.isSelected,
                focused: field?.isFirstResponder, scrollable: scroll == nil ? nil : true
            ),
            visibility: hidden ? .hidden(.init()) : offscreen(frame, clip: clip),
            actions: actions, origin: MobileUseUIKit.providerId, children: children.isEmpty ? nil : children
        )
    }

    private func offscreen(_ frame: CGRect, clip: CGRect) -> NodeVisibility? {
        guard !frame.isEmpty, !frame.intersects(clip) else { return nil }
        let direction: OffscreenDirection?
        if clip.isNull { direction = nil }
        else if frame.maxY <= clip.minY { direction = .above }
        else if frame.minY >= clip.maxY { direction = .below }
        else if frame.maxX <= clip.minX { direction = .left }
        else if frame.minX >= clip.maxX { direction = .right }
        else { direction = nil }
        return .offscreen(.init(direction: direction))
    }
}
#endif
