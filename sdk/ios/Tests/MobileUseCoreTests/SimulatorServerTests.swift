#if DEBUG && os(macOS)
import Darwin
import Foundation
import MobileUseCore
import MobileUseProtocol
import Testing

private struct Client {
    let fd: Int32

    init(port: UInt16) throws {
        let socket = socket(AF_INET, SOCK_STREAM, 0)
        guard socket >= 0 else { throw POSIXError(.EIO) }
        var timeout = timeval(tv_sec: 5, tv_usec: 0)
        setsockopt(socket, SOL_SOCKET, SO_RCVTIMEO, &timeout, socklen_t(MemoryLayout.size(ofValue: timeout)))
        var address = sockaddr_in()
        address.sin_family = sa_family_t(AF_INET)
        address.sin_port = port.bigEndian
        address.sin_addr.s_addr = INADDR_LOOPBACK.bigEndian
        let result = withUnsafePointer(to: &address) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                connect(socket, $0, socklen_t(MemoryLayout<sockaddr_in>.size))
            }
        }
        guard result == 0 else {
            close(socket)
            throw POSIXError(.ECONNREFUSED)
        }
        fd = socket
    }

    func send(_ data: Data) throws {
        let sent = data.withUnsafeBytes { Darwin.send(fd, $0.baseAddress, data.count, 0) }
        try #require(sent == data.count)
    }

    func receive(_ count: Int) throws -> Data {
        var data = Data(count: count)
        let size = data.withUnsafeMutableBytes { recv(fd, $0.baseAddress, count, MSG_WAITALL) }
        try #require(size == count)
        return data
    }

    func readMessage() throws -> RpcMessage {
        let size = try receive(4).reduce(0) { ($0 << 8) | Int($1) }
        try #require(size > 0 && size <= ProtocolConstants.maxFrameBytes)
        return try JSONDecoder().decode(RpcMessage.self, from: receive(size))
    }

    func expectDisconnect() {
        var byte: UInt8 = 0
        let length = recv(fd, &byte, 1, 0)
        #expect(length == 0 || (length == -1 && errno == ECONNRESET))
    }
}

private func frame(_ json: String) -> Data {
    var length = UInt32(json.utf8.count).bigEndian
    return withUnsafeBytes(of: &length) { Data($0) } + Data(json.utf8)
}

private func welcomeFrame() throws -> Data {
    let welcome = SessionWelcomeParams(
        protocol: ProtocolConstants.protocolVersion, daemonVersion: "1", sessionId: "s"
    )
    let params = try JSONDecoder().decode([String: JsonValue].self, from: JSONEncoder().encode(welcome))
    let message = RpcMessage.event(.init(method: ProtocolMethods.sessionWelcome, params: params))
    return try frame(String(decoding: JSONEncoder().encode(message), as: UTF8.self))
}

private func start(_ server: SimulatorServer, hello: SessionHelloParams) async throws -> UInt16 {
    let (ports, continuation) = AsyncStream<UInt16>.makeStream()
    server.start(sdk: hello.sdk, app: hello.app, device: hello.device, screen: hello.screen) {
        continuation.yield($0)
    }
    var iterator = ports.makeAsyncIterator()
    let port = await iterator.next()
    return try #require(port)
}

@Test(.timeLimit(.minutes(1)))
func simulatorSession() async throws {
    let runtimeModule = ModuleDescriptor(
        name: ProtocolMethods.runtimeModule,
        version: 1,
        methods: [ProtocolMethods.runtimeResolveMethod, ProtocolMethods.runtimeReleaseMethod]
    )
    let hello = SessionHelloParams(
        protocol: ProtocolConstants.protocolVersion,
        sdk: SdkInfo(version: "1", platform: .ios),
        app: AppInfo(id: "test", name: "Test", version: "1", pid: Int(getpid())),
        device: DeviceInfo(osVersion: "16", model: "Simulator", simulatorUdid: UUID().uuidString),
        screen: ScreenInfo(width: 393, height: 852, unit: .pt, scale: 3, rotation: 0),
        modules: [runtimeModule], foreground: true
    )
    let occupied = SimulatorServer(ports: 49152...65535, getTree: nil)
    defer { occupied.stop() }
    let firstPort = try await start(occupied, hello: hello)
    let server = SimulatorServer(ports: firstPort...65535, getTree: nil)
    defer { server.stop() }
    let port = try await start(server, hello: hello)
    try #require(port > firstPort)

    let client = try Client(port: port)
    defer { close(client.fd) }
    let message = try client.readMessage()
    guard case .event(let event) = message else {
        Issue.record("Expected session hello")
        return
    }
    #expect(event.method == ProtocolMethods.sessionHello)
    let params = try JSONEncoder().encode(event.params)
    #expect(try JSONDecoder().decode(SessionHelloParams.self, from: params) == hello)

    let welcome = try welcomeFrame()
    server.enterBackground()
    let ping = frame(#"{"method":"ping","params":{"ts":1733760000000}}"#)
    let request = frame(#"{"id":"1","method":"ui.getTree"}"#)
    try client.send(welcome.prefix(2))
    try client.send(welcome.dropFirst(2).prefix(5))
    try client.send(welcome.dropFirst(7) + ping + request)
    func expectForeground(_ expected: Bool) throws {
        guard case .event(let event) = try client.readMessage() else {
            Issue.record("Expected a foreground event")
            return
        }
        #expect(event.method == ProtocolMethods.sessionForeground)
        let data = try JSONEncoder().encode(event.params)
        #expect(try JSONDecoder().decode(SessionForegroundParams.self, from: data).foreground == expected)
    }
    try expectForeground(false)
    #expect(try client.readMessage() == .event(RpcEvent(method: "pong", params: ["ts": .int(1733760000000)])))
    guard case .errorResponse(let response) = try client.readMessage() else {
        Issue.record("Expected error response")
        return
    }
    #expect(response.id == "1")
    #expect(response.error.code == .unsupported)

    server.start(sdk: hello.sdk, app: hello.app, device: hello.device, screen: hello.screen) { _ in
        Issue.record("Resuming must reuse the listener")
    }
    try expectForeground(true)

    for invalid in [
        frame(#"{"method":"session.reject","params":{"code":"PROTOCOL_MISMATCH","message":"unsupported"}}"#),
        frame(#"{"method":"session.welcome","params":{"protocol":0,"daemonVersion":"1","sessionId":"s"}}"#),
        Data([1, 0, 0, 1]),
    ] {
        let next = try Client(port: port)
        defer { close(next.fd) }
        #expect(try next.readMessage() == message)
        try next.send(invalid)
        next.expectDisconnect()
    }
    client.expectDisconnect()
}

@MainActor
private final class Scene {
    var view = NSObject()
    var line = 2

    func replaceView() { view = NSObject() }
    func update() { line = 12 }
}

@Test(.timeLimit(.minutes(1)))
func simulatorSessionGetTreeParamsValidation() async throws {
    let screen = ScreenInfo(width: 393, height: 852, unit: .pt, scale: 3, rotation: 0)
    let hello = SessionHelloParams(
        protocol: ProtocolConstants.protocolVersion,
        sdk: SdkInfo(version: "1", platform: .ios),
        app: AppInfo(id: "test", name: "Test", version: "1", pid: Int(getpid())),
        device: DeviceInfo(osVersion: "16", model: "Simulator", simulatorUdid: UUID().uuidString),
        screen: screen,
        modules: [], foreground: true
    )
    let (events, progress) = AsyncStream<String>.makeStream()
    let (late, release) = AsyncStream<CheckedContinuation<Void, Never>>.makeStream()
    var iterator = events.makeAsyncIterator()
    let scene = await Scene()
    let server = SimulatorServer(ports: 49152...65535) { options, registry in
        if options.includeHidden == true && options.targetIds == nil {
            _ = registry.idFor(NSObject())
            progress.yield("started")
            do {
                try await Task.sleep(nanoseconds: 10_000_000_000)
            } catch is CancellationError {
                progress.yield("cancelled")
                await withCheckedContinuation { release.yield($0) }
            }
            progress.yield("late")
        }
        let page = registry.idFor(scene)
        let id = registry.idFor(scene.view)
        let row = RawNode(
            id: id, className: "Text", simpleName: "Text",
            bounds: Rect(x: 1, y: 1, width: 30, height: 24), state: NodeState(enabled: true),
            actions: [], origin: "test"
        )
        let line = scene.line
        return CapturedTree(
            tree: UiGetTreeResult(screen: screen, maxLocalId: registry.maxIssuedId, roots: [row],
                                  pages: [PageNode(id: page, className: "Page", simpleName: "Page", rootId: id)])
        ) { _ in
            .swiftUI(.init(calls: [.init(file: "Screen.swift", line: line, column: 7, call: "Text")]))
        }
    }
    defer { server.stop() }
    let port = try await start(server, hello: hello)

    let client = try Client(port: port)
    defer { close(client.fd) }
    guard case .event(let event) = try client.readMessage() else {
        Issue.record("Expected session hello")
        return
    }
    #expect(event.method == ProtocolMethods.sessionHello)
    let params = try JSONEncoder().encode(event.params)
    let announced = try JSONDecoder().decode(SessionHelloParams.self, from: params)
    let methods = announced.modules.flatMap { module in
        module.methods.map { "\(module.name).\($0)" }
    }
    try #require(methods == [
        ProtocolMethods.uiGetTree,
        ProtocolMethods.uiLocate,
        ProtocolMethods.runtimeResolve,
        ProtocolMethods.runtimeRelease,
    ])
    let method = try #require(methods.first)

    let welcome = try welcomeFrame()
    try client.send(welcome)

    for (id, json) in [
        ("unknown", #"{"id":"unknown","method":"ui.getTree","params":{"unknownKey":true}}"#),
        ("wrongType", #"{"id":"wrongType","method":"ui.getTree","params":{"includeHidden":"yes"}}"#),
        ("badTimeout", #"{"id":"badTimeout","method":"ui.getTree","timeoutMs":0}"#),
    ] {
        try client.send(frame(json))
        guard case .errorResponse(let response) = try client.readMessage() else {
            Issue.record("Expected invalidArgs error for \(id)")
            return
        }
        #expect(response.id == id)
        #expect(response.error.code == .invalidArgs)
    }

    try client.send(frame(#"{"id":"bad","method":"ui.unregistered"}"#))
    guard case .errorResponse(let rejected) = try client.readMessage() else {
        Issue.record("Expected unsupported method")
        return
    }
    #expect(rejected.error.code == .unsupported)

    func send(_ message: RpcMessage) throws {
        let data = try JSONEncoder().encode(message)
        try client.send(frame(String(decoding: data, as: UTF8.self)))
    }
    try send(.request(.init(id: "ok", method: method, params: ["includeHidden": .bool(true)])))
    let started = await iterator.next()
    try #require(started == "started")
    try send(.cancel(.init(id: "ok")))
    let cancelled = await iterator.next()
    try #require(cancelled == "cancelled")

    try client.send(frame(#"{"id":"ok","method":"\#(method)","params":{"includeHidden":false}}"#))
    guard case .successResponse(let response) = try client.readMessage() else {
        Issue.record("Expected success response")
        return
    }
    #expect(response.id == "ok")
    guard case .object(let result) = response.result else {
        Issue.record("Missing tree result")
        return
    }
    #expect(result["maxLocalId"] == .int(2))
    #expect(result["generation"] == nil)

    var waiting = late.makeAsyncIterator()
    await waiting.next()?.resume()
    let completed = await iterator.next()
    try #require(completed == "late")

    func locate(_ localId: Int64) throws -> RpcMessage {
        try send(.request(.init(id: "lookup", method: ProtocolMethods.uiLocate,
                                params: ["localId": .int(localId)])))
        return try client.readMessage()
    }
    func query(_ ids: [Int64]) throws -> RpcMessage {
        try send(.request(.init(id: "tree", method: method,
                                params: ["targetIds": .array(ids.map(JsonValue.int))])))
        return try client.readMessage()
    }
    for ids: [Int64] in [[], [0], [1, -1], [Int64(Int32.max) + 1]] {
        guard case .errorResponse(let invalid) = try query(ids) else {
            Issue.record("Expected an invalid target error")
            return
        }
        #expect(invalid.error.code == .invalidArgs)
    }
    await scene.update()
    guard case .errorResponse(let bad) = try locate(0),
          case .errorResponse(let old) = try locate(3),
          case .successResponse(let found) = try locate(2),
          case .successResponse = try query([1, 2]) else {
        Issue.record("Unexpected session query result")
        return
    }
    #expect(bad.error.code == .invalidArgs)
    #expect(old.error.code == .staleRef)
    let location = try JSONDecoder().decode(UiLocateResult.self, from: JSONEncoder().encode(found.result))
    #expect(location == .swiftUI(.init(calls: [.init(file: "Screen.swift", line: 12, column: 7, call: "Text")])))
    await scene.replaceView()
    guard case .errorResponse(let released) = try locate(2),
          case .errorResponse(let removed) = try query([2]),
          case .successResponse(let next) = try query([1]),
          case .object(let updated) = next.result else {
        Issue.record("Expected released node rejection and preserved page binding")
        return
    }
    #expect(released.error.code == .staleRef)
    #expect(removed.error.code == .staleRef)
    #expect(updated["maxLocalId"] == .int(3))
}
#endif
