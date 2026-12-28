#if DEBUG && os(iOS) && targetEnvironment(simulator)
import SwiftUI

protocol ModifierWrapper {
    static var wrappedModifier: Any.Type { get }
}

extension ModifiedContent: ModifierWrapper {
    static var wrappedModifier: Any.Type { Modifier.self }
}

private protocol GestureComponents {
    @MainActor var components: GesturePair { get }
}

extension ExclusiveGesture: GestureComponents {
    @MainActor fileprivate var components: GesturePair { .exclusive(first, second) }
}

extension SequenceGesture: GestureComponents {
    @MainActor fileprivate var components: GesturePair { .sequence(first, second) }
}

extension SimultaneousGesture: GestureComponents {
    @MainActor fileprivate var components: GesturePair { .simultaneous(first, second) }
}

// The host test supplies the same operations over a recorded observation.
// Keep type checks and native field access here, interpretation in the parser.
enum SwiftUIRuntime {
    typealias Metadata = Any.Type
    typealias Environment = EnvironmentValues
    static let iosMajor = ProcessInfo.processInfo.operatingSystemVersion.majorVersion

    static func typeName(_ type: Metadata, qualified: Bool = false) -> String {
        _typeName(type, qualified: qualified)
    }

    static func name(_ value: Any, qualified: Bool = false) -> String {
        _typeName(type(of: value), qualified: qualified)
    }

    static func describedName(_ value: Any) -> String { String(describing: type(of: value)) }
    static func typeKey(_ value: Any) -> ObjectIdentifier { ObjectIdentifier(type(of: value)) }
    static func isView(_ value: Any) -> Bool { value is any View }
    static func isViewModifier(_ value: Any) -> Bool { value is any ViewModifier }
    static func isClass(_ value: Any) -> Bool { type(of: value) is AnyClass }
    static func text(_ value: Any) -> Any? { value as? Text }
    static func isZStack(_ value: Any?) -> Bool { value is _ZStackLayout }
    static func isRectangle(_ value: Any) -> Bool { value is _ContentShapeModifier<Rectangle> }
    static func gesture(_ value: Any) -> Any? { value as? any Gesture }
    static func isAction(_ value: Any?) -> Bool { value is () -> Void }

    static func wraps(_ type: Metadata, _ modifier: Metadata) -> Bool {
        (type as? any ModifierWrapper.Type)?.wrappedModifier == modifier
    }

    @MainActor static func gestureValue(_ value: Any) -> Any {
        if let group = value as? any GestureComponents { return group.components }
        return value
    }
}
#endif
