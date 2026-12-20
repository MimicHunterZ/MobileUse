#if !MOBILEUSE_SINGLE_MODULE
import MobileUseCore
#endif

#if canImport(UIKit)
import UIKit
#endif

public enum MobileUseUIKit {
    public static let providerId = "uikit"

    #if DEBUG && os(iOS)
    @MainActor
    private static var providers: [any NodeProvider] = [SwiftUIProvider()]

    @MainActor
    private static var adapters: [any NodeAdapter] = []

    @MainActor
    public static func registerProvider(_ provider: any NodeProvider) {
        providers.removeAll { $0.id == provider.id }
        providers.append(provider)
        providers.sort { $0.priority > $1.priority }
    }

    @MainActor
    public static func unregisterProvider(id: String) {
        providers.removeAll { $0.id == id }
    }

    @MainActor
    public static func registerAdapter(_ adapter: any NodeAdapter) {
        adapters.append(adapter)
    }

    @MainActor
    static var registeredProviders: [any NodeProvider] {
        providers
    }

    @MainActor
    static var registeredAdapters: [any NodeAdapter] {
        adapters
    }

    @MainActor
    static func adapter(for candidate: AnyObject) -> (any NodeAdapter)? {
        findAdapter(for: candidate, in: adapters)
    }

    @MainActor
    static func findAdapter(for candidate: AnyObject, in adapters: [any NodeAdapter]) -> (any NodeAdapter)? {
        guard !adapters.isEmpty else { return nil }
        var current: AnyClass? = type(of: candidate)
        while let cls = current {
            if let exact = adapters.first(where: { $0.targetType == cls }) {
                return exact
            }
            current = class_getSuperclass(cls)
        }
        return adapters.first { $0.matches(candidate) }
    }
    #endif
}
