#if DEBUG && ((os(iOS) && targetEnvironment(simulator)) || MOBILEUSE_REPLAY)
#if !MOBILEUSE_SINGLE_MODULE
import MobileUseCore
#endif

struct SwiftUIIdentity: NodeCandidate {
    let weakAttribute: UInt64
    let type: ObjectIdentifier

    @MainActor var isAlive: Bool {
        SwiftUIRuntime.isAlive(weakAttribute)
    }
}
#endif
