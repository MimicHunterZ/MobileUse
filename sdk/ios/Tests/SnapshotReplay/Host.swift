import Foundation

// UIKit access surface of the portrait Demo scenes. No input, app
// activation, engine adapters or dispatch to native controls in this fixture.
final class UIScreen {
    @MainActor static let main = UIScreen()
    @MainActor var scale: CGFloat = 0
    var coordinateSpace: UIScreen { self }
}

final class Layer: CustomReflectable {
    let frame: CGRect
    let isHidden: Bool
    let opacity: Float
    let zPosition: CGFloat
    let content: Bool
    weak var delegate: AnyObject?
    var sublayers: [Layer]?

    init(_ raw: Observation.Layer?, views: [UIView], z: CGFloat) {
        zPosition = z
        frame = raw?.frame ?? .zero
        isHidden = raw?.hidden == true
        opacity = raw?.opacity ?? 1
        content = raw?.content == true
        delegate = raw?.delegate.map { views[$0] }
        sublayers = raw?.children.map { Layer($0, views: views, z: 0) }
    }

    func convert(_ rect: CGRect, to layer: Layer) -> CGRect { frame }
    var bounds: CGRect { frame }
    var customMirror: Mirror { Mirror(self, children: content ? ["content": true] : [:]) }
}

class UIView: NSObject {
    var recording: Recording
    var index: Int
    weak var objects: NativeObjects?
    var raw: Observation.View { recording.sample.views[index] }
    weak var superview: UIView?
    var subviews: [UIView] = []
    lazy var layer = Layer(nil, views: [], z: raw.z)
    var window: UIWindow? { self as? UIWindow ?? superview?.window }
    var bounds: CGRect { raw.bounds }
    var frame: CGRect {
        // UIView.frame is relative to its superview, not the recorded screen.
        recording.missing("views[\(index)].frame", "unrecorded local frame")
        return .zero
    }
    var clipsToBounds: Bool { raw.clips }
    var alpha: CGFloat { raw.alpha }
    var isHidden: Bool { raw.hidden }
    var accessibilityIdentifier: String? { raw.identifier }
    var isUserInteractionEnabled: Bool { raw.interactive }

    init(_ recording: Recording, _ index: Int) {
        self.recording = recording
        self.index = index
    }

    // The simulator supplies each affine transform and the screen projection
    // of the local origin. Ancestor transforms determine the linear part.
    private var toScreen: CGAffineTransform {
        guard let native = raw.native else {
            return CGAffineTransform(translationX: raw.screenRect.minX - bounds.minX, y: raw.screenRect.minY - bounds.minY)
        }
        var matrix = native.transform.concatenating(superview?.toScreen ?? .identity)
        matrix.tx = native.screenOrigin.x
        matrix.ty = native.screenOrigin.y
        return matrix
    }

    private func apply(_ point: CGPoint, _ m: CGAffineTransform) -> CGPoint {
        CGPoint(x: m.tx.addingProduct(point.x, m.a).addingProduct(point.y, m.c),
                y: m.ty.addingProduct(point.x, m.b).addingProduct(point.y, m.d))
    }

    func convert(_ point: CGPoint, to screen: UIScreen) -> CGPoint {
        guard let native = raw.native else { return apply(point, toScreen) }
        if let projection = native.projections.first(where: { $0.local == point }) { return projection.screen }
        recording.missing("views[\(index)].projections", "unrecorded conversion at \(point)")
        return .zero
    }
    func convert(_ rect: CGRect, from screen: UIScreen) -> CGRect { rect.applying(toScreen.inverted()) }

    func convert(_ rect: CGRect, to screen: UIScreen) -> CGRect {
        if rect == bounds { return raw.screenRect }
        let m = toScreen
        let a = apply(CGPoint(x: rect.minX, y: rect.minY), m)
        let b = apply(CGPoint(x: rect.maxX, y: rect.minY), m)
        let c = apply(CGPoint(x: rect.maxX, y: rect.maxY), m)
        let d = apply(CGPoint(x: rect.minX, y: rect.maxY), m)
        let x = min(a.x, b.x, c.x, d.x)
        let y = min(a.y, b.y, c.y, d.y)
        return CGRect(x: x, y: y, width: max(a.x, b.x, c.x, d.x) - x, height: max(a.y, b.y, c.y, d.y) - y)
    }

    func convert(_ rect: CGRect, to view: UIView) -> CGRect {
        if let native = raw.native {
            if rect == bounds, let id = view.raw.identity, let frame = native.hosts[id] { return frame }
            recording.missing("views[\(index)].hosts", "missing conversion into host")
            return .zero
        }
        return raw.screenRect.offsetBy(dx: view.bounds.minX - view.raw.screenRect.minX,
                                       dy: view.bounds.minY - view.raw.screenRect.minY)
    }
}

final class UIViewController: NSObject {
    let raw: Observation.Controller
    let viewIfLoaded: UIView?
    let children: [UIViewController]
    var presentedViewController: UIViewController? { nil }
    var presentingViewController: UIViewController? { nil }

    init(_ raw: Observation.Controller, view: UIView?, children: [UIViewController]) {
        self.raw = raw
        viewIfLoaded = view
        self.children = children
    }
}

// The registry keys bindings by host identity. Reuse only an observed instance,
// even if a replacement has exactly the same type, index and bounds.
@MainActor
final class NativeObjects {
    private var live: [Int: UIView] = [:]
    private var controllers: [Int: UIViewController] = [:]
    private(set) var current: [UIView] = []

    func controller(_ raw: Observation.Controller, in recording: Recording) throws -> UIViewController {
        let view = try raw.view.map { index in
            guard current.indices.contains(index) else { throw recording.missing("controller.view", "missing view") }
            return current[index]
        }
        let children = try raw.children.map { try controller($0, in: recording) }
        guard let id = raw.identity else {
            if recording.sample.step == nil { return UIViewController(raw, view: view, children: children) }
            throw recording.missing("controller.identity", "missing controller identity")
        }
        if let object = controllers[id] {
            guard object.raw.type == raw.type, object.viewIfLoaded === view, object.children == children else {
                throw recording.missing("controller[\(id)]", "unsupported controller change")
            }
            return object
        }
        let object = UIViewController(raw, view: view, children: children)
        controllers[id] = object
        return object
    }

    func views(in recording: Recording) throws -> [UIView] {
        var next: [Int: UIView] = [:]
        let views = try recording.sample.views.enumerated().map { index, raw -> UIView in
            let key = raw.identity ?? index
            guard (raw.identity != nil || recording.sample.step == nil), next[key] == nil else {
                throw recording.missing("views[\(index)].identity", "missing or duplicate identity")
            }
            let view: UIView
            if let prior = live[key] {
                guard prior.raw.type == raw.type else {
                    throw recording.missing("views[\(index)].identity", "changed class")
                }
                view = prior
                view.recording = recording
                view.index = index
                view.superview = nil
            } else if raw.host { view = HostingView(recording, index) }
            else if raw.windowLevel != nil { view = UIWindow(recording, index) }
            else if raw.contentSize != nil { view = UIScrollView(recording, index) }
            else { view = UIView(recording, index) }
            view.objects = self
            next[key] = view
            return view
        }
        live = next
        for view in views {
            let raw = view.raw
            if raw.native == nil && (recording.sample.scenario == "layout" ||
                abs(raw.bounds.width - raw.screenRect.width) > 1e-6 ||
                abs(raw.bounds.height - raw.screenRect.height) > 1e-6) {
                throw recording.missing("views[\(view.index)].native", "unrecorded control or transform")
            }
            if raw.host || (view is UIScrollView && raw.native != nil) {
                guard recording.sample.layers[view.index] != nil else {
                    throw recording.missing("layers[\(view.index)]", "unrecorded drawing layers")
                }
            }
            if view is UIScrollView && (raw.contentSize == nil || raw.scrollEnabled == nil || raw.insets?.count != 4) {
                throw recording.missing("views[\(view.index)].scroll", "incomplete scroll properties")
            }
            if let title = raw.native?.titleLabel, !views.indices.contains(title) {
                throw recording.missing("views[\(view.index)].titleLabel", "missing label \(title)")
            }
            view.subviews = raw.children.map { views[$0] }
            for child in view.subviews { child.superview = view }
            view.layer = Layer(recording.sample.layers[view.index], views: views, z: raw.z)
        }
        current = views
        return views
    }
}

final class HostingView: UIView, SwiftUIDebugHost {}
final class UIScrollView: UIView {
    var isScrollEnabled: Bool { raw.scrollEnabled! }
    var contentSize: CGSize { raw.contentSize! }
    var adjustedContentInset: (left: CGFloat, top: CGFloat, right: CGFloat, bottom: CGFloat) {
        let insets = raw.insets!
        return (insets[0], insets[1], insets[2], insets[3])
    }
}

final class UIWindow: UIView {
    struct Scene {
        let persistentIdentifier: String
        var session: Scene { self }
    }
    struct Level: Hashable, Comparable {
        let rawValue: CGFloat
        static func < (lhs: Self, rhs: Self) -> Bool { lhs.rawValue < rhs.rawValue }
    }
    @MainActor var screen: UIScreen { .main }
    var windowLevel: Level { Level(rawValue: raw.windowLevel!) }
    var windowScene: Scene? { raw.scene.map(Scene.init) }
}

func nativeClassName(_ object: NSObject) -> String {
    (object as? UIViewController)?.raw.type ?? (object as! UIView).raw.type
}
func nativeSimpleName(_ object: NSObject) -> String {
    let name = (object as? UIViewController)?.raw.name ?? (object as! UIView).raw.name
    return String(name.prefix { $0 != "<" })
}

extension MobileUseUIKit {
    @MainActor static var adapterRunner: NodeAdapterRunner { NodeAdapterRunner() }
}

protocol UIAccessibilityIdentification { var accessibilityIdentifier: String? { get } }
struct AccessibilityElements {
    func children(of object: NSObject, visit: (NSObject, String) throws -> RawNode?) throws -> [RawNode] { [] }
    func geometry(of object: NSObject, screen: UIScreen) -> (frame: CGRect, owner: UIView, local: CGRect)? {
        fatalError("unrecorded accessibility element")
    }
}
