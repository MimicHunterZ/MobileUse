#if DEBUG && ((os(iOS) && targetEnvironment(simulator)) || MOBILEUSE_REPLAY)
#if !MOBILEUSE_SINGLE_MODULE
import MobileUseProtocol
#endif
import SwiftUI
#if canImport(UIKit)
import UIKit
#endif

protocol SwiftUIEnvironmentReading {
    var isEnabled: Bool { get }
    var mobileUseSource: SwiftUICallSite? { get }
}

// Live reads keep their native types. Only the host test knows the recording format.
protocol SwiftUIRuntimeReading {
    associatedtype Metadata
    associatedtype Environment: SwiftUIEnvironmentReading
    associatedtype Graph: SwiftUIGraphReading

    @MainActor static func graph(for host: UIView) throws -> Graph
    @MainActor static func isAlive(_ weakAttribute: UInt64) -> Bool
    static func typeName(_ type: Metadata, qualified: Bool) -> String
    static func name(_ value: Any, qualified: Bool) -> String
    static func describedName(_ value: Any) -> String
    static func typeKey(_ value: Any) -> ObjectIdentifier
    static func isView(_ value: Any) -> Bool
    static func isViewModifier(_ value: Any) -> Bool
    static func isClass(_ value: Any) -> Bool
    static func text(_ value: Any) -> Any?
    static func localization(_ key: String, table: String?, bundle: Any?, storage: Any) -> (template: String, locale: Locale)
    static func localizedResource(_ value: Any) -> String?
    static func attributedCharacters(_ value: Any) -> String?
    static func formatted(_ value: Any, using formatter: Any) -> String?
    static func isZStack(_ value: Any?) -> Bool
    static func isRectangle(_ value: Any) -> Bool
    static func wraps(_ type: Metadata, _ modifier: Metadata) -> Bool
    static func gesture(_ value: Any) -> Any?
    static func isAction(_ value: Any?) -> Bool
    @MainActor static func gestureValue(_ value: Any) -> Any
}

#if MOBILEUSE_REPLAY
typealias SwiftUIRuntime = RecordedSwiftUIRuntime
#else
typealias SwiftUIRuntime = LiveSwiftUIRuntime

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

extension EnvironmentValues: SwiftUIEnvironmentReading {}

enum LiveSwiftUIRuntime: SwiftUIRuntimeReading {
    typealias Metadata = Any.Type
    typealias Environment = EnvironmentValues

    @MainActor static func graph(for host: UIView) throws -> SwiftUIAttributeGraph {
        try SwiftUIAttributeGraph.shared.get()
    }

    @MainActor static func isAlive(_ weakAttribute: UInt64) -> Bool {
        guard case .success(let graph) = SwiftUIAttributeGraph.shared else { return false }
        return graph.isAlive(weakAttribute)
    }

    static func typeName(_ type: Metadata, qualified: Bool) -> String {
        _typeName(type, qualified: qualified)
    }

    static func name(_ value: Any, qualified: Bool) -> String {
        _typeName(type(of: value), qualified: qualified)
    }

    static func describedName(_ value: Any) -> String { String(describing: type(of: value)) }
    static func typeKey(_ value: Any) -> ObjectIdentifier { ObjectIdentifier(type(of: value)) }
    static func isView(_ value: Any) -> Bool { value is any View }
    static func isViewModifier(_ value: Any) -> Bool { value is any ViewModifier }
    static func isClass(_ value: Any) -> Bool { type(of: value) is AnyClass }
    static func text(_ value: Any) -> Any? { value as? Text }
    static func localization(_ key: String, table: String?, bundle: Any?, storage: Any) -> (template: String, locale: Locale) {
        let source = bundle as? Bundle ?? .main
        return (source.localizedString(forKey: key, value: nil, table: table), .current)
    }
    static func localizedResource(_ value: Any) -> String? {
        guard #available(iOS 16.0, *), let resource = value as? LocalizedStringResource else { return nil }
        return String(localized: resource)
    }
    static func attributedCharacters(_ value: Any) -> String? {
        guard let attributed = value as? AttributedString else { return nil }
        return String(attributed.characters)
    }
    static func formatted(_ value: Any, using formatter: Any) -> String? {
        (formatter as? Formatter)?.string(for: value)
    }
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
#endif
