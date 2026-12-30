#if DEBUG && (os(macOS) || (os(iOS) && targetEnvironment(simulator)))
import Foundation
#if !MOBILEUSE_SINGLE_MODULE
import MobileUseCore
import MobileUseProtocol
#endif
import Network

internal final class SimulatorSession: @unchecked Sendable {
    private static let defaultTimeoutMs = 10_000
    private static let validIds = 1...Int(Int32.max)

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

    private enum RequestKind: Equatable, Sendable {
        case standard
        case eval
        case inputEdit

        init(method: String) {
            switch method {
            case ProtocolMethods.runtimeExecute:
                self = .eval
            case ProtocolMethods.inputType, ProtocolMethods.inputFill, ProtocolMethods.inputPerformEditorAction:
                self = .inputEdit
            default:
                self = .standard
            }
        }

        var preExecutionReceipt: ErrorReceipt? {
            switch self {
            case .standard: nil
            case .eval: .eval(.not_started)
            case .inputEdit: .inputEdit(.not_sent)
            }
        }

        var timeoutReceipt: ErrorReceipt? {
            switch self {
            case .standard: nil
            case .eval: .eval(.unknown)
            case .inputEdit: .inputEdit(.unknown)
            }
        }

        var failureReceipt: ErrorReceipt? {
            switch self {
            case .standard: nil
            case .eval: .eval(.failed)
            case .inputEdit: .inputEdit(.unknown)
            }
        }
    }

    private enum ErrorReceipt: Equatable, Sendable {
        case eval(EvalExecution)
        case inputEdit(InputEditFailure)
    }

    private struct RequestFailure: Error, Sendable {
        let code: ErrorCode
        let message: String
        let receipt: ErrorReceipt?
    }

    private enum CaptureMode: Sendable {
        case tree
        case locate(UiLocateParams)
        case evalTarget(Int)
    }

    private typealias Work = @Sendable () async throws -> Reply
    private typealias Outcome<Result> = GeneratedRpcOutcome<Result, Work>

    private struct SessionRequestHandler: GeneratedRpcHandler {
        let session: SimulatorSession

        private func capture<Result>(
            _ id: String, _ options: UiGetTreeParams, _ mode: CaptureMode
        ) throws -> Outcome<Result> {
            guard let service = session.uiService else {
                throw CaptureError(.unsupported, "UI unavailable")
            }
            return .deferred { [base = session.registry] in
                try await SimulatorSession.capture(id, options, mode, base, service)
            }
        }

        func handleUiGetTree(
            id: String,
            params: UiGetTreeParams
        ) throws -> Outcome<UiGetTreeResult> {
            if let ids = params.targetIds, ids.isEmpty || !ids.allSatisfy(SimulatorSession.validIds.contains) {
                throw CaptureError(.invalidArgs, "Invalid tree request")
            }
            return try capture(id, params, .tree)
        }

        func handleUiLocate(
            id: String,
            params: UiLocateParams
        ) throws -> Outcome<UiLocateResult> {
            guard SimulatorSession.validIds.contains(params.localId) else {
                throw CaptureError(.invalidArgs, "Invalid locate request")
            }
            let options = UiGetTreeParams(includeHidden: true, targetIds: [params.localId])
            return try capture(id, options, .locate(params))
        }

        private func validate(_ target: EvalTarget) throws {
            switch target {
            case .unbound:
                break
            case .node(let node):
                guard SimulatorSession.validIds.contains(node.localId) else {
                    throw CaptureError(.invalidArgs, "Invalid eval node")
                }
            case .object(let object):
                guard SessionObjects.isValidHandleFormat(object.handle) else {
                    throw CaptureError(.invalidArgs, "Invalid object handle")
                }
            }
        }

        func handleRuntimeResolve(
            id: String,
            params: IosEvalResolveParams
        ) throws -> Outcome<IosEvalResolveResult> {
            try validate(params.target)
            switch params.target {
            case .unbound:
                return .immediate(session.resolveResult(pinning: nil))
            case .object(let object):
                guard let instance = session.objects.resolve(object.handle) else {
                    throw CaptureError(.staleRef, "Object collected or session changed")
                }
                return .immediate(session.resolveResult(pinning: instance))
            case .node(let node):
                let options = UiGetTreeParams(includeHidden: true, targetIds: [node.localId])
                return try capture(id, options, .evalTarget(node.localId))
            }
        }

        func handleRuntimeExecute(
            id: String,
            params: IosEvalExecuteParams
        ) throws -> Outcome<EvalValue> {
            guard !params.pinId.isEmpty else {
                throw CaptureError(.invalidArgs, "Invalid eval execution request")
            }
            guard let evaluation = session.objects.takeEvaluation(pinId: params.pinId) else {
                throw CaptureError(.staleRef, "No pending evaluation for this pin")
            }
            return .deferred { [objects = session.objects] in
                do {
                    let value = try await evaluation(objects)
                    return try SimulatorSession.encodedReply(GeneratedWireCodec.asResponse(value, id: id), capture: nil)
                } catch {
                    throw CaptureError(.evalFailed, MobileUseEvalBridge.failureMessage(error))
                }
            }
        }

        func handleRuntimeRelease(
            id _: String,
            params: EvalReleaseParams
        ) throws -> Outcome<EvalReleaseResult> {
            guard !params.pinId.isEmpty else {
                throw CaptureError(.invalidArgs, "Invalid eval release request")
            }
            return .immediate(EvalReleaseResult(released: session.objects.release(pinId: params.pinId)))
        }

        private func flutterService() throws -> any FlutterEvalService {
            guard let service = session.flutterEvalService else {
                throw CaptureError(.unsupported, "Flutter eval service is not registered")
            }
            return service
        }

        func handleRuntimeFlutterResolve(
            id: String,
            params: FlutterEvalResolveRpcParams
        ) throws -> Outcome<FlutterEvalResolveResult> {
            let service = try flutterService()
            if let ttl = params.pinTtlMs, !(1...Int(Int32.max)).contains(ttl) {
                throw CaptureError(.invalidArgs, "Invalid Flutter eval pin TTL")
            }
            try validate(params.target)
            session.usedFlutterEval = true
            let options = FlutterEvalResolveParams(
                target: params.target,
                session: session.evalSessionId,
                pinTtlMs: params.pinTtlMs
            )
            return .deferred { [base = session.registry] in
                let result = try await service.flutterResolve(options, nodes: base)
                return try SimulatorSession.encodedReply(GeneratedWireCodec.asResponse(result, id: id), capture: nil)
            }
        }

        func handleRuntimeFlutterRelease(
            id: String,
            params: EvalReleaseParams
        ) throws -> Outcome<EvalReleaseResult> {
            let service = try flutterService()
            guard !params.pinId.isEmpty else {
                throw CaptureError(.invalidArgs, "Invalid Flutter eval release request")
            }
            return .deferred {
                let result = try await service.flutterRelease(params)
                return try SimulatorSession.encodedReply(GeneratedWireCodec.asResponse(result, id: id), capture: nil)
            }
        }

        private func inputEdit(
            _ id: String,
            _ operation: @escaping @Sendable (any InputService) async throws -> InputEditResult
        ) throws -> Outcome<InputEditResult> {
            guard let service = session.inputService else {
                throw InputEditError(.unsupported, "Input service unavailable", delivery: .not_sent)
            }
            return .deferred {
                let result = try await operation(service)
                return try SimulatorSession.encodedReply(GeneratedWireCodec.asResponse(result, id: id), capture: nil)
            }
        }

        func handleInputType(
            id: String,
            params: InputTypeParams
        ) throws -> Outcome<InputEditResult> {
            guard !params.text.isEmpty else {
                throw InputEditError(.invalidArgs, "Invalid editor request", delivery: .not_sent)
            }
            return try inputEdit(id) { service in
                try await service.type(params.text)
            }
        }

        func handleInputFill(
            id: String,
            params: InputFillParams
        ) throws -> Outcome<InputEditResult> {
            try inputEdit(id) { service in
                try await service.fill(params.text)
            }
        }

        func handleInputPerformEditorAction(
            id: String,
            params _: InputPerformEditorActionParams
        ) throws -> Outcome<InputEditResult> {
            try inputEdit(id) { service in
                try await service.performEditorAction()
            }
        }
    }

    private var registry: NodeRegistry?
    private let objects = SessionObjects()
    private let evalSessionId: Int

    private struct PendingRequest {
        let token: UUID
        let task: Task<Void, Never>
        let kind: RequestKind
        #if MOBILEUSE_PERFORMANCE
        let receivedAt: UInt64
        let decodeNs: UInt64
        #endif
    }

    let connection: NWConnection
    private let queue: DispatchQueue
    private let uiService: (any UiService)?
    private let inputService: (any InputService)?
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
        inputService: (any InputService)? = nil,
        flutterEvalService: (any FlutterEvalService)?
    ) {
        self.queue = queue
        self.uiService = uiService
        self.inputService = inputService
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
        let kind = RequestKind(method: request.method)
        guard !id.isEmpty, requests[id] == nil else { throw InvalidMessage() }
        #if MOBILEUSE_PERFORMANCE
        let decodeStarted = DispatchTime.now().uptimeNanoseconds
        #endif
        func reject(_ code: ErrorCode, _ message: String, receipt: ErrorReceipt? = nil) throws {
            #if MOBILEUSE_PERFORMANCE
            let duration = DispatchTime.now().uptimeNanoseconds - decodeStarted
            emitRpc(id: id, status: "error", decodeNs: duration, receivedAt: receivedAt)
            #endif
            try sendError(id, code, message, receipt: receipt ?? kind.preExecutionReceipt)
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
        let action: Outcome<RpcSuccessResponse>
        do {
            action = try GeneratedDispatcher.dispatch(request, to: SessionRequestHandler(session: self))
        } catch let error as InputEditError {
            return try reject(error.code, error.message, receipt: .inputEdit(error.delivery))
        } catch let error as CaptureError {
            return try reject(error.code, error.message)
        }
        let work: Work
        switch action {
        case .immediate(let response):
            return try replyNow(response)
        case .deferred(let pending):
            work = pending
        }
        let token = UUID()
        #if MOBILEUSE_PERFORMANCE
        let decodeNs = DispatchTime.now().uptimeNanoseconds - decodeStarted
        #endif
        let deadline = DispatchTime.now() + .milliseconds(timeoutMs)
        let task = Task { [weak self, queue] in
            let response: Result<Reply, RequestFailure>
            do {
                try Task.checkCancellation()
                response = .success(try await work())
            } catch let error as InputEditError {
                response = .failure(RequestFailure(
                    code: error.code,
                    message: error.message,
                    receipt: .inputEdit(error.delivery)
                ))
            } catch let error as CaptureError {
                response = .failure(RequestFailure(
                    code: error.code,
                    message: error.message,
                    receipt: kind.failureReceipt
                ))
            } catch {
                response = .failure(RequestFailure(
                    code: .internal,
                    message: "Failed to process request",
                    receipt: kind.failureReceipt
                ))
            }
            // A snippet can cancel its own task. The request token in finish detects caller cancellation.
            guard kind == .eval || !Task.isCancelled else { return }
            queue.async { [weak self] in
                self?.finish(id, token: token, response: response, deadline: deadline)
            }
        }
        #if MOBILEUSE_PERFORMANCE
        requests[id] = PendingRequest(token: token, task: task, kind: kind, receivedAt: receivedAt, decodeNs: decodeNs)
        #else
        requests[id] = PendingRequest(token: token, task: task, kind: kind)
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

    private func finish(_ id: String, token: UUID, response: Result<Reply, RequestFailure>?, deadline: DispatchTime) {
        guard requests[id]?.token == token, let request = requests.removeValue(forKey: id) else { return }
        do {
            guard let response, .now() < deadline else {
                request.task.cancel()
                try sendError(id, .timeout, "Request timed out", receipt: request.kind.timeoutReceipt)
                #if MOBILEUSE_PERFORMANCE
                emitRpc(id: id, status: "timeout", decodeNs: request.decodeNs, receivedAt: request.receivedAt)
                #endif
                return
            }
            switch response {
            case .success(let reply):
                if let capture = reply.capture, registry !== capture.base {
                    try sendError(id, .timeout, "UI capture superseded", receipt: nil)
                    return
                }
                switch reply.payload {
                case .encoded(let data):
                    if request.kind == .eval, data.count > ProtocolConstants.maxFrameBytes {
                        try sendError(id, .evalFailed, "Eval result exceeds the RPC frame size", receipt: .eval(.failed))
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
                try sendError(id, error.code, error.message, receipt: error.receipt)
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

    private func sendError(_ id: String, _ code: ErrorCode, _ message: String, receipt: ErrorReceipt?) throws {
        let data: [String: JsonValue]?
        switch receipt {
        case nil:
            data = nil
        case .eval(let state):
            guard case .object(let fields) = GeneratedWireCodec.encodeEvalErrorData(.init(execution: state)) else {
                throw InvalidMessage()
            }
            data = fields
        case .inputEdit(let delivery):
            guard case .object(let fields) = GeneratedWireCodec.encodeInputEditErrorData(.init(delivery: delivery)) else {
                throw InvalidMessage()
            }
            data = fields
        }
        let error = RpcError(code: code, message: message, data: data)
        let payload = try GeneratedWireCodec.encodeMessage(.errorResponse(RpcErrorResponse(id: id, error: error)))
        if receipt == .eval(.failed), payload.count > ProtocolConstants.maxFrameBytes {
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
