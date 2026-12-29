import Foundation

@MainActor
enum RecordedUIKitRuntime: UIKitRuntimeReading {
    static func children(_ controller: UIViewController) -> [UIViewController] { controller.children }
    static func isFramework(_ controller: UIViewController) -> Bool { controller.raw.framework }
    // The probe rejects tab, navigation, split and page controllers.
    static func isContainerClass(_ controller: UIViewController) -> Bool { false }

    static func overridesHitTesting(_ view: UIView) -> Bool {
        guard let native = view.raw.native, native.methods.count == 2, native.baseMethods.count == 2 else {
            view.recording.missing("views[\(view.index)].methods", "unrecorded hit testing methods")
            return false
        }
        return native.methods != native.baseMethods
    }

    static func hitTest(_ view: UIView, at point: CGPoint, on screen: UIScreen) -> UIView? {
        // Match an actual UIKit conversion and hit test for this view and
        // exact screen point. Never round to the nearest pixel/receiver.
        let matches = view.raw.native?.hits.filter { $0.projection.screen == point } ?? []
        guard let hit = matches.first,
              matches.allSatisfy({ $0.projection == hit.projection && $0.receiver == hit.receiver }) else {
            view.recording.missing("views[\(view.index)].hits", "unrecorded hit at \(point)")
            return nil
        }
        guard let id = hit.receiver else { return nil }
        guard let views = view.objects?.current, views.indices.contains(id) else {
            view.recording.missing("views[\(view.index)].hits", "missing receiver \(id)")
            return nil
        }
        return views[id]
    }

    struct Control: UIKitControlReading {
        let view: UIView
        var raw: Observation.View { view.raw }
        init(_ object: NSObject) { view = object as! UIView }

        // These casts are ruled out by the capture preconditions.
        var isInput: Bool { false }
        var isSecure: Bool { false }
        var isOn: Bool? { nil }
        var isEditable: Bool? { nil }
        var isFirstResponder: Bool { preconditionFailure("no recorded input") }
        var fieldText: String? { nil }
        var editorText: String? { nil }
        var placeholder: String? { nil }

        var isEnabled: Bool? { raw.native?.enabled }
        var isSelected: Bool? { raw.native?.selected }
        var title: String? { raw.native?.title }
        var titleLabel: UIView? {
            guard let id = raw.native?.titleLabel else { return nil }
            return view.objects?.current[id]
        }
        var labelText: String? { raw.native?.labelText }
        var label: String? { raw.label }
        var hint: String? { raw.hint }
        var value: String? { raw.value }
        var isAccessibilityElement: Bool {
            guard let native = raw.native else {
                view.recording.missing("views[\(view.index)].element", "missing accessibility element flag")
                return false
            }
            return native.element
        }
        var traits: ControlTraits {
            func contains(_ flag: KeyPath<Observation.UIKitFlags, UInt64>) -> Bool {
                if raw.traits == 0 { return false }
                guard let flags = view.recording.sample.flags else {
                    view.recording.missing("views[\(view.index)].traits", "missing UIKit flags")
                    return false
                }
                return raw.traits & flags[keyPath: flag] != 0
            }
            return ControlTraits(notEnabled: contains(\.notEnabled), selected: contains(\.selected),
                                 button: contains(\.button), link: contains(\.link))
        }
        var events: ControlEvents {
            guard let mask = raw.native?.events else { return ControlEvents(primary: false, touchUpInside: false) }
            guard let flags = view.recording.sample.flags else {
                view.recording.missing("views[\(view.index)].events", "missing UIKit flags")
                return ControlEvents(primary: false, touchUpInside: false)
            }
            return ControlEvents(primary: mask & flags.primary != 0, touchUpInside: mask & flags.touchUpInside != 0)
        }
        func collect(into gestures: inout GestureActions) {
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
        }
    }
}
