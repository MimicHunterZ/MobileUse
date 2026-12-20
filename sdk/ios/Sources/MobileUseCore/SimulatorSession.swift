#if DEBUG && (os(macOS) || (os(iOS) && targetEnvironment(simulator)))
import Foundation
#if !MOBILEUSE_SINGLE_MODULE
import MobileUseProtocol
#endif
import Network

final class SimulatorSession: @unchecked Sendable {
    private static let defaultTimeoutMs = 10_000

    private struct UncheckedObject: @unchecked Sendable {
        let value: AnyObject
    }

    private enum ReplyPayload: Sendable {
        case raw(Data)
        case evalTarget(UncheckedObject)
    }

    private struct Reply: Sendable {
        let payload: ReplyPayload
        let base: NodeRegistry?
        let updated: NodeRegistry?
    }

    private var registry: NodeRegistry?
    private let objects = SessionObjects()
    private let evalSessionId: Int

    private struct PendingRequest {
        let token: UUID
        let task: Task<Void, Never>
        #if MOBILEUSE_PERFORMANCE
        let receivedAt: UInt64
        let decodeNs: UInt64
        #endif
    }

    let connection: NWConnection
    private let queue: DispatchQueue
    private let getTree: GetTree?
    private var requests: [String: PendingRequest] = [:]
    private var welcomed = false
    private var pendingForeground: Bool?
    private var pendingKeyboard: SessionKeyboardParams?

    init(connection: NWConnection, queue: DispatchQueue, getTree: GetTree?) {
        self.queue = queue
        self.getTree = getTree
        self.connection = connection
        self.evalSessionId = MobileUseEvalBridge.register(objects)
    }

    deinit {
        MobileUseEvalBridge.unregister(evalSessionId, objects)
        for request in requests.values { request.task.cancel() }
    }

    func close() {
        for request in requests.values { request.task.cancel() }
        requests.removeAll()
        MobileUseEvalBridge.unregister(evalSessionId, objects)
        connection.cancel()
    }

    func start(hello: SessionHelloParams) {
        connection.start(queue: queue)
        do {
            let params = try JSONDecoder().decode([String: JsonValue].self, from: JSONEncoder().encode(hello))
            try send(.event(RpcEvent(method: ProtocolMethods.sessionHello, params: params)))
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
        sendEvent(ProtocolMethods.sessionForeground, SessionForegroundParams(foreground: foreground))
    }

    func updateKeyboard(_ params: SessionKeyboardParams) {
        guard welcomed else {
            pendingKeyboard = params
            return
        }
        sendEvent(ProtocolMethods.sessionKeyboard, params)
    }

    private func sendEvent(_ method: String, _ params: some Encodable) {
        do {
            let data = try JSONEncoder().encode(params)
            let fields = try JSONDecoder().decode([String: JsonValue].self, from: data)
            try send(.event(RpcEvent(method: method, params: fields)))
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
                try handle(JSONDecoder().decode(RpcMessage.self, from: data))
                if !complete { receiveHeader() } else { connection.cancel() }
            } catch {
                connection.cancel()
            }
        }
    }

    private func handle(_ message: RpcMessage) throws {
        if !welcomed {
            guard case .event(let event) = message, event.method == ProtocolMethods.sessionWelcome,
                  let params = event.params else { throw InvalidMessage() }
            let welcome = try JSONDecoder().decode(SessionWelcomeParams.self, from: JSONEncoder().encode(params))
            guard welcome.protocol == ProtocolConstants.protocolVersion else { throw InvalidMessage() }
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
            guard case .int(let ts) = event.params?["ts"] else { throw InvalidMessage() }
            try send(.event(RpcEvent(method: ProtocolMethods.pong, params: ["ts": .int(ts)])))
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
        guard !id.isEmpty, requests[id] == nil else { throw InvalidMessage() }
        #if MOBILEUSE_PERFORMANCE
        let decodeStarted = DispatchTime.now().uptimeNanoseconds
        #endif
        func reject(_ code: ErrorCode, _ message: String) throws {
            #if MOBILEUSE_PERFORMANCE
            let duration = DispatchTime.now().uptimeNanoseconds - decodeStarted
            emitRpc(id: id, status: "error", decodeNs: duration, receivedAt: receivedAt)
            #endif
            try sendError(id, RpcError(code: code, message: message))
        }
        let params = request.params ?? [:]
        let timeoutMs = request.timeoutMs ?? Self.defaultTimeoutMs
        guard timeoutMs > 0 else {
            return try reject(.invalidArgs, "Invalid timeout")
        }
        func replyNow(_ value: some Encodable) throws {
            let result = try JSONDecoder().decode(JsonValue.self, from: JSONEncoder().encode(value))
            try send(.successResponse(RpcSuccessResponse(id: id, result: result)))
            #if MOBILEUSE_PERFORMANCE
            let duration = DispatchTime.now().uptimeNanoseconds - decodeStarted
            emitRpc(id: id, status: "ok", decodeNs: duration, receivedAt: receivedAt)
            #endif
        }
        let validIds = 1...Int(Int32.max)
        let options: UiGetTreeParams
        let mode: CaptureMode
        switch request.method {
        case ProtocolMethods.runtimeRelease:
            guard let query = try Self.decode(IosEvalReleaseParams.self, params) else {
                return try reject(.invalidArgs, "Invalid eval release request")
            }
            return try replyNow(IosEvalReleaseResult(released: objects.release(pinId: query.pinId)))
        case ProtocolMethods.runtimeResolve:
            guard let query = try Self.decode(IosEvalResolveParams.self, params) else {
                return try reject(.invalidArgs, "Invalid eval resolve request")
            }
            switch query.target {
            case .unbound:
                return try replyNow(IosEvalResolveResult(
                    session: evalSessionId,
                    bridgeModule: MobileUseEvalBridge.bridgeModuleName
                ))
            case .object(let evalObject):
                guard SessionObjects.isValidHandleFormat(evalObject.handle) else {
                    return try reject(.invalidArgs, "Invalid object handle")
                }
                guard let instance = objects.resolve(evalObject.handle) else {
                    return try reject(.staleRef, "Object collected or session changed")
                }
                let pinned = objects.pin(instance)
                return try replyNow(IosEvalResolveResult(
                    session: evalSessionId,
                    bridgeModule: MobileUseEvalBridge.bridgeModuleName,
                    pinId: pinned.pinId,
                    address: pinned.address
                ))
            case .node(let evalNode):
                guard validIds.contains(evalNode.localId) else {
                    return try reject(.invalidArgs, "Invalid eval node")
                }
                options = UiGetTreeParams(includeHidden: true, targetIds: [evalNode.localId])
                mode = .evalTarget(evalNode.localId)
            }
        case ProtocolMethods.uiGetTree:
            guard let query = try Self.decode(UiGetTreeParams.self, params),
                  query.targetIds.map({ !$0.isEmpty && $0.allSatisfy(validIds.contains) }) ?? true else {
                return try reject(.invalidArgs, "Invalid tree request")
            }
            options = query
            mode = .tree
        case ProtocolMethods.uiLocate:
            guard let query = try Self.decode(UiLocateParams.self, params), validIds.contains(query.localId) else {
                return try reject(.invalidArgs, "Invalid locate request")
            }
            options = UiGetTreeParams(includeHidden: true, targetIds: [query.localId])
            mode = .locate(query.localId)
        default:
            return try reject(.unsupported, "Unsupported method: \(request.method)")
        }
        guard let getTree else {
            return try reject(.unsupported, "UI unavailable")
        }
        let token = UUID()
        let base = registry
        #if MOBILEUSE_PERFORMANCE
        let decodeNs = DispatchTime.now().uptimeNanoseconds - decodeStarted
        #endif
        let deadline = DispatchTime.now() + .milliseconds(timeoutMs)
        let task = Task { [weak self, queue] in
            let response: Result<Reply, CaptureError>
            do {
                try Task.checkCancellation()
                response = .success(try await Self.capture(id, options, mode, base, getTree))
            } catch let error as CaptureError {
                response = .failure(error)
            } catch {
                response = .failure(CaptureError(.internal, "Failed to process UI request"))
            }
            guard !Task.isCancelled else { return }
            queue.async { [weak self] in
                self?.finish(id, token: token, response: response, deadline: deadline)
            }
        }
        #if MOBILEUSE_PERFORMANCE
        requests[id] = PendingRequest(token: token, task: task, receivedAt: receivedAt, decodeNs: decodeNs)
        #else
        requests[id] = PendingRequest(token: token, task: task)
        #endif
        queue.asyncAfter(deadline: deadline) { [weak self] in
            self?.finish(id, token: token, response: nil, deadline: deadline)
        }
    }

    private enum CaptureMode: Sendable {
        case tree
        case locate(Int)
        case evalTarget(Int)
    }

    @MainActor
    private static func evalInstance(_ resolved: AnyObject?) throws -> AnyObject {
        guard let resolved else {
            throw CaptureError(.staleRef, "Unknown or released node")
        }
        if let handle = resolved as? any NodeHandle {
            guard handle.isAlive else {
                throw CaptureError(.notHittable, "Requested node is detached")
            }
            guard let target = handle.evalTarget else {
                throw CaptureError(.unsupported, "No UIKit instance for this virtual node")
            }
            return target
        }
        return resolved
    }

    private static func capture(
        _ id: String, _ options: UiGetTreeParams, _ mode: CaptureMode, _ base: NodeRegistry?, _ getTree: GetTree
    ) async throws -> Reply {
        @MainActor @Sendable func collect() async throws -> (UiGetTreeResult, NodeRegistry, UiLocateResult?, UncheckedObject?, Int) {
            try Task.checkCancellation()
            let registry = NodeRegistry(continuing: base)
            let ids = options.targetIds ?? []
            guard ids.allSatisfy({ $0 <= registry.maxIssuedId }) else {
                throw CaptureError(.staleRef, "Unknown node in this session")
            }
            let capture = try await getTree(options, registry)
            try Task.checkCancellation()
            try registry.validate(ids, in: capture.tree)
            let location: UiLocateResult?
            let evalObject: UncheckedObject?
            switch mode {
            case .tree:
                location = nil
                evalObject = nil
            case .locate(let locateId):
                location = try capture.locate(locateId)
                evalObject = nil
            case .evalTarget(let evalId):
                location = nil
                evalObject = UncheckedObject(value: try evalInstance(registry.resolve(evalId)))
            }
            let count = registry.observedCount
            registry.releaseObservations()
            return (capture.tree, registry, location, evalObject, count)
        }
        #if MOBILEUSE_PERFORMANCE
        let dispatchedAt = DispatchTime.now().uptimeNanoseconds
        let (tree, registry, location, evalObject, count) = try await PerformanceContext.$requestId.withValue(id) {
            try await PerformanceContext.$mainDispatchedAt.withValue(dispatchedAt) {
                try await collect()
            }
        }
        #else
        let (tree, registry, location, evalObject, count) = try await collect()
        #endif
        try Task.checkCancellation()
        if let evalObject {
            return Reply(payload: .evalTarget(evalObject), base: base, updated: nil)
        }
        if let location {
            let result = try JSONDecoder().decode(JsonValue.self, from: JSONEncoder().encode(location))
            let response = RpcSuccessResponse(id: id, result: result)
            return Reply(payload: .raw(try JSONEncoder().encode(response)), base: base, updated: nil)
        }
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
        return Reply(payload: .raw(payload), base: base, updated: registry)
    }

    private static func decode<T: Codable>(_ type: T.Type, _ params: [String: JsonValue]) throws -> T? {
        let encoded = try JSONEncoder().encode(params)
        let options: T
        do {
            options = try JSONDecoder().decode(type, from: encoded)
        } catch {
            return nil
        }
        let roundTripped = try JSONDecoder().decode([String: JsonValue].self, from: JSONEncoder().encode(options))
        guard roundTripped == params else { return nil }
        return options
    }

    private func finish(_ id: String, token: UUID, response: Result<Reply, CaptureError>?, deadline: DispatchTime) {
        guard requests[id]?.token == token, let request = requests.removeValue(forKey: id) else { return }
        do {
            guard let response, .now() < deadline else {
                request.task.cancel()
                try sendError(id, RpcError(code: .timeout, message: "UI request timed out"))
                #if MOBILEUSE_PERFORMANCE
                emitRpc(id: id, status: "timeout", decodeNs: request.decodeNs, receivedAt: request.receivedAt)
                #endif
                return
            }
            switch response {
            case .success(let reply):
                guard registry === reply.base else {
                    try sendError(id, RpcError(code: .timeout, message: "UI capture superseded"))
                    return
                }
                switch reply.payload {
                case .raw(let data):
                    try send(data)
                case .evalTarget(let target):
                    let pinned = objects.pin(target.value)
                    let resolved = IosEvalResolveResult(
                        session: evalSessionId,
                        bridgeModule: MobileUseEvalBridge.bridgeModuleName,
                        pinId: pinned.pinId,
                        address: pinned.address
                    )
                    let result = try JSONDecoder().decode(JsonValue.self, from: JSONEncoder().encode(resolved))
                    try send(.successResponse(RpcSuccessResponse(id: id, result: result)))
                }
                if let updated = reply.updated { registry = updated }
                #if MOBILEUSE_PERFORMANCE
                emitRpc(id: id, status: "ok", decodeNs: request.decodeNs, receivedAt: request.receivedAt)
                #endif
            case .failure(let error):
                try sendError(id, error.error)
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

    private func sendError(_ id: String, _ error: RpcError) throws {
        try send(.errorResponse(RpcErrorResponse(id: id, error: error)))
    }

    private func send(_ message: RpcMessage) throws {
        try send(JSONEncoder().encode(message))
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
