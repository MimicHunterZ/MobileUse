#if !MOBILEUSE_SINGLE_MODULE
import MobileUseProtocol
import MobileUseRuntime
#endif

public enum MobileUseCore {
    public static let protocolVersion: Int = ProtocolConstants.protocolVersion
    public static let runtimeVersion: String = MobileUseRuntimeVersion

    #if DEBUG && os(iOS) && targetEnvironment(simulator)
    package static func creationStack(_ view: AnyObject) -> [String] {
        MobileUseCreationStack(view)
    }
    #endif
}

#if DEBUG
@MainActor
public protocol SourceLocatedHandle: NodeHandle {
    func locate() throws -> UiLocateResult
}

package typealias GetTree = @MainActor @Sendable (UiGetTreeParams, NodeRegistry) async throws -> CapturedTree
package typealias Locate = @MainActor @Sendable (Int) throws -> UiLocateResult

package struct CapturedTree: Sendable {
    let tree: UiGetTreeResult
    let locate: Locate

    package init(tree: UiGetTreeResult, locate: @escaping Locate) {
        self.tree = tree
        self.locate = locate
    }
}

public struct CaptureError: Error {
    public let error: RpcError

    public init(_ code: ErrorCode, _ message: String) {
        error = RpcError(code: code, message: message)
    }
}
#endif
