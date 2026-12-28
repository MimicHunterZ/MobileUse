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

#if canImport(UIKit)
@MainActor
struct UIKitControl {
    struct Context {
        let secure: Bool
        let titleLabel: UILabel?
        let mergedClick: Bool

        static let root = Context(secure: false, titleLabel: nil, mergedClick: false)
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
        let control = view as? UIControl
        let button = view as? UIButton
        let field = view as? UITextField
        let editor = view as? UITextView
        let scroll = view as? UIScrollView
        let toggle = view as? UISwitch
        let input = view is UIKeyInput
        let traits = object.accessibilityTraits
        role = toggle == nil ? nil : "switch"
        let enabled = (control?.isEnabled ?? true) && !traits.contains(.notEnabled)
        state = NodeState(
            enabled: enabled, checked: toggle?.isOn,
            selected: traits.contains(.selected) ? true : control?.isSelected,
            focused: input ? view?.isFirstResponder : nil, scrollable: scroll == nil ? nil : true
        )

        let secure = parent.secure || (view as? UITextInputTraits)?.isSecureTextEntry == true
        let title = button?.currentTitle
        let content = (view as? UILabel)?.text ?? title ?? field?.text ?? editor?.text
        let name = object.accessibilityLabel
        text = secure || object === parent.titleLabel ? nil : content
        label = secure || name == content ? nil : name
        hint = parent.secure ? nil : field?.placeholder ?? object.accessibilityHint
        value = secure ? nil : object.accessibilityValue ?? toggle.map { $0.isOn ? "on" : "off" }

        let events = control?.allControlEvents ?? []
        let primary = !input && !events.intersection([.primaryActionTriggered, .touchUpInside]).isEmpty
        let declared = !traits.intersection([.button, .link]).isEmpty
        var gestures = GestureActions()
        if primary || (declared && (!parent.mergedClick || object.isAccessibilityElement)) { gestures.add(.click) }
        if let view, !input {
            for gesture in view.gestureRecognizers ?? [] { gestures.collect(gesture, in: view) }
        }
        actionParams = gestures.actionParams
        var actions = gestures.kinds
        let click = actions.contains(.click)
        if input, enabled, view?.isUserInteractionEnabled == true, editor?.isEditable != false {
            actions.append(.setText)
        }
        if let scroll, canScroll(scroll) { actions.append(.scroll) }
        self.actions = actions
        context = Context(
            secure: secure, titleLabel: title == nil ? parent.titleLabel : button?.titleLabel,
            mergedClick: parent.mergedClick || (click && object.isAccessibilityElement)
        )
    }
}
#endif
#endif
