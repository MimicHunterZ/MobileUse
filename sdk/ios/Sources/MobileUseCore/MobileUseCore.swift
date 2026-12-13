import MobileUseProtocol
import MobileUseRuntime

public enum MobileUseCore {
    public static let protocolVersion: Int = ProtocolConstants.protocolVersion
    public static let runtimeVersion: String = MobileUseRuntimeVersion
}

#if DEBUG
package typealias GetTree = @MainActor @Sendable (UiGetTreeParams) throws -> UiGetTreeResult

package struct CaptureError: Error {
    let error: RpcError

    package init(_ code: ErrorCode, _ message: String) {
        error = RpcError(code: code, message: message)
    }
}
#endif
