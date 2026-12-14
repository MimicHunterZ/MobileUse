#if DEBUG && os(iOS)
#if !MOBILEUSE_SINGLE_MODULE
import MobileUseProtocol
#endif
import UIKit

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
        let gestures = input ? [] : view?.gestureRecognizers?.filter {
            $0.isEnabled && $0.allowedTouchTypes.contains(NSNumber(value: UITouch.TouchType.direct.rawValue))
        } ?? []
        let tap = gestures.contains { gesture in
            guard let tap = gesture as? UITapGestureRecognizer else { return false }
            return tap.numberOfTapsRequired == 1 && tap.numberOfTouchesRequired == 1
        }
        let longPress = gestures.contains { gesture in
            guard let press = gesture as? UILongPressGestureRecognizer, let owner = press.view,
                  press.numberOfTapsRequired == 0, press.numberOfTouchesRequired == 1 else { return false }
            // Indicator dragging and cell selection are managed by their containers.
            if let scroll, press.delegate === scroll,
               !press.allowedTouchTypes.contains(NSNumber(value: UITouch.TouchType.indirect.rawValue)) {
                return false
            }
            if let cell = press.delegate as? UITableViewCell, cell.contentView === owner { return false }
            if let control = owner.superview as? UIControl, press.delegate === owner,
               control.gestureRecognizers?.contains(where: { $0.delegate === owner }) == true {
                return false
            }
            return true
        }
        let click = primary || tap || (declared && (!parent.mergedClick || object.isAccessibilityElement))
        var actions: [NodeActionKind] = []
        if click { actions.append(.click) }
        if longPress { actions.append(.longClick) }
        if input, enabled, view?.isUserInteractionEnabled == true, editor?.isEditable != false {
            actions.append(.setText)
        }
        if let scroll, scroll.isScrollEnabled {
            let inset = scroll.adjustedContentInset
            if scroll.contentSize.width + inset.left + inset.right > scroll.bounds.width ||
                scroll.contentSize.height + inset.top + inset.bottom > scroll.bounds.height {
                actions.append(.scroll)
            }
        }
        self.actions = actions
        context = Context(
            secure: secure, titleLabel: title == nil ? parent.titleLabel : button?.titleLabel,
            mergedClick: parent.mergedClick || (click && object.isAccessibilityElement)
        )
    }
}
#endif
