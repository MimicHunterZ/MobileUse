#if !MOBILEUSE_SINGLE_MODULE
import MobileUseProtocol
import MobileUseRuntime
#endif

public enum MobileUseCore {
    public static let protocolVersion: Int = ProtocolConstants.protocolVersion
    public static let runtimeVersion: String = MobileUseRuntimeVersion
}

#if DEBUG
package typealias GetTree = @MainActor @Sendable (UiGetTreeParams) async throws -> UiGetTreeResult

public struct CaptureError: Error {
    public let error: RpcError

    public init(_ code: ErrorCode, _ message: String) {
        error = RpcError(code: code, message: message)
    }
}
#endif
