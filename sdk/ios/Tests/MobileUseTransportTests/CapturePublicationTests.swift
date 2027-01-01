#if DEBUG && os(macOS)
import Foundation
import MobileUseCore
import MobileUseProtocol
@testable import MobileUseTransport
import Testing

@MainActor
private final class PausedCapture: UiService {
    let screen = ScreenInfo(width: 40, height: 80, unit: .pt, scale: 2, rotation: 0)
    let started = AsyncStream<Void>.makeStream()
    let resume = AsyncStream<Void>.makeStream()
    private let stable = NSObject()
    private let older = NSObject()
    private let newer = NSObject()
    private var initial = true

    func getTree(_ params: UiGetTreeParams, registry: NodeRegistry) async throws -> UiGetTreeResult {
        func node(_ object: NSObject) -> RawNode {
            RawNode(
                id: registry.idFor(object), className: "Text", simpleName: "Text",
                bounds: Rect(x: 0, y: 0, width: 10, height: 10), state: NodeState(enabled: true),
                actions: [], origin: "test"
            )
        }
        var roots = [node(stable)]
        if initial {
            initial = false
        } else if params.includeHidden == true {
            roots.append(node(older))
            started.continuation.yield()
            for await _ in resume.stream { break }
        } else {
            roots.append(node(newer))
        }
        return UiGetTreeResult(screen: screen, maxLocalId: registry.maxIssuedId, roots: roots)
    }

    func locate(_ params: UiLocateParams, registry: NodeRegistry) throws -> UiLocateResult {
        .unavailable(.init(reason: "No source"))
    }
}

@Test(.timeLimit(.minutes(1)), arguments: [
    ProtocolMethods.uiGetTree, ProtocolMethods.uiLocate, ProtocolMethods.runtimeResolve,
])
func olderCaptureCannotPublishOverANewerTree(_ method: String) async throws {
    let service = await PausedCapture()
    defer { service.resume.continuation.finish() }
    let server = SimulatorServer(ports: 49152...65535, uiService: service)
    defer { server.stop() }
    let port = try await SimulatorTestClient.startServer(
        server,
        sdk: .init(version: "1", platform: .ios),
        app: .init(id: "test", name: "Test", version: "1", pid: Int(getpid())),
        device: .init(osVersion: "16", model: "Simulator", simulatorUdid: UUID().uuidString),
        screen: service.screen
    )
    let client = try SimulatorTestClient(port: port)
    defer { client.close() }
    _ = try await client.readMessage()
    try client.send(SimulatorTestClient.welcomeFrame())
    func read(_ id: String, targets: [Int]? = nil) async throws -> [Int] {
        try client.send(.request(.init(
            id: id, method: ProtocolMethods.uiGetTree,
            params: targets.map { ["targetIds": .array($0.map { .int(Int64($0)) })] }, timeoutMs: nil
        )))
        guard case .successResponse(let response) = try await client.readMessage() else {
            Issue.record("Expected a tree for \(id)")
            return []
        }
        #expect(response.id == id)
        return try GeneratedWireCodec.decodeUiGetTreeResult(response.result).roots.map(\.id)
    }
    try #require(try await read("initial") == [1])
    let params: [String: JsonValue] = switch method {
    case ProtocolMethods.uiLocate: ["localId": .int(1)]
    case ProtocolMethods.runtimeResolve: ["target": .object(["kind": .string("node"), "localId": .int(1)])]
    default: ["includeHidden": .bool(true)]
    }
    try client.send(.request(.init(id: "older", method: method, params: params, timeoutMs: nil)))
    var started = service.started.stream.makeAsyncIterator()
    try #require(await started.next() != nil)
    try #require(try await read("newer") == [1, 2])
    service.resume.continuation.yield()
    #expect(try await client.readMessage() == .errorResponse(.init(
        id: "older", error: .init(code: .timeout, message: "UI capture superseded", data: nil)
    )))
    #expect(try await read("verify", targets: [2]) == [1, 2])
}

@Test(.timeLimit(.minutes(1)), arguments: [ProtocolMethods.uiLocate, ProtocolMethods.runtimeResolve])
func successfulLookupDoesNotPublishOtherNodes(_ method: String) async throws {
    let service = await PausedCapture()
    defer { service.resume.continuation.finish() }
    let server = SimulatorServer(ports: 49152...65535, uiService: service)
    defer { server.stop() }
    let port = try await SimulatorTestClient.startServer(
        server,
        sdk: .init(version: "1", platform: .ios),
        app: .init(id: "test", name: "Test", version: "1", pid: Int(getpid())),
        device: .init(osVersion: "16", model: "Simulator", simulatorUdid: UUID().uuidString),
        screen: service.screen
    )
    let client = try SimulatorTestClient(port: port)
    defer { client.close() }
    _ = try await client.readMessage()
    try client.send(SimulatorTestClient.welcomeFrame())
    try client.send(.request(.init(id: "tree", method: ProtocolMethods.uiGetTree, params: nil, timeoutMs: nil)))
    guard case .successResponse(let first) = try await client.readMessage() else {
        Issue.record("Missing initial tree")
        return
    }
    #expect(try GeneratedWireCodec.decodeUiGetTreeResult(first.result).maxLocalId == 1)

    // Both lookups observe a second object while resolving the first one.
    service.resume.continuation.yield()
    let params: [String: JsonValue] = method == ProtocolMethods.uiLocate
        ? ["localId": .int(1)]
        : ["target": .object(["kind": .string("node"), "localId": .int(1)])]
    try client.send(.request(.init(id: "lookup", method: method, params: params, timeoutMs: nil)))
    guard case .successResponse(let result) = try await client.readMessage() else {
        Issue.record("Expected successful lookup")
        return
    }
    #expect(result.id == "lookup")
    try client.send(.request(.init(
        id: "check", method: ProtocolMethods.uiGetTree, params: ["targetIds": .array([.int(2)])], timeoutMs: nil
    )))
    #expect(try await client.readMessage() == .errorResponse(.init(
        id: "check", error: .init(code: .staleRef, message: "Unknown node in this session", data: nil)
    )))
}
#endif
