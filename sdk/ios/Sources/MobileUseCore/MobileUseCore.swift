#if !os(iOS) || (DEBUG && targetEnvironment(simulator))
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

@MainActor
public protocol EvalNodeLookup: Sendable {
    func evalHandle(_ id: Int) throws -> (any WeakEvalHandle)?
}

extension NodeRegistry: EvalNodeLookup {}

public protocol FlutterEvalService: Sendable {
    @MainActor
    func flutterResolve(
        _ params: FlutterEvalResolveParams,
        nodes: (any EvalNodeLookup)?
    ) async throws -> FlutterEvalResolveResult

    @MainActor
    func flutterRelease(_ params: EvalReleaseParams) async throws -> EvalReleaseResult

    @MainActor
    func flutterClose(_ params: FlutterEvalCloseParams)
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
#endif
