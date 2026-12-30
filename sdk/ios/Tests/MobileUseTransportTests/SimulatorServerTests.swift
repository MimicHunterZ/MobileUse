#if DEBUG && os(macOS)
import Darwin
import Foundation
import MobileUseCore
import MobileUseProtocol
@testable import MobileUseTransport
import Testing

private struct ClosureUiService: UiService {
    let onGetTree: @MainActor @Sendable (UiGetTreeParams, NodeRegistry) async throws -> UiGetTreeResult
    let onLocate: @MainActor @Sendable (UiLocateParams, NodeRegistry) throws -> UiLocateResult

    @MainActor
    func getTree(_ params: UiGetTreeParams, registry: NodeRegistry) async throws -> UiGetTreeResult {
        try await onGetTree(params, registry)
    }

    @MainActor
    func locate(_ params: UiLocateParams, registry: NodeRegistry) throws -> UiLocateResult {
        try onLocate(params, registry)
    }
}

@Test(.timeLimit(.minutes(1)))
func simulatorSession() async throws {
    let runtimeModule = ModuleDescriptor(
        name: ProtocolMethods.runtimeModule,
        version: 1,
        methods: [ProtocolMethods.runtimeResolveMethod, ProtocolMethods.runtimeExecuteMethod, ProtocolMethods.runtimeReleaseMethod]
    )
    let hello = SessionHelloParams(
        protocol: ProtocolConstants.protocolVersion,
        sdk: SdkInfo(version: "1", platform: .ios),
        app: AppInfo(id: "test", name: "Test", version: "1", pid: Int(getpid())),
        device: DeviceInfo(osVersion: "16", model: "Simulator", simulatorUdid: UUID().uuidString),
        screen: ScreenInfo(width: 393, height: 852, unit: .pt, scale: 3, rotation: 0),
        modules: [runtimeModule], foreground: true
    )
    let occupied = SimulatorServer(ports: 49152...65535, uiService: nil)
    defer { occupied.stop() }
    let firstPort = try await SimulatorTestClient.startServer(occupied, hello: hello)
    let server = SimulatorServer(ports: firstPort...65535, uiService: nil)
    defer { server.stop() }
    let port = try await SimulatorTestClient.startServer(server, hello: hello)
    try #require(port > firstPort)

    let client = try SimulatorTestClient(port: port)
    defer { client.close() }
    let message = try await client.readMessage()
    guard case .event(let event) = message else {
        Issue.record("Expected session hello")
        return
    }
    #expect(event.method == ProtocolMethods.sessionHello)
    let decodedHello = try GeneratedWireCodec.decodeSessionHelloParams(.object(event.params ?? [:]))
    #expect(decodedHello == hello)

    let welcome = try SimulatorTestClient.welcomeFrame()
    server.enterBackground()
    let ping = SimulatorTestClient.frame(#"{"method":"ping","params":{"ts":1733760000000}}"#)
    let request = SimulatorTestClient.frame(#"{"id":"1","method":"ui.getTree"}"#)
    try client.send(welcome.prefix(2))
    try client.send(welcome.dropFirst(2).prefix(5))
    try client.send(welcome.dropFirst(7) + ping + request)
    func expectForeground(_ expected: Bool) async throws {
        guard case .event(let event) = try await client.readMessage() else {
            Issue.record("Expected a foreground event")
            return
        }
        #expect(event.method == ProtocolMethods.sessionForeground)
        let fg = try GeneratedWireCodec.decodeSessionForegroundParams(.object(event.params ?? [:]))
        #expect(fg.foreground == expected)
    }
    try await expectForeground(false)
    #expect(try await client.readMessage() == .event(RpcEvent(method: "pong", params: ["ts": .int(1733760000000)])))
    guard case .errorResponse(let response) = try await client.readMessage() else {
        Issue.record("Expected error response")
        return
    }
    #expect(response.id == "1")
    #expect(response.error.code == .unsupported)

    for (method, message) in [
        (ProtocolMethods.uiGetTree, "Invalid tree request"),
        (ProtocolMethods.uiLocate, "Invalid locate request"),
        (ProtocolMethods.runtimeResolve, "Invalid eval resolve request"),
        (ProtocolMethods.runtimeExecute, "Invalid eval execution request"),
        (ProtocolMethods.runtimeRelease, "Invalid eval release request"),
        (ProtocolMethods.runtimeFlutterResolve, "Invalid Flutter eval resolve request"),
        (ProtocolMethods.runtimeFlutterRelease, "Invalid Flutter eval release request"),
        (ProtocolMethods.inputType, "Invalid editor request"),
        (ProtocolMethods.inputFill, "Invalid editor request"),
        (ProtocolMethods.inputPerformEditorAction, "Invalid editor request"),
    ] {
        try client.send(.request(.init(id: method, method: method, params: ["extra": .bool(true)], timeoutMs: nil)))
        guard case .errorResponse(let invalid) = try await client.readMessage() else {
            Issue.record("Expected invalid parameters for \(method)")
            return
        }
        #expect(invalid.id == method)
        #expect(invalid.error.code == .invalidArgs)
        #expect(invalid.error.message == message)
        if method == ProtocolMethods.runtimeExecute {
            #expect(invalid.error.data == ["execution": .string("not_started")])
        } else if method == ProtocolMethods.inputType || method == ProtocolMethods.inputFill || method == ProtocolMethods.inputPerformEditorAction {
            #expect(invalid.error.data == ["delivery": .string("not_sent")])
        } else {
            #expect(invalid.error.data == nil)
        }
    }

    server.start(sdk: hello.sdk, app: hello.app, device: hello.device, screen: hello.screen) { _ in
        Issue.record("Resuming must reuse the listener")
    }
    try await expectForeground(true)

    let reject = SimulatorTestClient.frame(#"{"method":"session.reject","params":{"code":"PROTOCOL_MISMATCH","message":"unsupported"}}"#)
    let cancel = SimulatorTestClient.frame(#"{"id":"1"}"#)
    for terminalFrames in [
        reject,
        ping,
        request,
        cancel,
        welcome + welcome,
        welcome + reject,
        SimulatorTestClient.frame(#"{"method":"session.welcome","params":{"protocol":\#(ProtocolConstants.protocolVersion),"daemonVersion":"1"}}"#),
        SimulatorTestClient.frame(#"{"method":"session.welcome","params":{"protocol":0,"daemonVersion":"1","sessionId":"s"}}"#),
        Data([1, 0, 0, 1]),
    ] {
        let next = try SimulatorTestClient(port: port)
        defer { next.close() }
        #expect(try await next.readMessage() == message)
        try next.send(terminalFrames)
        await next.expectDisconnect()
    }
    await client.expectDisconnect()
}

@Test func distinguishesSessionRejectionFromMalformedHandshake() throws {
    let reason = SessionRejectParams(
        code: .protocolMismatch, message: "unsupported", expectedProtocol: ProtocolConstants.protocolVersion + 1
    )
    guard case .object(let params) = GeneratedWireCodec.encodeSessionRejectParams(reason) else {
        throw ProtocolDecodeError("Expected object")
    }
    let rejection = #expect(throws: SimulatorSession.SessionRejected.self) {
        try SimulatorSession.validateHandshake(.event(.init(method: ProtocolMethods.sessionReject, params: params)))
    }
    #expect(rejection?.reason == reason)
    #expect(throws: ProtocolDecodeError.self) {
        try SimulatorSession.validateHandshake(.event(.init(method: ProtocolMethods.sessionReject, params: [:])))
    }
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
    let uiService = ClosureUiService(
        onGetTree: { options, registry in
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
            return UiGetTreeResult(
                screen: screen,
                maxLocalId: registry.maxIssuedId,
                roots: [row],
                pages: [PageNode(id: page, className: "Page", simpleName: "Page", rootId: id)]
            )
        },
        onLocate: { _, _ in
            .swiftUI(.init(calls: [.init(file: "Screen.swift", line: scene.line, column: 7, call: "Text")]))
        }
    )
    let server = SimulatorServer(ports: 49152...65535, uiService: uiService)
    defer { server.stop() }
    let port = try await SimulatorTestClient.startServer(server, hello: hello)

    let client = try SimulatorTestClient(port: port)
    defer { client.close() }
    guard case .event(let event) = try await client.readMessage() else {
        Issue.record("Expected session hello")
        return
    }
    #expect(event.method == ProtocolMethods.sessionHello)
    let announced = try GeneratedWireCodec.decodeSessionHelloParams(.object(event.params ?? [:]))
    let methods = announced.modules.flatMap { module in
        module.methods.map { "\(module.name).\($0)" }
    }
    try #require(methods == [
        ProtocolMethods.uiGetTree,
        ProtocolMethods.uiLocate,
        ProtocolMethods.runtimeResolve,
        ProtocolMethods.runtimeExecute,
        ProtocolMethods.runtimeRelease,
    ])
    let method = try #require(methods.first)

    let welcome = try SimulatorTestClient.welcomeFrame()
    try client.send(welcome)

    for (id, json) in [
        ("unknown", #"{"id":"unknown","method":"ui.getTree","params":{"unknownKey":true}}"#),
        ("wrongType", #"{"id":"wrongType","method":"ui.getTree","params":{"includeHidden":"yes"}}"#),
        ("badTimeout", #"{"id":"badTimeout","method":"ui.getTree","timeoutMs":0}"#),
    ] {
        try client.send(SimulatorTestClient.frame(json))
        guard case .errorResponse(let response) = try await client.readMessage() else {
            Issue.record("Expected invalidArgs error for \(id)")
            return
        }
        #expect(response.id == id)
        #expect(response.error.code == .invalidArgs)
    }

    try client.send(SimulatorTestClient.frame(#"{"id":"bad","method":"ui.unregistered"}"#))
    guard case .errorResponse(let rejected) = try await client.readMessage() else {
        Issue.record("Expected unsupported method")
        return
    }
    #expect(rejected.error.code == .unsupported)

    try client.send(.request(.init(id: "ok", method: method, params: ["includeHidden": .bool(true)], timeoutMs: nil)))
    let started = await iterator.next()
    try #require(started == "started")
    try client.send(.cancel(.init(id: "ok")))
    let cancelled = await iterator.next()
    try #require(cancelled == "cancelled")

    try client.send(SimulatorTestClient.frame(#"{"id":"ok","method":"\#(method)","params":{"includeHidden":false}}"#))
    guard case .successResponse(let response) = try await client.readMessage() else {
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

    func locate(_ localId: Int64) async throws -> RpcMessage {
        try client.send(.request(.init(id: "lookup", method: ProtocolMethods.uiLocate,
                                       params: ["localId": .int(localId)], timeoutMs: nil)))
        return try await client.readMessage()
    }
    func query(_ ids: [Int64]) async throws -> RpcMessage {
        try client.send(.request(.init(id: "tree", method: method,
                                       params: ["targetIds": .array(ids.map(JsonValue.int))], timeoutMs: nil)))
        return try await client.readMessage()
    }
    for ids: [Int64] in [[], [0], [1, -1], [Int64(Int32.max) + 1]] {
        guard case .errorResponse(let invalid) = try await query(ids) else {
            Issue.record("Expected an invalid target error")
            return
        }
        #expect(invalid.error.code == .invalidArgs)
    }
    await scene.update()
    guard case .errorResponse(let bad) = try await locate(0),
          case .errorResponse(let old) = try await locate(3),
          case .successResponse(let found) = try await locate(2),
          case .successResponse = try await query([1, 2]) else {
        Issue.record("Unexpected session query result")
        return
    }
    #expect(bad.error.code == .invalidArgs)
    #expect(old.error.code == .staleRef)
    let location = try GeneratedWireCodec.decodeUiLocateResult(found.result)
    #expect(location == .swiftUI(.init(calls: [.init(file: "Screen.swift", line: 12, column: 7, call: "Text")])))
    await scene.replaceView()
    guard case .errorResponse(let released) = try await locate(2),
          case .errorResponse(let removed) = try await query([2]),
          case .successResponse(let next) = try await query([1]),
          case .object(let updated) = next.result else {
        Issue.record("Expected released node rejection and preserved page binding")
        return
    }
    #expect(released.error.code == .staleRef)
    #expect(removed.error.code == .staleRef)
    #expect(updated["maxLocalId"] == .int(3))
}

private struct ClosureFlutterEvalService: FlutterEvalService {
    let onResolve: @MainActor @Sendable (FlutterEvalResolveParams, (any EvalNodeLookup)?) async throws -> FlutterEvalResolveResult
    let onRelease: @MainActor @Sendable (EvalReleaseParams) async throws -> EvalReleaseResult

    @MainActor
    func flutterResolve(
        _ params: FlutterEvalResolveParams,
        nodes: (any EvalNodeLookup)?
    ) async throws -> FlutterEvalResolveResult {
        try await onResolve(params, nodes)
    }

    @MainActor
    func flutterRelease(_ params: EvalReleaseParams) async throws -> EvalReleaseResult {
        try await onRelease(params)
    }

    @MainActor
    func flutterClose(_ _: FlutterEvalCloseParams) {}
}

@Test(.timeLimit(.minutes(1)))
func simulatorServerDynamicFlutterEvalRegistrationAndDispatch() async throws {
    let screen = ScreenInfo(width: 393, height: 852, unit: .pt, scale: 3, rotation: 0)
    let hello = SessionHelloParams(
        protocol: ProtocolConstants.protocolVersion,
        sdk: SdkInfo(version: "1", platform: .ios),
        app: AppInfo(id: "test", name: "Test", version: "1", pid: Int(getpid())),
        device: DeviceInfo(osVersion: "16", model: "Simulator", simulatorUdid: UUID().uuidString),
        screen: screen,
        modules: [],
        foreground: true
    )
    let scene = await Scene()
    let uiService = ClosureUiService(
        onGetTree: { _, registry in
            let id = registry.idFor(scene.view)
            let row = RawNode(
                id: id, className: "Text", simpleName: "Text",
                bounds: Rect(x: 0, y: 0, width: 10, height: 10),
                state: NodeState(enabled: true), actions: [], origin: "test"
            )
            return UiGetTreeResult(screen: screen, maxLocalId: registry.maxIssuedId, roots: [row])
        },
        onLocate: { _, _ in .unavailable(.init(reason: "none")) }
    )
    let server = SimulatorServer(ports: 49152...65535, uiService: uiService)
    defer { server.stop() }
    let port = try await SimulatorTestClient.startServer(server, hello: hello)

    let beforeClient = try SimulatorTestClient(port: port)
    defer { beforeClient.close() }
    guard case .event(let beforeEvent) = try await beforeClient.readMessage() else {
        Issue.record("Expected initial session hello")
        return
    }
    let beforeHello = try GeneratedWireCodec.decodeSessionHelloParams(.object(beforeEvent.params ?? [:]))
    let beforeMethods = beforeHello.modules.flatMap { m in m.methods.map { "\(m.name).\($0)" } }
    #expect(!beforeMethods.contains(ProtocolMethods.runtimeFlutterResolve))
    #expect(!beforeMethods.contains(ProtocolMethods.runtimeFlutterRelease))

    try beforeClient.send(try SimulatorTestClient.welcomeFrame())
    // UNSUPPORTED must take precedence over INVALID_ARGS before Flutter eval service registration.
    try beforeClient.send(
        .request(.init(
            id: "unreg",
            method: ProtocolMethods.runtimeFlutterResolve,
            params: ["target": .object(["kind": .string("unbound")]), "pinTtlMs": .int(0)],
            timeoutMs: nil
        ))
    )
    guard case .errorResponse(let unregErr) = try await beforeClient.readMessage() else {
        Issue.record("Expected unsupported error before Flutter registration")
        return
    }
    #expect(unregErr.error.code == .unsupported)

    guard case .object(let emptyReleaseParams) = GeneratedWireCodec.encodeEvalReleaseParams(EvalReleaseParams(pinId: "")) else {
        throw ProtocolDecodeError("Expected object")
    }
    try beforeClient.send(
        .request(.init(
            id: "unreg_rel",
            method: ProtocolMethods.runtimeFlutterRelease,
            params: emptyReleaseParams,
            timeoutMs: nil
        ))
    )
    guard case .errorResponse(let unregRelErr) = try await beforeClient.readMessage() else {
        Issue.record("Expected unsupported error for flutterRelease before Flutter registration")
        return
    }
    #expect(unregRelErr.error.code == .unsupported)

    @MainActor final class SessionLog {
        var sessions: [Int] = []
    }
    let sessionLog = await MainActor.run { SessionLog() }
    let flutterService = ClosureFlutterEvalService(
        onResolve: { params, nodes in
            sessionLog.sessions.append(params.session)
            switch params.target {
            case .unbound:
                return FlutterEvalResolveResult(vmServiceUri: "ws://127.0.0.1:42000/tok=/ws", isolateId: "isolates/1", pinId: "pin_ok")
            case .node(let node):
                guard let nodes else { throw CaptureError(.staleRef, "No snapshot yet") }
                _ = try nodes.evalHandle(node.localId)
                return FlutterEvalResolveResult(
                    vmServiceUri: "ws://127.0.0.1:42000/tok=/ws",
                    isolateId: "isolates/1",
                    pinId: "pin_node_\(node.localId)"
                )
            case .object(let obj):
                return FlutterEvalResolveResult(
                    vmServiceUri: "ws://127.0.0.1:42000/tok=/ws",
                    isolateId: "isolates/1",
                    pinId: "pin_\(obj.handle)"
                )
            }
        },
        onRelease: { params in
            EvalReleaseResult(released: params.pinId == "pin_ok")
        }
    )

    // First registration after server.start closes the pre-registration session so the daemon reconnects with updated modules.
    server.registerFlutterEvalService(flutterService)
    await beforeClient.expectDisconnect()

    let afterClient = try SimulatorTestClient(port: port)
    defer { afterClient.close() }
    guard case .event(let afterEvent) = try await afterClient.readMessage() else {
        Issue.record("Expected updated session hello")
        return
    }
    let afterHello = try GeneratedWireCodec.decodeSessionHelloParams(.object(afterEvent.params ?? [:]))
    let afterMethods = afterHello.modules.flatMap { m in m.methods.map { "\(m.name).\($0)" } }
    #expect(afterMethods.contains(ProtocolMethods.runtimeFlutterResolve))
    #expect(afterMethods.contains(ProtocolMethods.runtimeFlutterRelease))

    try afterClient.send(try SimulatorTestClient.welcomeFrame())

    // Second registration (e.g. second FlutterEngine) must keep the active session connected.
    server.registerFlutterEvalService(flutterService)

    guard case .object(let unbound) = GeneratedWireCodec.encodeFlutterEvalResolveRpcParams(
        FlutterEvalResolveRpcParams(target: .unbound(.init()))
    ) else { throw ProtocolDecodeError("Expected object") }
    try afterClient.send(
        .request(.init(
            id: "f1",
            method: ProtocolMethods.runtimeFlutterResolve,
            params: unbound,
            timeoutMs: nil
        ))
    )
    guard case .successResponse(let res1) = try await afterClient.readMessage() else {
        Issue.record("Expected flutterResolve success")
        return
    }
    let decoded1 = try GeneratedWireCodec.decodeFlutterEvalResolveResult(res1.result)
    #expect(decoded1 == FlutterEvalResolveResult(vmServiceUri: "ws://127.0.0.1:42000/tok=/ws", isolateId: "isolates/1", pinId: "pin_ok"))

    var suppliedSession = unbound
    suppliedSession["session"] = .int(1)
    try afterClient.send(
        .request(.init(
            id: "f_bad_session",
            method: ProtocolMethods.runtimeFlutterResolve,
            params: suppliedSession,
            timeoutMs: nil
        ))
    )
    guard case .errorResponse(let badSession) = try await afterClient.readMessage() else {
        Issue.record("Expected invalidArgs for caller-supplied session")
        return
    }
    #expect(badSession.error.code == .invalidArgs)

    for ttl in [Int64(0), Int64(Int32.max) + 1] {
        var params = unbound
        params["pinTtlMs"] = .int(ttl)
        try afterClient.send(.request(.init(
            id: "ttl_\(ttl)", method: ProtocolMethods.runtimeFlutterResolve, params: params, timeoutMs: nil
        )))
        guard case .errorResponse(let invalid) = try await afterClient.readMessage() else {
            Issue.record("Expected invalidArgs for invalid pin TTL")
            return
        }
        #expect(invalid.error.code == .invalidArgs)
    }

    try afterClient.send(
        .request(.init(
            id: "f_rel_empty",
            method: ProtocolMethods.runtimeFlutterRelease,
            params: emptyReleaseParams,
            timeoutMs: nil
        ))
    )
    guard case .errorResponse(let emptyRelErr) = try await afterClient.readMessage() else {
        Issue.record("Expected invalidArgs for empty flutterRelease pinId")
        return
    }
    #expect(emptyRelErr.error.code == .invalidArgs)

    guard case .object(let okReleaseParams) = GeneratedWireCodec.encodeEvalReleaseParams(EvalReleaseParams(pinId: "pin_ok")) else {
        throw ProtocolDecodeError("Expected object")
    }
    try afterClient.send(
        .request(.init(
            id: "f_rel",
            method: ProtocolMethods.runtimeFlutterRelease,
            params: okReleaseParams,
            timeoutMs: nil
        ))
    )
    guard case .successResponse(let relRes) = try await afterClient.readMessage() else {
        Issue.record("Expected flutterRelease success")
        return
    }
    let decodedRel = try GeneratedWireCodec.decodeEvalReleaseResult(relRes.result)
    #expect(decodedRel == EvalReleaseResult(released: true))

    guard case .object(let missReleaseParams) = GeneratedWireCodec.encodeEvalReleaseParams(EvalReleaseParams(pinId: "pin_missing")) else {
        throw ProtocolDecodeError("Expected object")
    }
    try afterClient.send(
        .request(.init(
            id: "f_rel_miss",
            method: ProtocolMethods.runtimeFlutterRelease,
            params: missReleaseParams,
            timeoutMs: nil
        ))
    )
    guard case .successResponse(let missRelRes) = try await afterClient.readMessage() else {
        Issue.record("Expected flutterRelease false success")
        return
    }
    let decodedMissRel = try GeneratedWireCodec.decodeEvalReleaseResult(missRelRes.result)
    #expect(decodedMissRel == EvalReleaseResult(released: false))

    let reconnectClient = try SimulatorTestClient(port: port)
    defer { reconnectClient.close() }
    guard case .event = try await reconnectClient.readMessage() else {
        Issue.record("Expected session hello on reconnect")
        return
    }
    try reconnectClient.send(try SimulatorTestClient.welcomeFrame())
    try reconnectClient.send(
        .request(.init(
            id: "f2",
            method: ProtocolMethods.runtimeFlutterResolve,
            params: unbound,
            timeoutMs: nil
        ))
    )
    guard case .successResponse = try await reconnectClient.readMessage() else {
        Issue.record("Expected flutterResolve success on reconnect")
        return
    }
    let recordedSessions = await MainActor.run { sessionLog.sessions }
    try #require(recordedSessions.count == 2)
    #expect(recordedSessions.allSatisfy { $0 > 0 })
    #expect(recordedSessions[1] != recordedSessions[0])
}

private final class WeakServerBox: @unchecked Sendable {
    weak var value: SimulatorServer?

    init(_ server: SimulatorServer) {
        self.value = server
    }
}

@Test(.timeLimit(.minutes(1)))
func simulatorServerReleasesWithoutRetainCycleAfterStart() async throws {
    let hello = SessionHelloParams(
        protocol: ProtocolConstants.protocolVersion,
        sdk: SdkInfo(version: "1", platform: .ios),
        app: AppInfo(id: "test", name: "Test", version: "1", pid: Int(getpid())),
        device: DeviceInfo(osVersion: "16", model: "Simulator", simulatorUdid: UUID().uuidString),
        screen: ScreenInfo(width: 393, height: 852, unit: .pt, scale: 3, rotation: 0),
        modules: [],
        foreground: true
    )

    func startEphemeralServer() async throws -> WeakServerBox {
        let server = SimulatorServer(ports: 49152...65535, uiService: nil)
        _ = try await SimulatorTestClient.startServer(server, hello: hello)
        return WeakServerBox(server)
    }

    let box = try await startEphemeralServer()
    for _ in 0..<50 where box.value != nil {
        try await Task.sleep(nanoseconds: 10_000_000)
    }
    #expect(box.value == nil)
}

private struct ClosureInputService: InputService {
    let onType: @MainActor @Sendable (String) async throws -> InputEditResult
    let onFill: @MainActor @Sendable (String) async throws -> InputEditResult
    let onPerformEditorAction: @MainActor @Sendable () async throws -> InputEditResult

    @MainActor
    func type(_ text: String) async throws -> InputEditResult {
        try await onType(text)
    }

    @MainActor
    func fill(_ text: String) async throws -> InputEditResult {
        try await onFill(text)
    }

    @MainActor
    func performEditorAction() async throws -> InputEditResult {
        try await onPerformEditorAction()
    }
}

private struct UnexpectedInputFailure: Error {}

@Test(.timeLimit(.minutes(1)))
func simulatorSessionInputEditRoutingAndReceipts() async throws {
    let screen = ScreenInfo(width: 393, height: 852, unit: .pt, scale: 3, rotation: 0)
    let hello = SessionHelloParams(
        protocol: ProtocolConstants.protocolVersion,
        sdk: SdkInfo(version: "1", platform: .ios),
        app: AppInfo(id: "test", name: "Test", version: "1", pid: Int(getpid())),
        device: DeviceInfo(osVersion: "16", model: "Simulator", simulatorUdid: UUID().uuidString),
        screen: screen,
        modules: [],
        foreground: true
    )

    // 1. Server without inputService omits input module and rejects all input.* with delivery=not_sent.
    do {
        let server = SimulatorServer(ports: 49152...65535, uiService: nil, inputService: nil)
        defer { server.stop() }
        let port = try await SimulatorTestClient.startServer(server, hello: hello)
        let client = try SimulatorTestClient(port: port)
        defer { client.close() }

        guard case .event(let helloEvent) = try await client.readMessage() else {
            Issue.record("Expected session hello")
            return
        }
        let announced = try GeneratedWireCodec.decodeSessionHelloParams(.object(helloEvent.params ?? [:]))
        #expect(!announced.modules.contains { $0.name == ProtocolMethods.inputModule })

        try client.send(try SimulatorTestClient.welcomeFrame())

        for (id, method, params) in [
            ("no_svc_type", ProtocolMethods.inputType, ["text": JsonValue.string("hi")] as [String: JsonValue]?),
            ("no_svc_fill", ProtocolMethods.inputFill, ["text": JsonValue.string("")] as [String: JsonValue]?),
            ("no_svc_action", ProtocolMethods.inputPerformEditorAction, nil as [String: JsonValue]?),
        ] {
            try client.send(.request(.init(id: id, method: method, params: params, timeoutMs: nil)))
            guard case .errorResponse(let err) = try await client.readMessage() else {
                Issue.record("Expected unsupported error for \(id)")
                return
            }
            #expect(err.id == id)
            #expect(err.error.code == .unsupported)
            #expect(err.error.data == ["delivery": .string("not_sent")])
        }

        try client.send(.request(.init(id: "bad_timeout", method: ProtocolMethods.inputType, params: ["text": .string("x")], timeoutMs: 0)))
        guard case .errorResponse(let badTimeout) = try await client.readMessage() else {
            Issue.record("Expected invalidArgs for timeoutMs <= 0")
            return
        }
        #expect(badTimeout.error.code == .invalidArgs)
        #expect(badTimeout.error.data == ["delivery": .string("not_sent")])
    }

    // 2. Server with inputService announces input module and encodes success, typed failures, unexpected errors, timeout, and cancel.
    @MainActor final class InputLog {
        var calls: [String] = []
    }
    let log = await MainActor.run { InputLog() }
    let (cancelEvents, cancelProgress) = AsyncStream<String>.makeStream()
    var cancelIterator = cancelEvents.makeAsyncIterator()

    let inputService = ClosureInputService(
        onType: { text in
            log.calls.append("type:\(text)")
            switch text {
            case "err_not_sent":
                throw InputEditError(.notFound, "No focused text input", delivery: .not_sent)
            case "err_unknown":
                throw InputEditError(.unsupported, "Lost selection after unmark", delivery: .unknown)
            case "err_capture":
                throw CaptureError(.internal, "Unexpected capture error")
            case "err_unexpected":
                throw UnexpectedInputFailure()
            case "hang":
                try await Task.sleep(nanoseconds: 10_000_000_000)
                return InputEditResult()
            default:
                return InputEditResult()
            }
        },
        onFill: { text in
            log.calls.append("fill:\(text)")
            if text == "cancel_me" {
                cancelProgress.yield("started")
                do {
                    try await Task.sleep(nanoseconds: 10_000_000_000)
                } catch is CancellationError {
                    cancelProgress.yield("cancelled")
                    throw CancellationError()
                }
            }
            return InputEditResult()
        },
        onPerformEditorAction: {
            log.calls.append("action")
            return InputEditResult()
        }
    )

    let server = SimulatorServer(ports: 49152...65535, uiService: nil, inputService: inputService)
    defer { server.stop() }
    let port = try await SimulatorTestClient.startServer(server, hello: hello)
    let client = try SimulatorTestClient(port: port)
    defer { client.close() }

    guard case .event(let helloEvent) = try await client.readMessage() else {
        Issue.record("Expected session hello")
        return
    }
    let announced = try GeneratedWireCodec.decodeSessionHelloParams(.object(helloEvent.params ?? [:]))
    #expect(announced.modules.contains(ModuleDescriptor(
        name: ProtocolMethods.inputModule,
        version: 1,
        methods: [
            ProtocolMethods.inputTypeMethod,
            ProtocolMethods.inputFillMethod,
            ProtocolMethods.inputPerformEditorActionMethod,
        ]
    )))

    try client.send(try SimulatorTestClient.welcomeFrame())

    // Empty text on input.type violates InputTypeParamsSchema (minLength: 1) -> INVALID_ARGS + not_sent, never invokes service
    try client.send(.request(.init(id: "t_empty", method: ProtocolMethods.inputType, params: ["text": .string("")], timeoutMs: nil)))
    guard case .errorResponse(let emptyTypeErr) = try await client.readMessage() else {
        Issue.record("Expected invalidArgs for empty input.type text")
        return
    }
    #expect(emptyTypeErr.id == "t_empty")
    #expect(emptyTypeErr.error.code == .invalidArgs)
    #expect(emptyTypeErr.error.message == "Invalid editor request")
    #expect(emptyTypeErr.error.data == ["delivery": .string("not_sent")])

    // Success paths
    try client.send(.request(.init(id: "t1", method: ProtocolMethods.inputType, params: ["text": .string("中A🙂")], timeoutMs: nil)))
    guard case .successResponse(let t1) = try await client.readMessage() else {
        Issue.record("Expected input.type success")
        return
    }
    #expect(try GeneratedWireCodec.decodeInputEditResult(t1.result) == InputEditResult())

    try client.send(.request(.init(id: "f1", method: ProtocolMethods.inputFill, params: ["text": .string("")], timeoutMs: nil)))
    guard case .successResponse(let f1) = try await client.readMessage() else {
        Issue.record("Expected input.fill success")
        return
    }
    #expect(try GeneratedWireCodec.decodeInputEditResult(f1.result) == InputEditResult())

    try client.send(.request(.init(id: "a1", method: ProtocolMethods.inputPerformEditorAction, params: [:], timeoutMs: nil)))
    guard case .successResponse(let a1) = try await client.readMessage() else {
        Issue.record("Expected input.performEditorAction success")
        return
    }
    #expect(try GeneratedWireCodec.decodeInputEditResult(a1.result) == InputEditResult())

    // InputEditError(.not_sent)
    try client.send(.request(.init(id: "e1", method: ProtocolMethods.inputType, params: ["text": .string("err_not_sent")], timeoutMs: nil)))
    guard case .errorResponse(let e1) = try await client.readMessage() else {
        Issue.record("Expected InputEditError not_sent")
        return
    }
    #expect(e1.error.code == .notFound)
    #expect(e1.error.message == "No focused text input")
    #expect(e1.error.data == ["delivery": .string("not_sent")])

    // InputEditError(.unknown)
    try client.send(.request(.init(id: "e2", method: ProtocolMethods.inputType, params: ["text": .string("err_unknown")], timeoutMs: nil)))
    guard case .errorResponse(let e2) = try await client.readMessage() else {
        Issue.record("Expected InputEditError unknown")
        return
    }
    #expect(e2.error.code == .unsupported)
    #expect(e2.error.message == "Lost selection after unmark")
    #expect(e2.error.data == ["delivery": .string("unknown")])

    // Unexpected CaptureError -> delivery=unknown
    try client.send(.request(.init(id: "e3", method: ProtocolMethods.inputType, params: ["text": .string("err_capture")], timeoutMs: nil)))
    guard case .errorResponse(let e3) = try await client.readMessage() else {
        Issue.record("Expected CaptureError mapped to delivery=unknown")
        return
    }
    #expect(e3.error.code == .internal)
    #expect(e3.error.data == ["delivery": .string("unknown")])

    // Unexpected Swift Error -> INTERNAL + delivery=unknown
    try client.send(.request(.init(id: "e4", method: ProtocolMethods.inputType, params: ["text": .string("err_unexpected")], timeoutMs: nil)))
    guard case .errorResponse(let e4) = try await client.readMessage() else {
        Issue.record("Expected unexpected error mapped to delivery=unknown")
        return
    }
    #expect(e4.error.code == .internal)
    #expect(e4.error.data == ["delivery": .string("unknown")])

    // Timeout -> TIMEOUT + delivery=unknown
    try client.send(.request(.init(id: "to1", method: ProtocolMethods.inputType, params: ["text": .string("hang")], timeoutMs: 40)))
    guard case .errorResponse(let to1) = try await client.readMessage() else {
        Issue.record("Expected timeout error")
        return
    }
    #expect(to1.error.code == .timeout)
    #expect(to1.error.data == ["delivery": .string("unknown")])

    // Caller cancel -> no response emitted, task cancelled, id reusable
    try client.send(.request(.init(id: "c1", method: ProtocolMethods.inputFill, params: ["text": .string("cancel_me")], timeoutMs: nil)))
    #expect(await cancelIterator.next() == "started")
    try client.send(.cancel(.init(id: "c1")))
    #expect(await cancelIterator.next() == "cancelled")

    try client.send(.request(.init(id: "c1", method: ProtocolMethods.inputFill, params: ["text": .string("after_cancel")], timeoutMs: nil)))
    guard case .successResponse(let afterCancel) = try await client.readMessage() else {
        Issue.record("Expected reused id after cancel to succeed")
        return
    }
    #expect(afterCancel.id == "c1")
    #expect(try GeneratedWireCodec.decodeInputEditResult(afterCancel.result) == InputEditResult())

    let recorded = await MainActor.run { log.calls }
    #expect(recorded == [
        "type:中A🙂",
        "fill:",
        "action",
        "type:err_not_sent",
        "type:err_unknown",
        "type:err_capture",
        "type:err_unexpected",
        "type:hang",
        "fill:cancel_me",
        "fill:after_cancel",
    ])
}
#endif
