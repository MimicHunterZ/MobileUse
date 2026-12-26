#if DEBUG && (os(macOS) || (os(iOS) && targetEnvironment(simulator)))
import Foundation
#if !MOBILEUSE_SINGLE_MODULE
import MobileUseCore
import MobileUseProtocol
#endif
import Network
import os

internal final class SimulatorSession: @unchecked Sendable {
    private static let defaultTimeoutMs = 10_000
    private static let validIds = 1...Int(Int32.max)
    private static let probeLog = OSLog(subsystem: ProtocolConstants.logsProbeSubsystem, category: ProtocolConstants.logsProbeTag)

    private struct UncheckedObject: @unchecked Sendable {
        let value: AnyObject
    }

    private enum ReplyPayload: Sendable {
        case encoded(Data)
        case evalTarget(UncheckedObject)
    }

    private struct CaptureState: Sendable {
        let base: NodeRegistry?
        let updated: NodeRegistry?
    }

    private struct Reply: Sendable {
        let payload: ReplyPayload
        let capture: CaptureState?
    }

    private enum CaptureMode: Sendable {
        case tree
        case locate(UiLocateParams)
        case evalTarget(Int)
    }

    private enum DeferredAction: Sendable {
        case capture(UiGetTreeParams, CaptureMode)
        case execute(SessionObjects.Evaluation)
        case flutterResolve(FlutterEvalResolveRpcParams, any FlutterEvalService)
        case flutterRelease(EvalReleaseParams, any FlutterEvalService)
    }

    private struct SessionRequestHandler: GeneratedRpcHandler {
        let session: SimulatorSession

        func handleUiGetTree(
            id _: String,
            params: UiGetTreeParams
        ) throws -> GeneratedRpcOutcome<UiGetTreeResult, DeferredAction> {
            guard params.targetIds.map({ !$0.isEmpty && $0.allSatisfy(SimulatorSession.validIds.contains) }) ?? true else {
                throw CaptureError(.invalidArgs, "Invalid tree request")
            }
            return .deferred(.capture(params, .tree))
        }

        func handleUiLocate(
            id _: String,
            params: UiLocateParams
        ) throws -> GeneratedRpcOutcome<UiLocateResult, DeferredAction> {
            guard SimulatorSession.validIds.contains(params.localId) else {
                throw CaptureError(.invalidArgs, "Invalid locate request")
            }
            return .deferred(
                .capture(
                    UiGetTreeParams(includeHidden: true, targetIds: [params.localId]),
                    .locate(params)
                )
            )
        }

        func handleRuntimeResolve(
            id _: String,
            params: IosEvalResolveParams
        ) throws -> GeneratedRpcOutcome<IosEvalResolveResult, DeferredAction> {
            switch params.target {
            case .unbound:
                return .immediate(session.resolveResult(pinning: nil))
            case .object(let evalObject):
                guard SessionObjects.isValidHandleFormat(evalObject.handle) else {
                    throw CaptureError(.invalidArgs, "Invalid object handle")
                }
                guard let instance = session.objects.resolve(evalObject.handle) else {
                    throw CaptureError(.staleRef, "Object collected or session changed")
                }
                return .immediate(session.resolveResult(pinning: instance))
            case .node(let evalNode):
                guard SimulatorSession.validIds.contains(evalNode.localId) else {
                    throw CaptureError(.invalidArgs, "Invalid eval node")
                }
                return .deferred(
                    .capture(
                        UiGetTreeParams(includeHidden: true, targetIds: [evalNode.localId]),
                        .evalTarget(evalNode.localId)
                    )
                )
            }
        }

        func handleRuntimeExecute(
            id _: String,
            params: IosEvalExecuteParams
        ) throws -> GeneratedRpcOutcome<EvalValue, DeferredAction> {
            guard !params.pinId.isEmpty else {
                throw CaptureError(.invalidArgs, "Invalid eval execution request")
            }
            guard let evaluation = session.objects.takeEvaluation(pinId: params.pinId) else {
                throw CaptureError(.staleRef, "No pending evaluation for this pin")
            }
            return .deferred(.execute(evaluation))
        }

        func handleRuntimeRelease(
            id _: String,
            params: EvalReleaseParams
        ) throws -> GeneratedRpcOutcome<EvalReleaseResult, DeferredAction> {
            guard !params.pinId.isEmpty else {
                throw CaptureError(.invalidArgs, "Invalid eval release request")
            }
            return .immediate(EvalReleaseResult(released: session.objects.release(pinId: params.pinId)))
        }

        func handleRuntimeFlutterResolve(
            id _: String,
            params: FlutterEvalResolveRpcParams
        ) throws -> GeneratedRpcOutcome<FlutterEvalResolveResult, DeferredAction> {
            guard let flutterEvalService = session.flutterEvalService else {
                throw CaptureError(.unsupported, "Flutter eval service is not registered")
            }
            if let pinTtlMs = params.pinTtlMs, !(1...Int(Int32.max)).contains(pinTtlMs) {
                throw CaptureError(.invalidArgs, "Invalid Flutter eval pin TTL")
            }
            switch params.target {
            case .unbound:
                break
            case .node(let evalNode):
                guard SimulatorSession.validIds.contains(evalNode.localId) else {
                    throw CaptureError(.invalidArgs, "Invalid eval node")
                }
            case .object(let evalObject):
                guard SessionObjects.isValidHandleFormat(evalObject.handle) else {
                    throw CaptureError(.invalidArgs, "Invalid object handle")
                }
            }
            return .deferred(.flutterResolve(params, flutterEvalService))
        }

        func handleRuntimeFlutterRelease(
            id _: String,
            params: EvalReleaseParams
        ) throws -> GeneratedRpcOutcome<EvalReleaseResult, DeferredAction> {
            guard let flutterEvalService = session.flutterEvalService else {
                throw CaptureError(.unsupported, "Flutter eval service is not registered")
            }
            guard !params.pinId.isEmpty else {
                throw CaptureError(.invalidArgs, "Invalid Flutter eval release request")
            }
            return .deferred(.flutterRelease(params, flutterEvalService))
        }
    }

    private var registry: NodeRegistry?
    private let objects = SessionObjects()
    private let evalSessionId: Int

    private struct PendingRequest {
        let token: UUID
        let task: Task<Void, Never>
        let isEval: Bool
        #if MOBILEUSE_PERFORMANCE
        let receivedAt: UInt64
        let decodeNs: UInt64
        #endif
    }

    let connection: NWConnection
    private let queue: DispatchQueue
    private let uiService: (any UiService)?
    private let flutterEvalService: (any FlutterEvalService)?
    private var usedFlutterEval = false
    private var requests: [String: PendingRequest] = [:]
    private var welcomed = false
    private var pendingForeground: Bool?
    private var pendingKeyboard: SessionKeyboardParams?

    init(
        connection: NWConnection,
        queue: DispatchQueue,
        uiService: (any UiService)?,
        flutterEvalService: (any FlutterEvalService)?
    ) {
        self.queue = queue
        self.uiService = uiService
        self.flutterEvalService = flutterEvalService
        self.connection = connection
        self.evalSessionId = MobileUseEvalBridge.register(objects)
    }

    deinit {
        endSession()
    }

    func close() {
        endSession()
        connection.cancel()
    }

    private func endSession() {
        for request in requests.values { request.task.cancel() }
        requests.removeAll()
        MobileUseEvalBridge.unregister(evalSessionId, objects)
        guard usedFlutterEval, let flutterEvalService else { return }
        usedFlutterEval = false
        let params = FlutterEvalCloseParams(session: evalSessionId)
        DispatchQueue.main.async { flutterEvalService.flutterClose(params) }
    }

    func start(hello: SessionHelloParams) {
        connection.start(queue: queue)
        do {
            try send(.event(GeneratedWireCodec.asEvent(hello)))
            receiveHeader()
        } catch {
            connection.cancel()
        }
    }

    func updateForeground(_ foreground: Bool) {
        if !foreground { pendingKeyboard = nil }
        guard welcomed else {
            pendingForeground = foreground
            return
        }
        sendEvent(GeneratedWireCodec.asEvent(SessionForegroundParams(foreground: foreground)))
    }

    func updateKeyboard(_ params: SessionKeyboardParams) {
        guard welcomed else {
            pendingKeyboard = params
            return
        }
        sendEvent(GeneratedWireCodec.asEvent(params))
    }

    private func sendEvent(_ event: RpcEvent) {
        do {
            try send(.event(event))
        } catch {
            connection.cancel()
        }
    }

    private func receiveHeader() {
        connection.receive(minimumIncompleteLength: 4, maximumLength: 4) { [weak self] data, _, complete, error in
            guard let self else { return }
            guard error == nil, !complete, let data, data.count == 4 else {
                connection.cancel()
                return
            }
            let count = data.reduce(0) { ($0 << 8) | Int($1) }
            guard count > 0, count <= ProtocolConstants.maxFrameBytes else {
                connection.cancel()
                return
            }
            receivePayload(count)
        }
    }

    private func receivePayload(_ count: Int) {
        connection.receive(minimumIncompleteLength: count, maximumLength: count) { [weak self] data, _, complete, error in
            guard let self else { return }
            guard error == nil, let data, data.count == count else {
                connection.cancel()
                return
            }
            do {
                try handle(GeneratedWireCodec.decodeMessage(data))
                if !complete { receiveHeader() } else { connection.cancel() }
            } catch let rejection as SessionRejected {
                NSLog("MobileUse: session rejected by mobileuse-daemon: %@", rejection.reason.code.rawValue)
                connection.cancel()
            } catch {
                connection.cancel()
            }
        }
    }

    struct SessionRejected: Error {
        let reason: SessionRejectParams
    }

    static func validateHandshake(_ message: RpcMessage) throws {
        guard case .event(let event) = message else { throw InvalidMessage() }
        switch event.method {
        case ProtocolMethods.sessionReject:
            let reason = try GeneratedWireCodec.decodeSessionRejectParams(.object(event.params ?? [:]))
            throw SessionRejected(reason: reason)
        case ProtocolMethods.sessionWelcome:
            let welcome = try GeneratedWireCodec.decodeSessionWelcomeParams(.object(event.params ?? [:]))
            guard welcome.protocol == ProtocolConstants.protocolVersion else { throw InvalidMessage() }
        default:
            throw InvalidMessage()
        }
    }

    private func handle(_ message: RpcMessage) throws {
        if !welcomed {
            try Self.validateHandshake(message)
            welcomed = true
            if let pendingForeground {
                self.pendingForeground = nil
                updateForeground(pendingForeground)
            }
            if let pendingKeyboard {
                self.pendingKeyboard = nil
                updateKeyboard(pendingKeyboard)
            }
            return
        }

        switch message {
        case .event(let event) where event.method == ProtocolMethods.ping:
            let ping = try GeneratedWireCodec.decodePingParams(.object(event.params ?? [:]))
            try send(.event(GeneratedWireCodec.asEvent(PongParams(ts: ping.ts))))
        case .event(let event) where event.method == ProtocolMethods.logsProbe:
            let id = try GeneratedWireCodec.decodeLogsProbeParams(.object(event.params ?? [:])).id
            let match = id.range(of: ProtocolConstants.logsProbeIdPattern, options: .regularExpression)
            guard match == id.startIndex..<id.endIndex else { throw InvalidMessage() }
            os_log("%{public}@", log: Self.probeLog, type: .default, id)
        case .request(let request):
            try startRequest(request)
        case .cancel(let cancel):
            if let request = requests.removeValue(forKey: cancel.id) {
                request.task.cancel()
                #if MOBILEUSE_PERFORMANCE
                emitRpc(id: cancel.id, status: "cancelled", decodeNs: request.decodeNs, receivedAt: request.receivedAt)
                #endif
            }
        default:
            throw InvalidMessage()
        }
    }

    private func startRequest(_ request: RpcRequest) throws {
        #if MOBILEUSE_PERFORMANCE
        let receivedAt = DispatchTime.now().uptimeNanoseconds
        #endif
        let id = request.id
        let isEval = request.method == ProtocolMethods.runtimeExecute
        guard !id.isEmpty, requests[id] == nil else { throw InvalidMessage() }
        #if MOBILEUSE_PERFORMANCE
        let decodeStarted = DispatchTime.now().uptimeNanoseconds
        #endif
        func reject(_ code: ErrorCode, _ message: String) throws {
            #if MOBILEUSE_PERFORMANCE
            let duration = DispatchTime.now().uptimeNanoseconds - decodeStarted
            emitRpc(id: id, status: "error", decodeNs: duration, receivedAt: receivedAt)
            #endif
            try sendError(id, code, message, execution: isEval ? .not_started : nil)
        }
        let timeoutMs = request.timeoutMs ?? Self.defaultTimeoutMs
        guard timeoutMs > 0 else {
            return try reject(.invalidArgs, "Invalid timeout")
        }
        func replyNow(_ response: RpcSuccessResponse) throws {
            try send(.successResponse(response))
            #if MOBILEUSE_PERFORMANCE
            let duration = DispatchTime.now().uptimeNanoseconds - decodeStarted
            emitRpc(id: id, status: "ok", decodeNs: duration, receivedAt: receivedAt)
            #endif
        }
        let action: GeneratedDispatchResult<DeferredAction>
        do {
            action = try GeneratedDispatcher.dispatch(request, to: SessionRequestHandler(session: self))
        } catch let error as CaptureError {
            return try reject(error.code, error.message)
        }
        let deferred: DeferredAction
        switch action {
        case .immediate(let response):
            return try replyNow(response)
        case .deferred(let pending):
            deferred = pending
        }
        let token = UUID()
        let base = registry
        #if MOBILEUSE_PERFORMANCE
        let decodeNs = DispatchTime.now().uptimeNanoseconds - decodeStarted
        #endif
        let deadline = DispatchTime.now() + .milliseconds(timeoutMs)
        let work: @Sendable () async throws -> Reply
        switch deferred {
        case .capture(let options, let mode):
            guard let uiService else {
                return try reject(.unsupported, "UI unavailable")
            }
            work = { try await Self.capture(id, options, mode, base, uiService) }
        case .execute(let evaluation):
            work = { [objects] in
                do {
                    let value = try await evaluation(objects)
                    return try Self.encodedReply(GeneratedWireCodec.asResponse(value, id: id), capture: nil)
                } catch {
                    throw CaptureError(.evalFailed, MobileUseEvalBridge.failureMessage(error))
                }
            }
        case .flutterResolve(let params, let flutterEvalService):
            usedFlutterEval = true
            let sessionParams = FlutterEvalResolveParams(
                target: params.target,
                session: evalSessionId,
                pinTtlMs: params.pinTtlMs
            )
            work = {
                let result = try await flutterEvalService.flutterResolve(sessionParams, nodes: base)
                return try Self.encodedReply(GeneratedWireCodec.asResponse(result, id: id), capture: nil)
            }
        case .flutterRelease(let params, let flutterEvalService):
            work = {
                let result = try await flutterEvalService.flutterRelease(params)
                return try Self.encodedReply(GeneratedWireCodec.asResponse(result, id: id), capture: nil)
            }
        }
        let task = Task { [weak self, queue] in
            let response: Result<Reply, CaptureError>
            do {
                try Task.checkCancellation()
                response = .success(try await work())
            } catch let error as CaptureError {
                response = .failure(error)
            } catch {
                response = .failure(CaptureError(.internal, "Failed to process request"))
            }
            // A snippet can cancel its own task. The request token in finish detects caller cancellation.
            guard isEval || !Task.isCancelled else { return }
            queue.async { [weak self] in
                self?.finish(id, token: token, response: response, deadline: deadline)
            }
        }
        #if MOBILEUSE_PERFORMANCE
        requests[id] = PendingRequest(token: token, task: task, isEval: isEval, receivedAt: receivedAt, decodeNs: decodeNs)
        #else
        requests[id] = PendingRequest(token: token, task: task, isEval: isEval)
        #endif
        queue.asyncAfter(deadline: deadline) { [weak self] in
            self?.finish(id, token: token, response: nil, deadline: deadline)
        }
    }

    private enum CaptureOutcome: Sendable {
        case tree(UiGetTreeResult, NodeRegistry, Int)
        case locate(UiLocateResult)
        case evalTarget(UncheckedObject)
    }

    @MainActor
    private static func evalInstance(_ resolved: AnyObject?) throws -> AnyObject {
        guard let resolved else {
            throw CaptureError(.staleRef, "Unknown or released node")
        }
        if let handle = resolved as? any NodeHandle {
            guard let target = handle.evalTarget else {
                throw CaptureError(.unsupported, "No UIKit instance for this virtual node")
            }
            return target
        }
        return resolved
    }

    private static func capture(
        _ id: String, _ options: UiGetTreeParams, _ mode: CaptureMode, _ base: NodeRegistry?, _ uiService: any UiService
    ) async throws -> Reply {
        @MainActor @Sendable func collect() async throws -> CaptureOutcome {
            try Task.checkCancellation()
            let registry = NodeRegistry(continuing: base)
            let ids = options.targetIds ?? []
            guard ids.allSatisfy({ $0 <= registry.maxIssuedId }) else {
                throw CaptureError(.staleRef, "Unknown node in this session")
            }
            let tree = try await uiService.getTree(options, registry: registry)
            try Task.checkCancellation()
            try registry.validate(ids, in: tree)
            let outcome: CaptureOutcome
            switch mode {
            case .tree:
                outcome = .tree(tree, registry, registry.observedCount)
            case .locate(let locateParams):
                outcome = .locate(try uiService.locate(locateParams, registry: registry))
            case .evalTarget(let evalId):
                outcome = .evalTarget(UncheckedObject(value: try evalInstance(registry.resolve(evalId))))
            }
            registry.releaseObservations()
            return outcome
        }
        #if MOBILEUSE_PERFORMANCE
        let dispatchedAt = DispatchTime.now().uptimeNanoseconds
        let outcome = try await PerformanceContext.$requestId.withValue(id) {
            try await PerformanceContext.$mainDispatchedAt.withValue(dispatchedAt) {
                try await collect()
            }
        }
        #else
        let outcome = try await collect()
        #endif
        try Task.checkCancellation()
        switch outcome {
        case .evalTarget(let evalObject):
            return Reply(payload: .evalTarget(evalObject), capture: CaptureState(base: base, updated: nil))
        case .locate(let location):
            return try encodedReply(
                GeneratedWireCodec.asResponse(location, id: id),
                capture: CaptureState(base: base, updated: nil)
            )
        case .tree(let tree, let registry, let count):
            #if MOBILEUSE_PERFORMANCE
            let started = DispatchTime.now().uptimeNanoseconds
            #endif
            let payload = try encodeTreeResponse(id: id, result: tree, nodeCount: count)
            #if MOBILEUSE_PERFORMANCE
            let duration = DispatchTime.now().uptimeNanoseconds - started
            var usage = rusage()
            precondition(getrusage(RUSAGE_SELF, &usage) == 0)
            let record = "encode id=\(id) duration=\(duration) frameBytes=\(payload.count + 4) maxRSS=\(usage.ru_maxrss)\n"
            FileHandle.standardOutput.write(Data(record.utf8))
            #endif
            guard payload.count <= ProtocolConstants.maxFrameBytes else {
                throw CaptureError(.internal, "Snapshot exceeds the RPC frame size")
            }
            return Reply(payload: .encoded(payload), capture: CaptureState(base: base, updated: registry))
        }
    }

    private static func encodedReply(
        _ response: RpcSuccessResponse,
        capture: CaptureState?
    ) throws -> Reply {
        Reply(
            payload: .encoded(try GeneratedWireCodec.encodeMessage(.successResponse(response))),
            capture: capture
        )
    }

    private func resolveResult(pinning target: AnyObject?) -> IosEvalResolveResult {
        let pinned = objects.pin(target)
        return IosEvalResolveResult(
            session: evalSessionId,
            bridgeModule: MobileUseEvalBridge.bridgeModuleName,
            pinId: pinned.pinId,
            address: pinned.address
        )
    }

    private func finish(_ id: String, token: UUID, response: Result<Reply, CaptureError>?, deadline: DispatchTime) {
        guard requests[id]?.token == token, let request = requests.removeValue(forKey: id) else { return }
        do {
            guard let response, .now() < deadline else {
                request.task.cancel()
                try sendError(id, .timeout, "Request timed out", execution: request.isEval ? .unknown : nil)
                #if MOBILEUSE_PERFORMANCE
                emitRpc(id: id, status: "timeout", decodeNs: request.decodeNs, receivedAt: request.receivedAt)
                #endif
                return
            }
            switch response {
            case .success(let reply):
                if let capture = reply.capture, registry !== capture.base {
                    try sendError(id, .timeout, "UI capture superseded", execution: nil)
                    return
                }
                switch reply.payload {
                case .encoded(let data):
                    if request.isEval, data.count > ProtocolConstants.maxFrameBytes {
                        try sendError(id, .evalFailed, "Eval result exceeds the RPC frame size", execution: .failed)
                        return
                    }
                    try send(data)
                case .evalTarget(let target):
                    let resolved = resolveResult(pinning: target.value)
                    try send(.successResponse(GeneratedWireCodec.asResponse(resolved, id: id)))
                }
                if let updated = reply.capture?.updated { registry = updated }
                #if MOBILEUSE_PERFORMANCE
                emitRpc(id: id, status: "ok", decodeNs: request.decodeNs, receivedAt: request.receivedAt)
                #endif
            case .failure(let error):
                try sendError(id, error.code, error.message, execution: request.isEval ? .failed : nil)
                #if MOBILEUSE_PERFORMANCE
                emitRpc(id: id, status: "error", decodeNs: request.decodeNs, receivedAt: request.receivedAt)
                #endif
            }
        } catch {
            #if MOBILEUSE_PERFORMANCE
            emitRpc(id: id, status: "error", decodeNs: request.decodeNs, receivedAt: request.receivedAt)
            #endif
            connection.cancel()
        }
    }

    #if MOBILEUSE_PERFORMANCE
    private func emitRpc(id: String, status: String, decodeNs: UInt64, receivedAt: UInt64) {
        let now = DispatchTime.now().uptimeNanoseconds
        let totalNs = now > receivedAt ? now - receivedAt : 0
        let record = "rpc id=\(id) status=\(status) decode=\(decodeNs) total=\(totalNs)\n"
        FileHandle.standardOutput.write(Data(record.utf8))
    }
    #endif

    private func sendError(_ id: String, _ code: ErrorCode, _ message: String, execution: EvalExecution?) throws {
        let data = try execution.map { state in
            guard case .object(let fields) = GeneratedWireCodec.encodeEvalErrorData(.init(execution: state)) else {
                throw InvalidMessage()
            }
            return fields
        }
        let error = RpcError(code: code, message: message, data: data)
        let payload = try GeneratedWireCodec.encodeMessage(.errorResponse(RpcErrorResponse(id: id, error: error)))
        if execution == .failed, payload.count > ProtocolConstants.maxFrameBytes {
            let oversized = RpcError(code: code, message: "Eval error exceeds the RPC frame size", data: data)
            return try send(.errorResponse(RpcErrorResponse(id: id, error: oversized)))
        }
        try send(payload)
    }

    private func send(_ message: RpcMessage) throws {
        try send(try GeneratedWireCodec.encodeMessage(message))
    }

    private func send(_ payload: Data) throws {
        guard payload.count <= ProtocolConstants.maxFrameBytes else { throw InvalidMessage() }
        var size = UInt32(payload.count).bigEndian
        var frame = withUnsafeBytes(of: &size) { Data($0) }
        frame.append(payload)
        connection.send(content: frame, completion: .contentProcessed { [weak self] error in
            if error != nil { self?.connection.cancel() }
        })
    }
}

private struct InvalidMessage: Error {}
#endif
