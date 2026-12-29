#if DEBUG && ((os(iOS) && targetEnvironment(simulator)) || MOBILEUSE_REPLAY)
#if canImport(UIKit)
import SwiftUI
import UIKit
#else
import Foundation
#endif

// Platform properties only. The shared control rules own inheritance, secure
// text suppression, title merging, action projection and state.
@MainActor
protocol UIKitControlReading {
    init(_ object: NSObject)
    var isInput: Bool { get }
    var isSecure: Bool { get }
    var isEnabled: Bool? { get }
    var isSelected: Bool? { get }
    var isOn: Bool? { get }
    var isEditable: Bool? { get }
    var isFirstResponder: Bool { get }
    var title: String? { get }
    var titleLabel: UIView? { get }
    var labelText: String? { get }
    var fieldText: String? { get }
    var editorText: String? { get }
    var placeholder: String? { get }
    var label: String? { get }
    var hint: String? { get }
    var value: String? { get }
    var isAccessibilityElement: Bool { get }
    var traits: ControlTraits { get }
    var events: ControlEvents { get }
    func collect(into gestures: inout GestureActions)
}

struct ControlTraits {
    let notEnabled: Bool
    let selected: Bool
    let button: Bool
    let link: Bool
}

struct ControlEvents {
    let primary: Bool
    let touchUpInside: Bool
}

@MainActor
protocol UIKitRuntimeReading {
    associatedtype Control: UIKitControlReading
    static func children(_ controller: UIViewController) -> [UIViewController]
    static func isFramework(_ controller: UIViewController) -> Bool
    static func isContainerClass(_ controller: UIViewController) -> Bool
    static func overridesHitTesting(_ view: UIView) -> Bool
    static func hitTest(_ view: UIView, at point: CGPoint, on screen: UIScreen) -> UIView?
}

#if MOBILEUSE_REPLAY
typealias UIKitRuntime = RecordedUIKitRuntime
#else
typealias UIKitRuntime = LiveUIKitRuntime

@MainActor
enum LiveUIKitRuntime: UIKitRuntimeReading {
    struct Control: UIKitControlReading {
        let object: NSObject
        let view: UIView?
        let control: UIControl?
        let button: UIButton?
        let field: UITextField?
        let editor: UITextView?
        init(_ object: NSObject) {
            self.object = object
            view = object as? UIView
            control = view as? UIControl
            button = view as? UIButton
            field = view as? UITextField
            editor = view as? UITextView
        }
        var isInput: Bool { view is UIKeyInput }
        var isSecure: Bool { (view as? UITextInputTraits)?.isSecureTextEntry == true }
        var isEnabled: Bool? { control?.isEnabled }
        var isSelected: Bool? { control?.isSelected }
        var isOn: Bool? { (view as? UISwitch)?.isOn }
        var isEditable: Bool? { editor?.isEditable }
        var isFirstResponder: Bool { view?.isFirstResponder == true }
        var title: String? { button?.currentTitle }
        var titleLabel: UIView? { button?.titleLabel }
        var labelText: String? { (view as? UILabel)?.text }
        var fieldText: String? { field?.text }
        var editorText: String? { editor?.text }
        var placeholder: String? { field?.placeholder }
        var label: String? { object.accessibilityLabel }
        var hint: String? { object.accessibilityHint }
        var value: String? { object.accessibilityValue }
        var isAccessibilityElement: Bool { object.isAccessibilityElement }
        var traits: ControlTraits {
            let flags = object.accessibilityTraits
            return ControlTraits(notEnabled: flags.contains(.notEnabled), selected: flags.contains(.selected),
                                 button: flags.contains(.button), link: flags.contains(.link))
        }
        var events: ControlEvents {
            let mask = control?.allControlEvents ?? []
            return ControlEvents(primary: mask.contains(.primaryActionTriggered), touchUpInside: mask.contains(.touchUpInside))
        }
        func collect(into gestures: inout GestureActions) {
            guard let view else { return }
            for gesture in view.gestureRecognizers ?? [] { gestures.collect(gesture, in: view) }
        }
    }

    static func children(_ controller: UIViewController) -> [UIViewController] {
        switch controller {
        case let tabs as UITabBarController: return [tabs.selectedViewController].compactMap { $0 }
        case let navigation as UINavigationController: return [navigation.topViewController].compactMap { $0 }
        default: return controller.children
        }
    }

    static func isFramework(_ controller: UIViewController) -> Bool {
        let bundle = Bundle(for: type(of: controller))
        return bundle == Bundle(for: UIViewController.self) || bundle == Bundle(for: UIHostingController<EmptyView>.self)
    }

    static func isContainerClass(_ controller: UIViewController) -> Bool {
        controller is UITabBarController || controller is UINavigationController ||
            controller is UISplitViewController || controller is UIPageViewController
    }

    static func overridesHitTesting(_ view: UIView) -> Bool {
        let type: AnyClass = type(of: view)
        let framework = Bundle(for: UIView.self)
        var base: AnyClass = type
        while Bundle(for: base) != framework, let parent = class_getSuperclass(base) {
            base = parent
        }
        guard type !== base else { return false }
        return [#selector(UIView.point(inside:with:)), #selector(UIView.hitTest(_:with:))].contains {
            class_getMethodImplementation(type, $0) != class_getMethodImplementation(base, $0)
        }
    }

    static func hitTest(_ view: UIView, at point: CGPoint, on screen: UIScreen) -> UIView? {
        let local = view.convert(point, from: screen.coordinateSpace)
        return view.hitTest(local, with: nil)
    }
}
#endif
#endif
