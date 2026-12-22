#if DEBUG && (os(macOS) || (os(iOS) && targetEnvironment(simulator)))
import Foundation
#if !MOBILEUSE_SINGLE_MODULE
import MobileUse
import MobileUseProtocol
#endif

internal protocol FlutterChannelError {
    var code: String { get }
    var message: String? { get }
}

internal enum FlutterChannelReply: Equatable, Sendable {
    case string(String)
    case error(code: String, message: String?)
    case notImplemented
    case invalid

    internal init(rawReply: Any?, notImplementedSentinel: AnyObject?) {
        if let payload = rawReply as? String {
            self = .string(payload)
        } else if let error = rawReply as? any FlutterChannelError {
            self = .error(code: error.code, message: error.message)
        } else if let sentinel = notImplementedSentinel,
                  let object = rawReply as? NSObject,
                  object === sentinel {
            self = .notImplemented
        } else {
            self = .invalid
        }
    }

    #if !os(iOS)
    internal init(rawReply: Any?) {
        self.init(rawReply: rawReply, notImplementedSentinel: nil)
    }
    #endif
}

@MainActor
internal protocol FlutterEvalChannel: AnyObject {
    var ready: Bool { get }
    func invoke(_ method: String, arguments: String, completion: @escaping @Sendable (FlutterChannelReply) -> Void)
}

@MainActor
internal protocol FlutterEvalTarget: WeakEvalHandle {
    var elementId: Int { get }
    func resolveChannel() throws -> (any FlutterEvalChannel)?
}

internal struct IosFlutterEvalService: FlutterEvalService {
    private let activeChannels: @MainActor @Sendable () -> [any FlutterEvalChannel]

    internal init(activeChannels: @escaping @MainActor @Sendable () -> [any FlutterEvalChannel]) {
        self.activeChannels = activeChannels
    }

    @MainActor
    internal func flutterResolve(
        _ params: FlutterEvalResolveParams,
        nodes: (any EvalNodeLookup)?
    ) async throws -> FlutterEvalResolveResult {
        try Task.checkCancellation()
        guard params.session > 0 else {
            throw CaptureError(.invalidArgs, "Invalid Flutter eval session")
        }
        if let pinTtlMs = params.pinTtlMs, pinTtlMs <= 0 {
            throw CaptureError(.invalidArgs, "Invalid Flutter eval pin TTL")
        }
        switch params.target {
        case .unbound:
            return try await resolveUnbound(params)
        case .object:
            return try await resolveObject(params)
        case .node(let node):
            return try await resolveNode(localId: node.localId, params: params, nodes: nodes)
        }
    }

    @MainActor
    internal func flutterRelease(_ params: EvalReleaseParams) async throws -> EvalReleaseResult {
        try Task.checkCancellation()
        guard !params.pinId.isEmpty else {
            throw CaptureError(.invalidArgs, "Invalid Flutter eval release request")
        }
        for channel in activeChannels() where channel.ready {
            try Task.checkCancellation()
            let result = try await sendEval(
                channel: channel,
                method: FlutterEvalPayload.evalRelease,
                payload: FlutterEvalPayload.encodeReleaseParams(params),
                decode: FlutterEvalPayload.decodeReleaseResult
            )
            if result.released { return result }
        }
        return EvalReleaseResult(released: false)
    }

    @MainActor
    private func resolveUnbound(_ params: FlutterEvalResolveParams) async throws -> FlutterEvalResolveResult {
        let channels = activeChannels()
        guard !channels.isEmpty else {
            throw CaptureError(
                .notFound,
                "No active Flutter engine attached. Use --runtime native to evaluate in the native runtime."
            )
        }
        if channels.count > 1 {
            var candidates: [String] = []
            for (index, channel) in channels.enumerated() {
                try Task.checkCancellation()
                if !channel.ready {
                    candidates.append("engine#\(index + 1) (not ready)")
                    continue
                }
                do {
                    candidates.append(try await sendEvalResolve(channel: channel, params: params).isolateId)
                } catch is CaptureError {
                    candidates.append("engine#\(index + 1)")
                }
            }
            throw CaptureError(
                .ambiguous,
                "Multiple active Flutter engines attached (\(channels.count)): \(candidates.joined(separator: ", ")); bind a @ref or object handle."
            )
        }
        return try await sendEvalResolve(channel: channels[0], params: params)
    }

    @MainActor
    private func resolveObject(_ params: FlutterEvalResolveParams) async throws -> FlutterEvalResolveResult {
        let channels = activeChannels()
        guard !channels.isEmpty else {
            throw CaptureError(.staleRef, "No active Flutter engine for this object")
        }
        let readyChannels = channels.filter(\.ready)
        guard !readyChannels.isEmpty else {
            throw CaptureError(.notFound, "Flutter bridge channel is not ready yet")
        }
        for channel in readyChannels {
            try Task.checkCancellation()
            do {
                return try await sendEvalResolve(channel: channel, params: params)
            } catch let error as CaptureError where error.code == .staleRef {
                continue
            }
        }
        throw CaptureError(.staleRef, "Object collected or session changed")
    }

    @MainActor
    private func resolveNode(
        localId: Int,
        params: FlutterEvalResolveParams,
        nodes: (any EvalNodeLookup)?
    ) async throws -> FlutterEvalResolveResult {
        guard localId > 0 else {
            throw CaptureError(.invalidArgs, "Invalid eval node")
        }
        guard let nodes else {
            throw CaptureError(.staleRef, "Unknown node in this session")
        }
        let handle = try nodes.evalHandle(localId)
        guard let flutterTarget = handle as? any FlutterEvalTarget else {
            throw CaptureError(.invalidArgs, "Target @\(localId) is not a Flutter node")
        }
        guard let channel = try flutterTarget.resolveChannel() else {
            throw CaptureError(.staleRef, "Flutter channel is no longer registered")
        }
        return try await sendEvalResolve(
            channel: channel,
            params: FlutterEvalResolveParams(
                target: .node(.init(localId: flutterTarget.elementId)),
                session: params.session,
                pinTtlMs: params.pinTtlMs
            )
        )
    }

    @MainActor
    private func sendEvalResolve(
        channel: any FlutterEvalChannel,
        params: FlutterEvalResolveParams
    ) async throws -> FlutterEvalResolveResult {
        try await sendEval(
            channel: channel,
            method: FlutterEvalPayload.evalResolve,
            payload: FlutterEvalPayload.encodeResolveParams(params),
            decode: FlutterEvalPayload.decodeResolveResult
        )
    }

    @MainActor
    private func sendEval<Result>(
        channel: any FlutterEvalChannel,
        method: String,
        payload: String,
        decode: (String) throws -> Result
    ) async throws -> Result {
        guard channel.ready else {
            throw CaptureError(.notFound, "Flutter bridge channel is not ready yet")
        }
        let raw = try await Self.invokeEvalMethod(method) { complete in
            channel.invoke(method, arguments: payload, completion: complete)
        }
        do {
            return try decode(raw)
        } catch let error as FlutterDecodeError {
            throw CaptureError(.protocolMismatch, error.message)
        }
    }

    @MainActor
    internal static func invokeEvalMethod(
        _ method: String,
        send: (@escaping @Sendable (FlutterChannelReply) -> Void) -> Void
    ) async throws -> String {
        let (replies, continuation) = AsyncStream<FlutterChannelReply>.makeStream()
        try Task.checkCancellation()
        send { reply in
            continuation.yield(reply)
            continuation.finish()
        }
        for await reply in replies {
            try Task.checkCancellation()
            switch reply {
            case .string(let text):
                return text
            case .error(let code, let message):
                let parsed = ErrorCode(rawValue: code) ?? .internal
                let detail = message.flatMap { $0.isEmpty ? nil : $0 } ?? "Flutter channel error: \(code)"
                throw CaptureError(parsed, detail)
            case .notImplemented:
                throw CaptureError(.unsupported, "Flutter \(method) channel is unavailable")
            case .invalid:
                throw CaptureError(.protocolMismatch, "Invalid Flutter \(method) payload")
            }
        }
        throw CancellationError()
    }
}
#endif
