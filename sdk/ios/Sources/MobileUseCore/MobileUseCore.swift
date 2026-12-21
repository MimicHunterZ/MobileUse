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

public protocol UiService: Sendable {
    @MainActor
    func getTree(_ params: UiGetTreeParams, registry: NodeRegistry) async throws -> UiGetTreeResult

    @MainActor
    func locate(_ params: UiLocateParams, registry: NodeRegistry) throws -> UiLocateResult
}

public struct CaptureError: Error, Equatable, Sendable {
    public let code: ErrorCode
    public let message: String

    public init(_ code: ErrorCode, _ message: String) {
        self.code = code
        self.message = message
    }
}
#endif
