#if DEBUG && (os(macOS) || (os(iOS) && targetEnvironment(simulator)))
import Foundation
import MobileUseProtocol
import Network

final class SimulatorSession: @unchecked Sendable {
    private static let defaultCaptureTimeoutMs = 10_000

    let connection: NWConnection
    private let queue: DispatchQueue
    private let getTree: GetTree?
    private var requests: [String: (token: UUID, task: Task<Void, Never>)] = [:]
    private var welcomed = false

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
            return
        }

        switch message {
        case .event(let event) where event.method == ProtocolMethods.ping:
            guard case .int(let ts) = event.params?["ts"] else { throw InvalidMessage() }
            try send(.event(RpcEvent(method: ProtocolMethods.pong, params: ["ts": .int(ts)])))
        case .request(let request):
            try startCapture(request)
        case .cancel(let cancel):
            requests.removeValue(forKey: cancel.id)?.task.cancel()
        default:
            throw InvalidMessage()
        }
    }

    private func startCapture(_ request: RpcRequest) throws {
        let id = request.id
        guard !id.isEmpty, requests[id] == nil else { throw InvalidMessage() }
        guard request.method == ProtocolMethods.uiGetTree, let getTree else {
            return try sendError(id, RpcError(code: .unsupported, message: "Unsupported method: \(request.method)"))
        }
        let params = request.params ?? [:]
        let timeoutMs = request.timeoutMs ?? Self.defaultCaptureTimeoutMs
        guard timeoutMs > 0, let options = try Self.decodeGetTreeParams(params) else {
            return try sendError(id, RpcError(code: .invalidArgs, message: "Invalid ui.getTree request"))
        }
        let token = UUID()
        let deadline = DispatchTime.now() + .milliseconds(timeoutMs)
        let task = Task { [weak self, queue] in
            let response: Result<Data, CaptureError>
            do {
                try Task.checkCancellation()
                let tree = try await getTree(options)
                try Task.checkCancellation()
                #if MOBILEUSE_PERFORMANCE
                let started = DispatchTime.now().uptimeNanoseconds
                #endif
                let payload = try encodeTreeResponse(id: id, result: tree)
                #if MOBILEUSE_PERFORMANCE
                let duration = DispatchTime.now().uptimeNanoseconds - started
                var usage = rusage()
                precondition(getrusage(RUSAGE_SELF, &usage) == 0)
                let record = "encode \(duration) \(payload.count + 4) \(usage.ru_maxrss)\n"
                FileHandle.standardOutput.write(Data(record.utf8))
                #endif
                guard payload.count <= ProtocolConstants.maxFrameBytes else {
                    throw CaptureError(.internal, "Snapshot exceeds the RPC frame size")
                }
                response = .success(payload)
            } catch let error as CaptureError {
                response = .failure(error)
            } catch {
                response = .failure(CaptureError(.internal, "Failed to capture or encode the snapshot"))
            }
            guard !Task.isCancelled else { return }
            queue.async { [weak self] in
                self?.finish(id, token: token, response: response, deadline: deadline)
            }
        }
        requests[id] = (token, task)
        queue.asyncAfter(deadline: deadline) { [weak self] in
            self?.finish(id, token: token, response: nil, deadline: deadline)
        }
    }

    private static func decodeGetTreeParams(_ params: [String: JsonValue]) throws -> UiGetTreeParams? {
        let encoded = try JSONEncoder().encode(params)
        let options: UiGetTreeParams
        do {
            options = try JSONDecoder().decode(UiGetTreeParams.self, from: encoded)
        } catch {
            return nil
        }
        let roundTripped = try JSONDecoder().decode([String: JsonValue].self, from: JSONEncoder().encode(options))
        guard roundTripped == params else { return nil }
        return options
    }

    private func finish(_ id: String, token: UUID, response: Result<Data, CaptureError>?, deadline: DispatchTime) {
        guard requests[id]?.token == token, let request = requests.removeValue(forKey: id) else { return }
        do {
            guard let response, .now() < deadline else {
                request.task.cancel()
                return try sendError(id, RpcError(code: .timeout, message: "Capture timed out"))
            }
            switch response {
            case .success(let data): try send(data)
            case .failure(let error): try sendError(id, error.error)
            }
        } catch {
            connection.cancel()
        }
    }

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
