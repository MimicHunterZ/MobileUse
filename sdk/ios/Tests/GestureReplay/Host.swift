import Foundation

// UIKit access surface of the static, portrait GestureArena. No input, app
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
    let recording: Recording
    let index: Int
    var raw: Observation.View { recording.sample.views[index] }
    weak var superview: UIView?
    var subviews: [UIView] = []
    lazy var layer = Layer(nil, views: [], z: raw.z)
    var window: UIWindow? { self as? UIWindow ?? superview?.window }
    var bounds: CGRect { raw.bounds }
    var frame: CGRect { raw.screenRect }
    var clipsToBounds: Bool { raw.clips }
    var alpha: CGFloat { raw.alpha }
    var isHidden: Bool { raw.hidden }
    var accessibilityIdentifier: String? { raw.identifier }
    var isUserInteractionEnabled: Bool { raw.interactive }

    init(_ recording: Recording, _ index: Int) {
        self.recording = recording
        self.index = index
    }

    func convert(_ point: CGPoint, to screen: UIScreen) -> CGPoint {
        CGPoint(x: point.x + frame.minX - bounds.minX, y: point.y + frame.minY - bounds.minY)
    }
    func convert(_ rect: CGRect, to screen: UIScreen) -> CGRect {
        if rect == bounds { return frame }
        // UIKit converts the corners, then takes their bounding box. Rounding
        // affects exact clip equality even when the translation is zero.
        let a = convert(rect.origin, to: screen)
        let b = convert(CGPoint(x: rect.maxX, y: rect.maxY), to: screen)
        return CGRect(x: a.x, y: a.y, width: b.x - a.x, height: b.y - a.y)
    }
    func convert(_ rect: CGRect, to view: UIView) -> CGRect {
        frame.offsetBy(dx: view.bounds.minX - view.frame.minX, dy: view.bounds.minY - view.frame.minY)
    }
    func requireUnobstructedWindow(_ windows: [UIWindow], rect: CGRect) throws {
        guard windows.count == 1, window === windows.first else {
            throw CaptureError(.unsupported, "window hit testing unavailable")
        }
        var branch = self
        while let parent = branch.superview {
            for sibling in parent.subviews.reversed() {
                if sibling === branch { break }
                if !sibling.isHidden && sibling.alpha > 0 && sibling.isUserInteractionEnabled &&
                    !sibling.frame.intersection(rect).isEmpty {
                    recording.missing("views[\(sibling.index)]", "overlapping sibling requires hit testing")
                    try recording.check()
                }
            }
            branch = parent
        }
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
    struct Level { let rawValue: CGFloat }
    @MainActor var screen: UIScreen { .main }
    var windowLevel: Level { Level(rawValue: raw.windowLevel!) }
    var windowScene: Scene? { raw.scene.map(Scene.init) }
}

func nativeClassName(_ object: NSObject) -> String { (object as! UIView).raw.type }
func nativeSimpleName(_ object: NSObject) -> String {
    String((object as! UIView).raw.name.prefix { $0 != "<" })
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

@MainActor
struct UIKitControl {
    enum Context { case root }
    let context = Context.root
    let role: String? = nil
    let text: String? = nil
    let label: String?
    let hint: String?
    let value: String?
    let state: NodeState
    let actions: [NodeActionKind]
    let actionParams: ActionParams? = nil

    init(_ object: NSObject, parent: Context) {
        let view = object as! UIView
        let raw = view.raw
        if raw.traits != 0 { view.recording.missing("views[\(view.index)]", "unsupported traits") }
        // Native recognizers with their own action parameters need a new fixture boundary.
        for recognizer in raw.recognizers where recognizer.enabled && recognizer.touchTypes.contains(0) {
            if recognizer.scrollPan || recognizer.scrollPinch { continue }
            switch recognizer.type {
            case "UIScrollViewDelayedTouchesBeganGestureRecognizer", "UIScrollViewKnobLongPressGestureRecognizer",
                 "UIHoverGestureRecognizer", "_UIDragAutoScrollGestureRecognizer", "_UIPressGestureRecognizer",
                 "SwiftUI.UIKitHoverGestureRecognizer", "_UISystemGestureGateGestureRecognizer",
                 "_UIHomeAffordanceGateGestureRecognizer": continue
            default: view.recording.missing("views[\(view.index)]", "unsupported recognizer \(recognizer.type)")
            }
        }
        label = raw.label
        hint = raw.hint
        value = raw.value
        let scroll = view as? UIScrollView
        state = NodeState(enabled: true, scrollable: scroll == nil ? nil : true)
        actions = scroll.map { canScroll($0) } == true ? [.scroll] : []
    }
}
