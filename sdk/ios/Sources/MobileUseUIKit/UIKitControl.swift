#if DEBUG && ((os(iOS) && targetEnvironment(simulator)) || MOBILEUSE_REPLAY)
#if !MOBILEUSE_SINGLE_MODULE
import MobileUseProtocol
#endif
#if canImport(UIKit)
import UIKit
#else
import Foundation
#endif

struct GestureActions {
    private(set) var kinds: [NodeActionKind] = []
    private var longClick: LongClickActionParams?
    private var drag: DragActionParams?
    private var longPressDrag: LongPressDragActionParams?
    private var swipe: SwipeActionParams?

    var actionParams: ActionParams? {
        guard longClick != nil || drag != nil || longPressDrag != nil || swipe != nil else { return nil }
        return ActionParams(
            longClick: longClick,
            drag: drag,
            longPressDrag: longPressDrag,
            swipe: swipe
        )
    }

    mutating func add(_ kind: NodeActionKind) {
        switch kind {
        case .longClick: addLongClick(nil)
        case .drag: addDrag(nil)
        case .longPressDrag: addLongPressDrag(nil)
        case .swipe: addSwipe(nil)
        default:
            if !kinds.contains(kind) { kinds.append(kind) }
        }
    }

    mutating func addLongClick(_ params: LongClickActionParams?) {
        Self.merge(.longClick, params, kinds: &kinds, slot: &longClick)
    }

    mutating func addDrag(_ params: DragActionParams?) {
        Self.merge(.drag, params, kinds: &kinds, slot: &drag)
    }

    mutating func addLongPressDrag(_ params: LongPressDragActionParams?) {
        Self.merge(.longPressDrag, params, kinds: &kinds, slot: &longPressDrag)
    }

    mutating func addSwipe(_ params: SwipeActionParams?) {
        Self.merge(.swipe, params, kinds: &kinds, slot: &swipe)
    }

    private static func merge<T: Equatable>(
        _ kind: NodeActionKind,
        _ value: T?,
        kinds: inout [NodeActionKind],
        slot: inout T?
    ) {
        if kinds.contains(kind) {
            if slot != value { slot = nil }
            return
        }
        kinds.append(kind)
        slot = value
    }

    #if canImport(UIKit)
    @MainActor
    mutating func collect(_ gesture: UIGestureRecognizer, in view: UIView) {
        guard gesture.isEnabled,
              gesture.allowedTouchTypes.contains(NSNumber(value: UITouch.TouchType.direct.rawValue)) else { return }
        if let scroll = view as? UIScrollView,
           gesture === scroll.panGestureRecognizer || gesture === scroll.pinchGestureRecognizer { return }
        if gesture is UIPanGestureRecognizer, let navigation = view.next as? UINavigationController {
            if gesture === navigation.interactivePopGestureRecognizer { return }
            if #available(iOS 26, *), gesture === navigation.interactiveContentPopGestureRecognizer { return }
        }
        let framework = Bundle(for: UIGestureRecognizer.self)
        if gesture is UILongPressGestureRecognizer, let cell = gesture.delegate as? UITableViewCell,
           cell.contentView === view { return }
        if let control = view.superview as? UIControl, gesture.delegate === view,
           control.gestureRecognizers?.contains(where: { $0.delegate === view }) == true { return }
        // Framework subclasses implement internal interactions such as drag sessions.
        func standalone(_ base: UIGestureRecognizer.Type) -> Bool {
            type(of: gesture) == base || Bundle(for: type(of: gesture)) != framework
        }
        switch gesture {
        case let tap as UITapGestureRecognizer where standalone(UITapGestureRecognizer.self):
            guard tap.numberOfTouchesRequired == 1 else { return }
            if tap.numberOfTapsRequired == 1 { add(.click) }
            if tap.numberOfTapsRequired == 2 { add(.doubleClick) }
        case let press as UILongPressGestureRecognizer where standalone(UILongPressGestureRecognizer.self):
            guard press.numberOfTapsRequired == 0, press.numberOfTouchesRequired == 1 else { return }
            addLongClick(LongClickActionParams(minimumDurationMs: press.minimumPressDuration * 1000))
        case is UIScreenEdgePanGestureRecognizer: break
        case let pan as UIPanGestureRecognizer where standalone(UIPanGestureRecognizer.self):
            if let delegate = pan.delegate,
               delegate is UIInteraction || delegate is UIPresentationController,
               Bundle(for: type(of: delegate)) == framework { return }
            if pan.minimumNumberOfTouches == 1 { add(.drag) }
        case let swipe as UISwipeGestureRecognizer where standalone(UISwipeGestureRecognizer.self):
            guard swipe.numberOfTouchesRequired == 1 else { return }
            let direction: SwipeDirection
            switch swipe.direction {
            case .left: direction = .left
            case .right: direction = .right
            case .up: direction = .up
            case .down: direction = .down
            default:
                if !swipe.direction.isEmpty { add(.swipe) }
                return
            }
            addSwipe(SwipeActionParams(direction: direction))
        case is UIPinchGestureRecognizer where standalone(UIPinchGestureRecognizer.self): add(.pinch)
        case is UIRotationGestureRecognizer where standalone(UIRotationGestureRecognizer.self): add(.rotate)
        default: break
        }
    }
    #endif
}

@MainActor
func canScroll(_ scroll: UIScrollView) -> Bool {
    guard scroll.isScrollEnabled else { return false }
    let inset = scroll.adjustedContentInset
    return scroll.contentSize.width + inset.left + inset.right > scroll.bounds.width ||
        scroll.contentSize.height + inset.top + inset.bottom > scroll.bounds.height
}

@MainActor
struct UIKitControl {
    struct Context {
        let secure: Bool
        let titleLabel: UIView?
        let mergedClick: Bool

        @MainActor static let root = Context(secure: false, titleLabel: nil, mergedClick: false)
    }

    let context: Context
    let role: String?
    let text: String?
    let label: String?
    let hint: String?
    let value: String?
    let state: NodeState
    let actions: [NodeActionKind]
    let actionParams: ActionParams?

    init(_ object: NSObject, parent: Context) {
        let view = object as? UIView
        let control = UIKitRuntime.Control(object)
        let scroll = view as? UIScrollView
        let input = control.isInput
        let traits = control.traits
        let checked = control.isOn
        role = checked == nil ? nil : "switch"
        let enabled = (control.isEnabled ?? true) && !traits.notEnabled
        state = NodeState(
            enabled: enabled, checked: checked,
            selected: traits.selected ? true : control.isSelected,
            focused: input ? control.isFirstResponder : nil, scrollable: scroll == nil ? nil : true
        )

        let secure = parent.secure || control.isSecure
        let title = control.title
        let content = control.labelText ?? title ?? control.fieldText ?? control.editorText
        let name = control.label
        text = secure || object === parent.titleLabel ? nil : content
        label = secure || name == content ? nil : name
        hint = parent.secure ? nil : control.placeholder ?? control.hint
        value = secure ? nil : control.value ?? checked.map { $0 ? "on" : "off" }

        let events = control.events
        let primary = !input && (events.primary || events.touchUpInside)
        let declared = traits.button || traits.link
        var gestures = GestureActions()
        if primary || (declared && (!parent.mergedClick || control.isAccessibilityElement)) { gestures.add(.click) }
        if !input { control.collect(into: &gestures) }
        actionParams = gestures.actionParams
        var actions = gestures.kinds
        let click = actions.contains(.click)
        if input, enabled, view?.isUserInteractionEnabled == true, control.isEditable != false {
            actions.append(.setText)
        }
        if let scroll, canScroll(scroll) { actions.append(.scroll) }
        self.actions = actions
        context = Context(
            secure: secure, titleLabel: title == nil ? parent.titleLabel : control.titleLabel,
            mergedClick: parent.mergedClick || (click && control.isAccessibilityElement)
        )
    }
}
#endif
