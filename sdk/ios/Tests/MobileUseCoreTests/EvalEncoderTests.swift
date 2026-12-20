#if DEBUG && os(macOS)
import CoreGraphics
import Darwin
import Foundation
import MobileUseCore
import MobileUseProtocol
import Testing

private final class PureSwiftEntity: @unchecked Sendable {
    var count: Int

    init(_ count: Int) {
        self.count = count
    }
}

private struct SampleRecord {
    let id: Int
    let title: String
}

private enum LoadPhase {
    case idle
    case failed(Int)
}

@MainActor
private final class VirtualOnlyHandle: NodeHandle {
    var isAlive: Bool { true }
    var target: AnyObject? { nil }
}

@MainActor
private final class AdapterBackedHandle: NodeHandle {
    private weak var child: AnyObject?
    var mounted = true

    init(child: AnyObject) {
        self.child = child
    }

    var isAlive: Bool { mounted && child != nil }
    var target: AnyObject? { child }
    var evalTarget: AnyObject? { isAlive ? child : nil }
}

@Test
func encodesScalarsCollectionsHandlesCyclesAndDeepNesting() throws {
    let objects = SessionObjects()
    let encoder = EvalEncoder(objects: objects)

    #expect(encoder.encode(nil) == .null)
    let unitValue: Any = ()
    #expect(encoder.encode(unitValue) == .null)
    let nestedNil: String?? = .some(nil)
    #expect(encoder.encode(nestedNil as Any) == .null)

    #expect(encoder.encode(true) == .bool(true))
    #expect(encoder.encode(false) == .bool(false))
    #expect(encoder.encode(NSNumber(value: true)) == .bool(true))
    #expect(encoder.encode(NSNumber(value: false)) == .bool(false))
    #expect(encoder.encode(NSNumber(value: 1)) == .int(1))
    #expect(encoder.encode(NSNumber(value: 0)) == .int(0))

    #expect(encoder.encode("hello") == .string("hello"))
    #expect(encoder.encode("hello".prefix(2)) == .string("he"))
    #expect(encoder.encode(Character("😀")) == .string("😀"))

    #expect(encoder.encode(Int64(9_007_199_254_740_991)) == .int(9_007_199_254_740_991))
    #expect(encoder.encode(Int64(-9_007_199_254_740_991)) == .int(-9_007_199_254_740_991))
    #expect(encoder.encode(Int64(9_007_199_254_740_992)) == .string("9007199254740992"))
    #expect(encoder.encode(Int64.min) == .string(String(Int64.min)))
    #expect(encoder.encode(UInt64(9_007_199_254_740_991)) == .int(9_007_199_254_740_991))
    #expect(encoder.encode(UInt64.max) == .string(String(UInt64.max)))

    #expect(encoder.encode(3.25) == .double(3.25))
    #expect(encoder.encode(CGFloat(12.5)) == .double(12.5))
    #expect(encoder.encode(Double.nan) == .string("NaN"))
    #expect(encoder.encode(Double.infinity) == .string("Infinity"))
    #expect(encoder.encode(-Float.infinity) == .string("-Infinity"))

    #expect(encoder.encode([1, 2, 3][1...2]) == .array([.int(2), .int(3)]))
    #expect(encoder.encode(["a": 1, "b": 2]) == .object(["a": .int(1), "b": .int(2)]))
    #expect(encoder.encode([1: "one"]) == .array([.array([.int(1), .string("one")])]))
    let anyHashableMap: [AnyHashable: Any] = [1: "one"]
    #expect(encoder.encode(anyHashableMap) == .array([.array([.int(1), .string("one")])]))
    let anyHashableTrue: [AnyHashable: Any] = [true: "yes"]
    #expect(encoder.encode(anyHashableTrue) == .array([.array([.bool(true), .string("yes")])]))

    let duplicateKeyTable = NSMapTable<AnyObject, AnyObject>.strongToStrongObjects()
    let key1 = NSObject()
    let key2 = NSObject()
    duplicateKeyTable.setObject(NSNumber(value: 10), forKey: key1)
    duplicateKeyTable.setObject(NSNumber(value: 20), forKey: key2)
    guard case .array(let pairs) = encoder.encode(duplicateKeyTable) else {
        Issue.record("Expected pair array for non-string NSMapTable keys")
        return
    }
    #expect(pairs.count == 2)

    let entity = PureSwiftEntity(7)
    guard case .object(let firstHandle) = encoder.encode(entity),
          case .string(let handleStr) = firstHandle["handle"],
          case .string(let typeStr) = firstHandle["type"] else {
        Issue.record("Expected object handle")
        return
    }
    #expect(SessionObjects.isValidHandleFormat(handleStr))
    #expect(typeStr.hasSuffix("PureSwiftEntity"))
    #expect(encoder.encode(entity) == .object(firstHandle))
    #expect(objects.resolve(handleStr).map(ObjectIdentifier.init) == ObjectIdentifier(entity))

    let cycle = NSMutableArray()
    cycle.add(cycle)
    guard case .array(let cycleItems) = encoder.encode(cycle),
          cycleItems.count == 1,
          case .object(let cycleHandle) = cycleItems[0],
          case .string(let cycleId) = cycleHandle["handle"] else {
        Issue.record("Expected cycle element to encode as handle")
        return
    }
    #expect(objects.resolve(cycleId).map(ObjectIdentifier.init) == ObjectIdentifier(cycle))

    guard case .object(let structSummary) = encoder.encode(SampleRecord(id: 3, title: "Draft")),
          case .string(let structType) = structSummary["type"],
          case .string(let structDesc) = structSummary["description"] else {
        Issue.record("Expected value summary for Swift struct")
        return
    }
    #expect(structType.hasSuffix("SampleRecord"))
    #expect(structDesc.contains("Draft"))

    guard case .object(let enumSummary) = encoder.encode(LoadPhase.failed(503)),
          case .string(let enumDesc) = enumSummary["description"] else {
        Issue.record("Expected value summary for Swift enum")
        return
    }
    #expect(enumDesc.contains("503"))

    let finished = DispatchSemaphore(value: 0)
    nonisolated(unsafe) var deepBytesCount = 0
    nonisolated(unsafe) var deepError: (any Error)?
    let deepThread = Thread {
        do {
            let localObjects = SessionObjects()
            let localEntity = PureSwiftEntity(7)
            var nested: Any = [localEntity, localEntity]
            for _ in 0..<5000 {
                nested = [nested]
            }
            let deepEncoded = EvalEncoder(objects: localObjects).encode(nested)
            var writer = JsonStreamWriter(capacity: 32_768)
            try EvalValue(value: deepEncoded).writeJson(to: &writer)
            deepBytesCount = writer.bytes.count
        } catch {
            deepError = error
        }
        finished.signal()
    }
    deepThread.stackSize = 8 * 1024 * 1024
    deepThread.start()
    finished.wait()
    if let deepError { throw deepError }
    #expect(deepBytesCount > 10_000)
}

private func readDescriptor(_ descriptor: String, expectedTag: Substring) throws -> Data {
    let parts = descriptor.split(separator: ":")
    try #require(parts.count == 3 && parts[0] == expectedTag)
    let rawAddr = try #require(UInt(parts[1]))
    let byteLength = try #require(Int(parts[2]))
    let ptr = try #require(UnsafeRawPointer(bitPattern: rawAddr))
    return Data(bytes: ptr, count: byteLength)
}

private func parseAddress(_ hex: String?) throws -> UInt {
    let text = try #require(hex)
    try #require(text.hasPrefix("0x"))
    return try #require(UInt(text.dropFirst(2), radix: 16))
}

@Test
func sessionObjectsWeakLifecycleAndEvalBridgeMemoryBuffer() throws {
    let objects = SessionObjects()
    let sessionId = MobileUseEvalBridge.register(objects)
    defer { MobileUseEvalBridge.unregister(sessionId, objects) }

    var releasedHandle = ""
    do {
        let ephemeral = PureSwiftEntity(99)
        let expectedId = ObjectIdentifier(ephemeral)
        releasedHandle = objects.handle(for: ephemeral)
        #expect(objects.resolve(releasedHandle).map(ObjectIdentifier.init) == expectedId)
        let pinned = objects.pin(ephemeral)
        let rawAddr = try parseAddress(pinned.address)
        #expect(ObjectIdentifier(MobileUseEvalBridge.object(at: rawAddr)) == expectedId)
        #expect(objects.release(pinId: pinned.pinId))
        #expect(!objects.release(pinId: pinned.pinId))
    }
    #expect(objects.resolve(releasedHandle) == nil)

    let data = try readDescriptor(
        MobileUseEvalBridge.encodeSuccess(["ok": true, "items": [1, 2, 3]], session: sessionId),
        expectedTag: "OK"
    )
    let evalValue = try JSONDecoder().decode(EvalValue.self, from: data)
    #expect(evalValue.value == .object(["ok": .bool(true), "items": .array([.int(1), .int(2), .int(3)])]))

    struct CustomFailure: Error { let reason = "boom-42" }
    let errData = try readDescriptor(MobileUseEvalBridge.encodeFailure(CustomFailure()), expectedTag: "ERR")
    let errText = String(decoding: errData, as: UTF8.self)
    #expect(errText.contains("boom-42"))
}

@MainActor
private final class HostFixture {
    var mountedView: PureSwiftEntity? = PureSwiftEntity(10)
    let adapterChild = PureSwiftEntity(20)
    var adapterMounted = true
}

@Test(.timeLimit(.minutes(1)))
func simulatorSessionResolvesAndReleasesEvalTargets() async throws {
    let screen = ScreenInfo(width: 393, height: 852, unit: .pt, scale: 3, rotation: 0)
    let fixture = await MainActor.run { HostFixture() }
    let server = SimulatorServer(ports: 49152...65535) { _, registry in
        var roots: [RawNode] = []
        if let view = fixture.mountedView {
            let viewId = registry.idFor(view)
            roots.append(RawNode(
                id: viewId, className: "View", simpleName: "View",
                bounds: Rect(x: 0, y: 0, width: 40, height: 20),
                state: NodeState(enabled: true), actions: [], origin: "uikit"
            ))
            let virtualId = registry.idForVirtual(provider: "swiftui", host: view, localKey: "btn") {
                VirtualOnlyHandle()
            }
            roots.append(RawNode(
                id: virtualId, className: "Button", simpleName: "Button",
                bounds: Rect(x: 0, y: 20, width: 40, height: 20),
                state: NodeState(enabled: true), actions: [], origin: "swiftui"
            ))
            if fixture.adapterMounted {
                let child = fixture.adapterChild
                let childId = registry.idForAdapterChild(host: view, child: child) {
                    AdapterBackedHandle(child: child)
                }
                roots.append(RawNode(
                    id: childId, className: "Tag", simpleName: "Tag",
                    bounds: Rect(x: 0, y: 40, width: 40, height: 20),
                    state: NodeState(enabled: true), actions: [], origin: "adapter"
                ))
            }
        }
        return CapturedTree(
            tree: UiGetTreeResult(screen: screen, maxLocalId: registry.maxIssuedId, roots: roots)
        ) { _ in .unavailable(.init(reason: "none")) }
    }
    defer { server.stop() }

    let (ports, continuation) = AsyncStream<UInt16>.makeStream()
    server.start(
        sdk: SdkInfo(version: "1", platform: .ios),
        app: AppInfo(id: "test", name: "Test", version: "1", pid: Int(getpid())),
        device: DeviceInfo(osVersion: "16", model: "Simulator", simulatorUdid: UUID().uuidString),
        screen: screen
    ) { continuation.yield($0) }
    var portIter = ports.makeAsyncIterator()
    let port = try #require(await portIter.next())

    let fd = socket(AF_INET, SOCK_STREAM, 0)
    try #require(fd >= 0)
    defer { close(fd) }
    var addr = sockaddr_in()
    addr.sin_family = sa_family_t(AF_INET)
    addr.sin_port = port.bigEndian
    addr.sin_addr.s_addr = INADDR_LOOPBACK.bigEndian
    let connected = withUnsafePointer(to: &addr) {
        $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
            connect(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size))
        }
    }
    try #require(connected == 0)

    func sendMessage(_ message: RpcMessage) throws {
        let payload = try JSONEncoder().encode(message)
        var size = UInt32(payload.count).bigEndian
        let packet = withUnsafeBytes(of: &size) { Data($0) } + payload
        _ = packet.withUnsafeBytes { Darwin.send(fd, $0.baseAddress, packet.count, 0) }
    }
    func readMessage() throws -> RpcMessage {
        var header = Data(count: 4)
        _ = header.withUnsafeMutableBytes { recv(fd, $0.baseAddress, 4, MSG_WAITALL) }
        let count = header.reduce(0) { ($0 << 8) | Int($1) }
        var body = Data(count: count)
        _ = body.withUnsafeMutableBytes { recv(fd, $0.baseAddress, count, MSG_WAITALL) }
        return try JSONDecoder().decode(RpcMessage.self, from: body)
    }

    _ = try readMessage() // session.hello
    let welcome = try JSONDecoder().decode(
        [String: JsonValue].self,
        from: JSONEncoder().encode(SessionWelcomeParams(
            protocol: ProtocolConstants.protocolVersion, daemonVersion: "1", sessionId: "s"
        ))
    )
    try sendMessage(.event(RpcEvent(method: ProtocolMethods.sessionWelcome, params: welcome)))

    func callResolve(_ id: String, _ target: EvalTarget) throws -> RpcMessage {
        let params = try JSONDecoder().decode(
            [String: JsonValue].self,
            from: JSONEncoder().encode(IosEvalResolveParams(target: target))
        )
        try sendMessage(.request(RpcRequest(id: id, method: ProtocolMethods.runtimeResolve, params: params)))
        return try readMessage()
    }

    // 1. Unbound target works before any snapshot.
    guard case .successResponse(let unboundResp) = try callResolve("r1", .unbound(EvalUnbound())) else {
        Issue.record("Expected unbound resolve success")
        return
    }
    let unbound = try JSONDecoder().decode(IosEvalResolveResult.self, from: JSONEncoder().encode(unboundResp.result))
    #expect(unbound.bridgeModule == MobileUseEvalBridge.bridgeModuleName)
    #expect(unbound.pinId == nil && unbound.address == nil)

    // 2. Capture initial tree so local IDs 1 (view), 2 (swiftui virtual), 3 (adapter child) are registered.
    try sendMessage(.request(RpcRequest(id: "t1", method: ProtocolMethods.uiGetTree, params: [:])))
    guard case .successResponse = try readMessage() else {
        Issue.record("Expected initial tree")
        return
    }

    // 3. Direct node (id 1) resolves to fixture.mountedView address.
    guard case .successResponse(let viewResp) = try callResolve("r2", .node(EvalNode(localId: 1))) else {
        Issue.record("Expected view node resolve success")
        return
    }
    let resolvedView = try JSONDecoder().decode(IosEvalResolveResult.self, from: JSONEncoder().encode(viewResp.result))
    let viewPin = try #require(resolvedView.pinId)
    let viewAddr = try parseAddress(resolvedView.address)
    let liveViewId = await MainActor.run { fixture.mountedView.map(ObjectIdentifier.init) }
    #expect(ObjectIdentifier(MobileUseEvalBridge.object(at: viewAddr)) == liveViewId)

    // Release pin.
    let releaseParams = try JSONDecoder().decode(
        [String: JsonValue].self,
        from: JSONEncoder().encode(IosEvalReleaseParams(pinId: viewPin))
    )
    try sendMessage(.request(RpcRequest(id: "rel1", method: ProtocolMethods.runtimeRelease, params: releaseParams)))
    guard case .successResponse(let relResp) = try readMessage() else {
        Issue.record("Expected release success")
        return
    }
    let released = try JSONDecoder().decode(IosEvalReleaseResult.self, from: JSONEncoder().encode(relResp.result))
    #expect(released.released)

    // 4. Virtual node without instance (id 2) returns UNSUPPORTED.
    guard case .errorResponse(let virtErr) = try callResolve("r3", .node(EvalNode(localId: 2))) else {
        Issue.record("Expected virtual node UNSUPPORTED")
        return
    }
    #expect(virtErr.error.code == .unsupported)

    // 5. Adapter child node (id 3) returns child while mounted, NOT_HITTABLE when removed.
    guard case .successResponse(let childResp) = try callResolve("r4", .node(EvalNode(localId: 3))) else {
        Issue.record("Expected adapter child resolve success")
        return
    }
    let resolvedChild = try JSONDecoder().decode(IosEvalResolveResult.self, from: JSONEncoder().encode(childResp.result))
    let childAddr = try parseAddress(resolvedChild.address)
    let liveChild = await MainActor.run { fixture.adapterChild }
    let liveChildId = ObjectIdentifier(liveChild)
    #expect(ObjectIdentifier(MobileUseEvalBridge.object(at: childAddr)) == liveChildId)

    await MainActor.run { fixture.adapterMounted = false }
    guard case .errorResponse(let unmountedErr) = try callResolve("r5", .node(EvalNode(localId: 3))) else {
        Issue.record("Expected removed adapter child NOT_HITTABLE")
        return
    }
    #expect(unmountedErr.error.code == .notHittable)

    // 6. Object handle minted via MobileUseEvalBridge resolves in the same session, and fails with STALE_REF on unknown handle.
    let mintedData = try readDescriptor(
        MobileUseEvalBridge.encodeSuccess(liveChild, session: unbound.session),
        expectedTag: "OK"
    )
    let mintedVal = try JSONDecoder().decode(EvalValue.self, from: mintedData)
    guard case .object(let handleFields) = mintedVal.value,
          case .string(let mintedHandle) = handleFields["handle"] else {
        Issue.record("Expected minted object handle")
        return
    }
    guard case .successResponse(let objResp) = try callResolve("r6", .object(EvalObject(handle: mintedHandle))) else {
        Issue.record("Expected object handle resolve success")
        return
    }
    let resolvedObj = try JSONDecoder().decode(IosEvalResolveResult.self, from: JSONEncoder().encode(objResp.result))
    let objAddr = try parseAddress(resolvedObj.address)
    #expect(ObjectIdentifier(MobileUseEvalBridge.object(at: objAddr)) == liveChildId)

    guard case .errorResponse(let staleObjErr) = try callResolve(
        "r7", .object(EvalObject(handle: "obj_00000000000000000000000000000000"))
    ) else {
        Issue.record("Expected unknown handle STALE_REF")
        return
    }
    #expect(staleObjErr.error.code == .staleRef)
}
#endif
