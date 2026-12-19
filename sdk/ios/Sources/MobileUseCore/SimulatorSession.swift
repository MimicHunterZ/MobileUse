#if DEBUG && (os(macOS) || (os(iOS) && targetEnvironment(simulator)))
import Foundation
#if !MOBILEUSE_SINGLE_MODULE
import MobileUseProtocol
#endif
import Network

final class SimulatorSession: @unchecked Sendable {
    private static let defaultTimeoutMs = 10_000

    private struct Reply: Sendable {
        let data: Data
        let locate: Locate?
    }

    private var captureToken: UUID?
    private var snapshot: (generation: String, locate: Locate)?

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
    }

    deinit {
        for request in requests.values { request.task.cancel() }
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
        let token = UUID()
        let operation: @Sendable () async throws -> Reply
        guard let getTree else {
            return try reject(.unsupported, "UI unavailable")
        }
        switch request.method {
        case ProtocolMethods.uiGetTree:
            guard let options = try Self.decode(UiGetTreeParams.self, params) else {
                return try reject(.invalidArgs, "Invalid tree request")
            }
            snapshot = nil
            captureToken = token
            operation = { try await Self.capture(id, options, getTree) }
        case ProtocolMethods.uiLocate:
            guard let query = try Self.decode(UiLocateParams.self, params),
                  !query.generation.isEmpty, (1...Int(Int32.max)).contains(query.localId) else {
                return try reject(.invalidArgs, "Invalid locate request")
            }
            guard let snapshot, snapshot.generation == query.generation else {
                return try reject(.staleRef, "Snapshot expired")
            }
            operation = {
                let location = try await snapshot.locate(query.localId)
                let result = try JSONDecoder().decode(JsonValue.self, from: JSONEncoder().encode(location))
                let response = RpcSuccessResponse(id: id, result: result)
                return Reply(data: try JSONEncoder().encode(response), locate: nil)
            }
        default:
            return try reject(.unsupported, "Unsupported method: \(request.method)")
        }
        #if MOBILEUSE_PERFORMANCE
        let decodeNs = DispatchTime.now().uptimeNanoseconds - decodeStarted
        #endif
        let deadline = DispatchTime.now() + .milliseconds(timeoutMs)
        let task = Task { [weak self, queue] in
            let response: Result<Reply, CaptureError>
            do {
                try Task.checkCancellation()
                response = .success(try await operation())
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

    private static func capture(_ id: String, _ options: UiGetTreeParams, _ getTree: GetTree) async throws -> Reply {
        #if MOBILEUSE_PERFORMANCE
        let dispatchedAt = DispatchTime.now().uptimeNanoseconds
        let capture = try await PerformanceContext.$requestId.withValue(id) {
            try await PerformanceContext.$mainDispatchedAt.withValue(dispatchedAt) {
                try await getTree(options, id)
            }
        }
        #else
        let capture = try await getTree(options, id)
        #endif
        try Task.checkCancellation()
        #if MOBILEUSE_PERFORMANCE
        let started = DispatchTime.now().uptimeNanoseconds
        #endif
        let payload = try encodeTreeResponse(id: id, result: capture.tree)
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
        return Reply(data: payload, locate: capture.locate)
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
                try send(reply.data)
                if let locate = reply.locate, token == captureToken {
                    snapshot = (id, locate)
                }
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
