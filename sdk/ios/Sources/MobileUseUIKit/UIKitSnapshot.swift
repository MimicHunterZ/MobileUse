#if DEBUG && ((os(iOS) && targetEnvironment(simulator)) || MOBILEUSE_REPLAY)
#if !MOBILEUSE_SINGLE_MODULE
import MobileUseCore
import MobileUseProtocol
#endif
import SwiftUI
#if canImport(UIKit)
import UIKit
#else
import Foundation
#endif

#if canImport(UIKit)
public struct UIKitUiService: UiService {
    public init() {}

    @MainActor
    public func getTree(_ params: UiGetTreeParams, registry: NodeRegistry) async throws -> UiGetTreeResult {
        try await MobileUseUIKit.getTree(params, registry: registry)
    }

    @MainActor
    public func locate(_ params: UiLocateParams, registry: NodeRegistry) throws -> UiLocateResult {
        try MobileUseUIKit.locate(registry.resolve(params.localId))
    }
}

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

    static func getTree(_ params: UiGetTreeParams, registry: NodeRegistry) async throws -> UiGetTreeResult {
        #if MOBILEUSE_PERFORMANCE
        let trace = PerformanceTrace()
        var emittedNodes = 0
        defer {
            trace.emit(nodeCount: emittedNodes)
        }
        #endif
        try Task.checkCancellation()
        if params.afterInput == true {
            _ = try activeWindows()
            try await InputFrame().wait()
        }
        let windows = try activeWindows()
        let first = windows[0]
        let screen = first.screen
        let origin = first.convert(first.bounds, to: screen.coordinateSpace).origin
        let ctx = SnapshotContext(
            registry: registry,
            includeHidden: params.includeHidden ?? true,
            adapters: adapterRunner
        )
        let reader = SnapshotReader(
            screen: screen,
            ctx: ctx,
            providers: registeredProviders
        )
        #if MOBILEUSE_PERFORMANCE
        reader.trace = trace
        #endif
        ctx.setAttachment(reader)
        let rootTraversal = reader.makeTraversal(
            screenRect: screen.bounds,
            clipRect: screen.bounds,
            parentHidden: false,
            parent: .root,
            mounts: nil,
            scrollBounds: nil,
            mountedFrame: nil
        )
        func traverse() throws -> [RawNode] {
            try windows.compactMap {
                try reader.visit($0, source: nil, traversal: rootTraversal, parent: .root, mounts: nil)
            }
        }
        let roots = try await ctx.captureRoots {
            #if MOBILEUSE_PERFORMANCE
            try trace.withOwner(.uikit, traverse)
            #else
            try traverse()
            #endif
        }
        guard UIApplication.shared.applicationState == .active else {
            throw CaptureError(.appNotForeground, "App is not active")
        }
        for id in params.targetIds ?? [] {
            guard let view = registry.resolve(id) as? UIView, !reader.mounted.contains(id) else { continue }
            let window = (view as? UIWindow) ?? view.window
            guard windows.contains(where: { $0 === window && isVisible($0) }) else {
                throw CaptureError(.notHittable, "View detached during capture")
            }
        }
        #if MOBILEUSE_PERFORMANCE
        let pages = try trace.measure(\.pagesNs) {
            try windows.compactMap(\.rootViewController).compactMap { try reader.page($0, presented: false) }
        }
        let occludedRoots = try trace.measure(\.occlusionNs) {
            try reader.occlusion.apply(roots, windows: windows, registry: registry)
        }
        emittedNodes = registry.observedCount
        #else
        let pages = try windows.compactMap(\.rootViewController).compactMap { try reader.page($0, presented: false) }
        let occludedRoots = try reader.occlusion.apply(roots, windows: windows, registry: registry)
        #endif
        return UiGetTreeResult(
            screen: screenInfo(scene: first.windowScene, screen: screen, origin: origin),
            maxLocalId: registry.maxIssuedId,
            roots: occludedRoots,
            pages: pages
        )
    }

    public static func registerOcclusion(_ node: RawNode, owner: UIView, rect: CGRect, in ctx: SnapshotContext) {
        guard let reader = ctx.attachment(for: SnapshotReader.self) else { return }
        _ = reader.occlusion.register(node, owner: owner, rect: rect)
    }
}
#endif

@MainActor
extension MobileUseUIKit {
    public static func touchGeometry(clip: CGRect) -> TouchGeometry {
        TouchGeometry(clip: Rect(clip))
    }

    public static func offscreen(_ frame: CGRect, clip: CGRect, scrollBounds: CGRect? = nil) -> NodeVisibility? {
        guard !frame.isEmpty, frame.intersection(clip).isEmpty else { return nil }
        let reference = (scrollBounds?.isEmpty == false ? scrollBounds : nil) ?? clip
        let direction: OffscreenDirection?
        if reference.isEmpty { direction = nil }
        else if frame.maxY <= reference.minY { direction = .above }
        else if frame.minY >= reference.maxY { direction = .below }
        else if frame.maxX <= reference.minX { direction = .left }
        else if frame.minX >= reference.maxX { direction = .right }
        else { direction = nil }
        return .offscreen(.init(direction: direction))
    }
}

#if canImport(UIKit)
@MainActor
extension MobileUseUIKit {
    public static func screenCoordinateSpace(in ctx: SnapshotContext) -> UICoordinateSpace {
        ctx.attachment(for: SnapshotReader.self)?.screen.coordinateSpace ?? UIScreen.main.coordinateSpace
    }

    fileprivate static func activeWindows() throws -> [UIWindow] {
        let app = UIApplication.shared
        guard app.applicationState == .active else {
            throw CaptureError(.appNotForeground, "App is not active")
        }
        let scenes = app.connectedScenes.compactMap { $0 as? UIWindowScene }
            .filter { $0.session.role == .windowApplication && $0.activationState == .foregroundActive }
        // An editing overlay can outlive the last application window. Keep
        // it in the tree for occlusion, but it cannot qualify a scene alone.
        let candidates = scenes.map { $0.windows.filter(isVisible) }.filter { windows in
            windows.contains { NSStringFromClass(type(of: $0)) != "UITextEffectsWindow" }
        }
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

        return windows
    }

    private static func isVisible(_ window: UIWindow) -> Bool {
        !window.isHidden && window.alpha > 0 && !window.bounds.isEmpty
    }
}

@MainActor
private final class InputFrame: NSObject {
    private let signal = AsyncStream<Void>.makeStream()

    func wait() async throws {
        try Task.checkCancellation()
        let center = NotificationCenter.default
        center.addObserver(self, selector: #selector(inactive), name: UIApplication.willResignActiveNotification, object: nil)
        center.addObserver(self, selector: #selector(hidden), name: UIWindow.didBecomeHiddenNotification, object: nil)
        let link = CADisplayLink(target: self, selector: #selector(tick))
        link.add(to: .main, forMode: .common)
        defer {
            link.invalidate()
            center.removeObserver(self)
        }
        for await _ in signal.stream {
            try Task.checkCancellation()
            return
        }
        try Task.checkCancellation()
        throw CaptureError(.appNotForeground, "App became inactive before the next frame")
    }

    @objc private func tick() {
        signal.continuation.yield()
        signal.continuation.finish()
    }

    @objc private func hidden() {
        if (try? MobileUseUIKit.activeWindows()) == nil { inactive() }
    }

    @objc private func inactive() {
        signal.continuation.finish()
    }
}

#endif

@MainActor
private final class AdapterChildHandle: NodeHandle {
    private weak var host: AnyObject?
    private weak var parent: AnyObject?
    private let parentHandle: AdapterChildHandle?
    private weak var child: AnyObject?

    init(host: AnyObject, parent: AnyObject, parentHandle: AdapterChildHandle?, child: AnyObject) {
        self.host = host
        self.parent = parent
        self.parentHandle = parentHandle
        self.child = child
    }

    var isAlive: Bool {
        guard parentHandle?.isAlive ?? true else { return false }
        guard let host, let parent, let child else { return false }
        if parentHandle == nil, let view = host as? UIView, view.window == nil {
            return false
        }
        return MobileUseUIKit.adapterRunner.children(of: parent).contains(where: { $0 === child })
    }

    var target: AnyObject? {
        child
    }

    var evalTarget: AnyObject? {
        child
    }
}

@MainActor
final class SnapshotReader {
    let screen: UIScreen
    let ctx: SnapshotContext
    let occlusion = Occlusion()
    #if MOBILEUSE_PERFORMANCE
    var trace: PerformanceTrace?
    #endif

    private let providers: [any NodeProvider]
    private let accessibility = AccessibilityElements()
    private(set) var mounted = Set<Int>()
    private var controllers: Set<ObjectIdentifier> = []
    private var activeParentContext: UIKitControl.Context = .root

    init(
        screen: UIScreen,
        ctx: SnapshotContext,
        providers: [any NodeProvider]
    ) {
        self.screen = screen
        self.ctx = ctx
        self.providers = providers
    }

    func makeTraversal(
        screenRect: CGRect,
        clipRect: CGRect,
        parentHidden: Bool,
        parent: UIKitControl.Context,
        mounts: SwiftUIMounts?,
        scrollBounds: CGRect?,
        mountedFrame: CGRect?
    ) -> TraversalContext {
        TraversalContext(
            screenRect: screenRect,
            clipRect: clipRect,
            parentHidden: parentHidden,
            scrollBounds: scrollBounds,
            mountedFrame: mountedFrame
        ) { [weak self] child, childTraversal in
            guard let self else { return nil }
            guard let object = child as? NSObject else { return nil }
            #if MOBILEUSE_PERFORMANCE
            return try self.withOwner(.uikit) {
                try self.visit(object, source: nil, traversal: childTraversal, parent: parent, mounts: mounts)
            }
            #else
            return try self.visit(object, source: nil, traversal: childTraversal, parent: parent, mounts: mounts)
            #endif
        }
    }

    #if MOBILEUSE_PERFORMANCE
    private func withOwner<T>(_ owner: PerformanceTrace.Owner, _ work: () throws -> T) rethrows -> T {
        guard let trace else { return try work() }
        return try trace.withOwner(owner, work)
    }
    #endif

    #if canImport(UIKit)
    func page(_ controller: UIViewController, presented: Bool) throws -> PageNode? {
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
        var children = try contained.compactMap { try page($0, presented: false) }
        // UIKit also returns presentations inherited from a container.
        if let modal = controller.presentedViewController, modal.presentingViewController === controller,
           let child = try page(modal, presented: true) {
            children.append(child)
        }
        let root = controller.viewIfLoaded.flatMap { ctx.registry.existingIdFor($0) }
        guard root != nil || !children.isEmpty else { return nil }
        let bundle = Bundle(for: type(of: controller))
        let container = (bundle == Bundle(for: UIViewController.self) ||
            bundle == Bundle(for: UIHostingController<EmptyView>.self)) &&
            (controller is UITabBarController || controller is UINavigationController ||
             controller is UISplitViewController || controller is UIPageViewController ||
             controller.viewIfLoaded is any SwiftUIDebugHost)
        return PageNode(
            id: ctx.registry.idFor(controller),
            className: NSStringFromClass(type(of: controller)),
            simpleName: simpleTypeName(type(of: controller)),
            rootId: root,
            isContainer: container ? true : nil,
            isPresented: presented ? true : nil,
            children: children.isEmpty ? nil : children
        )
    }

    #endif

    func visit(
        _ object: NSObject,
        source: String?,
        traversal: TraversalContext,
        parent: UIKitControl.Context,
        mounts: SwiftUIMounts?
    ) throws -> RawNode? {
        try Task.checkCancellation()
        guard ctx.isActive() else { return nil }
        let view = object as? UIView
        let hidden = traversal.parentHidden || view?.isHidden == true || view?.alpha == 0
        guard ctx.includeHidden || !hidden else { return nil }

        if let view, let provider = providers.first(where: { $0.claims(view) }) {
            let previousParent = activeParentContext
            activeParentContext = parent
            defer { activeParentContext = previousParent }
            #if MOBILEUSE_PERFORMANCE
            let node = try withOwner(.provider(provider.id)) {
                try provider.snapshot(mount: view, ctx: ctx, traversal: traversal)
            }
            #else
            let node = try provider.snapshot(mount: view, ctx: ctx, traversal: traversal)
            #endif
            if let node, mounts?.attach(node, for: view) == true { return nil }
            return node
        }

        return try snapshotObject(
            object,
            source: source,
            traversal: traversal,
            parent: parent,
            outerMounts: mounts,
            childMounts: mounts,
            extraChildren: { _, _ in [] }
        )
    }

    func snapshotHostView(
        _ view: UIView,
        traversal: TraversalContext,
        childMounts: SwiftUIMounts?,
        extraChildren: (CGRect, Bool) throws -> [RawNode]
    ) throws -> RawNode? {
        try snapshotObject(
            view,
            source: nil,
            traversal: traversal,
            parent: activeParentContext,
            outerMounts: nil,
            childMounts: childMounts,
            extraChildren: extraChildren
        )
    }

    private func snapshotObject(
        _ object: NSObject,
        source: String?,
        traversal: TraversalContext,
        parent: UIKitControl.Context,
        outerMounts: SwiftUIMounts?,
        childMounts: SwiftUIMounts?,
        extraChildren: (CGRect, Bool) throws -> [RawNode]
    ) throws -> RawNode? {
        let view = object as? UIView
        let hidden = traversal.parentHidden || view?.isHidden == true || view?.alpha == 0
        guard ctx.includeHidden || !hidden else { return nil }

        let id = ctx.registry.idFor(object)
        let control = UIKitControl(object, parent: parent)
        let frame: CGRect
        var owner = view
        var local = traversal.mountedFrame == nil ? view?.bounds : nil
        var missingFrame = false
        var testID: String?
        let childClip: CGRect
        var children: [RawNode] = []

        if let view {
            testID = view.accessibilityIdentifier ?? outerMounts?.identifier(for: view, control: control)
            if let mountedFrame = traversal.mountedFrame {
                mounted.insert(id)
                frame = mountedFrame
            } else {
                frame = view.convert(view.bounds, to: screen.coordinateSpace)
            }
            childClip = view is UIWindow || view.clipsToBounds ? traversal.clipRect.intersection(frame) : traversal.clipRect
            let propagateMounted = traversal.mountedFrame != nil && view.window == nil
            if !view.subviews.isEmpty {
                let visitSub: (UIView) throws -> RawNode? = { subview in
                    let subMounted: CGRect?
                    if propagateMounted {
                        let sx = view.bounds.width > 0 ? frame.width / view.bounds.width : 1
                        let sy = view.bounds.height > 0 ? frame.height / view.bounds.height : 1
                        subMounted = CGRect(
                            x: frame.minX + (subview.frame.minX - view.bounds.minX) * sx,
                            y: frame.minY + (subview.frame.minY - view.bounds.minY) * sy,
                            width: subview.frame.width * sx,
                            height: subview.frame.height * sy
                        )
                    } else {
                        subMounted = nil
                    }
                    let childTraversal = self.makeTraversal(
                        screenRect: traversal.screenRect,
                        clipRect: childClip,
                        parentHidden: hidden,
                        parent: control.context,
                        mounts: childMounts,
                        scrollBounds: traversal.scrollBounds,
                        mountedFrame: subMounted
                    )
                    return try self.visit(subview, source: nil, traversal: childTraversal, parent: control.context, mounts: childMounts)
                }
                #if MOBILEUSE_PERFORMANCE
                children = try withOwner(.uikit) {
                    try view.subviews.compactMap(visitSub)
                }
                #else
                children = try view.subviews.compactMap(visitSub)
                #endif
            }
            children += try extraChildren(childClip, hidden)
        } else {
            testID = (object as? UIAccessibilityIdentification)?.accessibilityIdentifier
            let geometry = accessibility.geometry(of: object, screen: screen)
            missingFrame = geometry == nil
            frame = geometry?.frame ?? .zero
            owner = geometry?.owner
            local = geometry?.local
            childClip = traversal.clipRect
        }

        let childTraversal = makeTraversal(
            screenRect: traversal.screenRect,
            clipRect: childClip,
            parentHidden: hidden,
            parent: control.context,
            mounts: nil,
            scrollBounds: traversal.scrollBounds,
            mountedFrame: nil
        )

        var role = control.role
        var text = control.text
        var label = control.label
        var hint = control.hint
        var value = control.value
        var nodeSource = source

        let resolved = ctx.adapters.describe(object)
        if let resolved {
            let merged = resolved.merged(
                role: role,
                text: text,
                label: label,
                hint: hint,
                value: value,
                testId: testID,
                source: nodeSource
            )
            role = merged.role
            text = merged.text
            label = merged.label
            hint = merged.hint
            value = merged.value
            testID = merged.testId
            nodeSource = merged.source

            for child in ctx.adapters.children(of: object) {
                if let childObject = child as? NSObject,
                   childObject is UIView || providers.contains(where: { $0.claims(childObject) }) {
                    if let childNode = try visit(
                        childObject,
                        source: nil,
                        traversal: childTraversal,
                        parent: control.context,
                        mounts: childMounts
                    ) {
                        children.append(childNode)
                    }
                } else if let virtualNode = try snapshotAdapterChild(
                    child,
                    host: object,
                    parent: object,
                    parentHandle: nil,
                    hostFrame: frame,
                    traversal: childTraversal
                ) {
                    children.append(virtualNode)
                }
            }
        }

        children += try accessibility.children(of: object) { child, childSource in
            try visit(child, source: childSource, traversal: childTraversal, parent: control.context, mounts: nil)
        }

        let clipped = frame.intersection(traversal.clipRect)
        let touchClip = (!clipped.isEmpty && clipped != frame) ? Rect(clipped) : nil
        var hitPath: HitPath?
        if let owner, let local, !clipped.isEmpty {
            hitPath = transformedPath(local, in: owner, clip: clipped)
        }
        let clipsChildren = hitPath != nil && (view?.clipsToBounds == true || view is UIWindow)
        let touch = touchClip != nil || clipsChildren
            ? TouchGeometry(clip: touchClip, clipsChildren: clipsChildren ? true : nil) : nil
        var windowInfo: TouchWindow?
        var ios: IosNodeInfo?
        if let window = view as? UIWindow {
            windowInfo = TouchWindow(
                displayId: window.screen === UIScreen.main ? 0 : 1,
                touchable: window.isUserInteractionEnabled && window.alpha > 0.01
            )
            ios = IosNodeInfo(
                windowLevel: window.windowLevel.rawValue,
                sceneId: window.windowScene?.session.persistentIdentifier
            )
        }
        if missingFrame {
            var info = ios ?? IosNodeInfo()
            info.geometry = "unavailable"
            ios = info
        }
        let node = RawNode(
            id: id,
            className: nativeClassName(object),
            simpleName: nativeSimpleName(object),
            role: role,
            text: text,
            label: label,
            hint: hint,
            value: value,
            testId: testID,
            bounds: Rect(x: frame.minX, y: frame.minY, width: frame.width, height: frame.height),
            state: control.state,
            visibility: hidden
                ? .hidden(.init())
                : MobileUseUIKit.offscreen(frame, clip: traversal.clipRect, scrollBounds: traversal.scrollBounds),
            actions: control.actions,
            origin: view == nil ? "a11y" : MobileUseUIKit.providerId,
            source: nodeSource,
            ios: ios,
            touch: touch,
            window: windowInfo,
            hitPath: hitPath,
            actionParams: control.actionParams,
            ext: resolved?.ext,
            children: children.isEmpty ? nil : children
        )
        if let owner { _ = occlusion.register(node, owner: owner, rect: clipped) }
        if let view, outerMounts?.attach(node, for: view) == true { return nil }
        return node
    }

    private func transformedPath(_ rect: CGRect, in owner: UIView, clip: CGRect) -> HitPath? {
        func point(_ x: CGFloat, _ y: CGFloat) -> CGPoint {
            owner.convert(CGPoint(x: x, y: y), to: screen.coordinateSpace)
        }
        let a = point(rect.minX, rect.minY)
        let b = point(rect.maxX, rect.minY)
        let c = point(rect.maxX, rect.maxY)
        let d = point(rect.minX, rect.maxY)
        if (a.x == b.x && b.y == c.y && c.x == d.x && d.y == a.y) ||
            (a.y == b.y && b.x == c.x && c.y == d.y && d.x == a.x) { return nil }
        return HitPath(
            clip: Rect(clip),
            evenOdd: false,
            elements: [
                .m(HitPathM(coords: [a.x, a.y])), .l(HitPathL(coords: [b.x, b.y])),
                .l(HitPathL(coords: [c.x, c.y])), .l(HitPathL(coords: [d.x, d.y])),
                .z(HitPathZ(coords: [])),
            ]
        )
    }

    private func snapshotAdapterChild(
        _ child: AnyObject,
        host: NSObject,
        parent: AnyObject,
        parentHandle: AdapterChildHandle?,
        hostFrame: CGRect,
        traversal: TraversalContext
    ) throws -> RawNode? {
        try Task.checkCancellation()
        guard ctx.isActive() else { return nil }
        let handle = AdapterChildHandle(host: host, parent: parent, parentHandle: parentHandle, child: child)
        let id = ctx.registry.idForAdapterChild(host: host, child: child) { handle }
        let activeHandle = (ctx.registry.resolve(id) as? AdapterChildHandle) ?? handle
        let resolved = ctx.adapters.describe(child)
        let merged = resolved?.merged()
        var nested: [RawNode] = []
        if resolved != nil {
            for grandChild in ctx.adapters.children(of: child) {
                if let node = try snapshotAdapterChild(
                    grandChild,
                    host: host,
                    parent: child,
                    parentHandle: activeHandle,
                    hostFrame: hostFrame,
                    traversal: traversal
                ) {
                    nested.append(node)
                }
            }
        }
        let childType: AnyObject.Type = type(of: child)
        return RawNode(
            id: id,
            className: String(reflecting: childType),
            simpleName: simpleTypeName(childType),
            role: merged?.role,
            text: merged?.text,
            label: merged?.label,
            hint: merged?.hint,
            value: merged?.value,
            testId: merged?.testId,
            bounds: Rect(x: hostFrame.minX, y: hostFrame.minY, width: hostFrame.width, height: hostFrame.height),
            state: NodeState(enabled: true),
            visibility: traversal.parentHidden
                ? .hidden(.init())
                : MobileUseUIKit.offscreen(hostFrame, clip: traversal.clipRect, scrollBounds: traversal.scrollBounds),
            actions: [],
            origin: "adapter",
            source: merged?.source,
            ext: merged?.ext,
            children: nested.isEmpty ? nil : nested
        )
    }
}

#if canImport(UIKit)
private func nativeClassName(_ object: NSObject) -> String { NSStringFromClass(type(of: object)) }
private func nativeSimpleName(_ object: NSObject) -> String { simpleTypeName(type(of: object)) }
#endif

func simpleTypeName(_ type: Any.Type) -> String {
    String(describing: type).prefix { $0 != "<" }.description
}
#endif
