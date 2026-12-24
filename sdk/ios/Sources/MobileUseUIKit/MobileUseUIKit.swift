#if !os(iOS) || (DEBUG && targetEnvironment(simulator))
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
    static var adapterRunner: NodeAdapterRunner {
        NodeAdapterRunner(adapters: adapters)
    }
    #endif
}
#endif
