#if DEBUG && os(macOS)
import CoreGraphics
import Darwin
import Foundation
import MobileUseCore
import MobileUseProtocol
@testable import MobileUseTransport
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
    private let parentHandle: AdapterBackedHandle?
    var mounted = true

    init(child: AnyObject, parentHandle: AdapterBackedHandle? = nil) {
        self.child = child
        self.parentHandle = parentHandle
    }

    var isAlive: Bool { (parentHandle?.isAlive ?? true) && mounted && child != nil }
    var target: AnyObject? { child }
    var evalTarget: AnyObject? { child }
}

private extension EvalEncoder {
    func encode(_ value: Any?) -> EvalData {
        encodeValue(value).value
    }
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
    #if arch(arm64)
    if #available(iOS 14.0, macOS 11.0, *) {
        #expect(encoder.encode(Float16(3.5)) == .double(3.5))
        #expect(encoder.encode(Float16.nan) == .string("NaN"))
    }
    #endif

    #expect(encoder.encode(NSDecimalNumber(string: "9007199254740991")) == .int(9_007_199_254_740_991))
    #expect(encoder.encode(NSDecimalNumber(string: "-9007199254740991")) == .int(-9_007_199_254_740_991))
    #expect(encoder.encode(NSDecimalNumber(string: "9007199254740993")) == .string("9007199254740993"))
    #expect(encoder.encode(NSDecimalNumber(string: "-9007199254740993")) == .string("-9007199254740993"))
    #expect(encoder.encode(NSDecimalNumber(string: "9007199254740993.00")) == .string("9007199254740993"))
    #expect(encoder.encode(NSDecimalNumber.notANumber) == .string("NaN"))
    #expect(encoder.encode(NSDecimalNumber(string: "12.5")) == .double(12.5))

    #expect(encoder.encode([1, 2, 3][1...2]) == .array([.int(2), .int(3)]))
    #expect(encoder.encode(["a": 1, "b": 2]) == .object(["a": .int(1), "b": .int(2)]))
    #expect(encoder.encode([1: "one"]) == .array([.array([.int(1), .string("one")])]))
    let nested: String??? = .some(.some("nested"))
    let containers: [Any] = [nested as Any, ContiguousArray<Int>(), [String: Bool](), Set([1]), [3: "last"]]
    let expected: EvalData = .array([
        .string("nested"), .array([]), .object([:]), .array([.int(1)]),
        .array([.array([.int(3), .string("last")])]),
    ])
    #expect(encoder.encode(containers) == expected)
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

    let weakHash = NSHashTable<AnyObject>.weakObjects()
    let weakKey = NSString(string: "weak-item")
    weakHash.add(weakKey)
    #expect(encoder.encode(weakHash) == .array([.string("weak-item")]))

    let opaqueMap = NSMapTable<AnyObject, AnyObject>(
        keyOptions: [.opaqueMemory, .opaquePersonality],
        valueOptions: [.opaqueMemory, .opaquePersonality]
    )
    NSMapInsert(opaqueMap, UnsafeRawPointer(bitPattern: 0x1234), UnsafeRawPointer(bitPattern: 0x5678))
    guard case .handle(let opaqueMapHandle) = encoder.encode(opaqueMap) else {
        Issue.record("Expected object handle for opaque NSMapTable")
        return
    }
    #expect(objects.resolve(opaqueMapHandle.handle).map(ObjectIdentifier.init) == ObjectIdentifier(opaqueMap))

    let opaqueObjectMap = NSMapTable<AnyObject, AnyObject>(
        keyOptions: [.opaqueMemory, .objectPersonality],
        valueOptions: [.strongMemory, .objectPersonality]
    )
    guard case .handle(let opaqueObjectMapHandle) = encoder.encode(opaqueObjectMap) else {
        Issue.record("Expected object handle for opaqueMemory NSMapTable")
        return
    }
    #expect(objects.resolve(opaqueObjectMapHandle.handle).map(ObjectIdentifier.init) == ObjectIdentifier(opaqueObjectMap))

    let opaqueHash = NSHashTable<AnyObject>(options: [.opaqueMemory, .integerPersonality])
    NSHashInsert(opaqueHash, UnsafeRawPointer(bitPattern: 0x1234))
    guard case .handle(let opaqueHashHandle) = encoder.encode(opaqueHash) else {
        Issue.record("Expected object handle for opaque NSHashTable")
        return
    }
    #expect(objects.resolve(opaqueHashHandle.handle).map(ObjectIdentifier.init) == ObjectIdentifier(opaqueHash))

    let entity = PureSwiftEntity(7)
    guard case .handle(let firstHandle) = encoder.encode(entity) else {
        Issue.record("Expected object handle")
        return
    }
    #expect(SessionObjects.isValidHandleFormat(firstHandle.handle))
    #expect(firstHandle.type.hasSuffix("PureSwiftEntity"))
    #expect(encoder.encode(entity) == .handle(firstHandle))
    #expect(objects.resolve(firstHandle.handle).map(ObjectIdentifier.init) == ObjectIdentifier(entity))

    let cycle = NSMutableArray()
    cycle.add(cycle)
    guard case .array(let cycleItems) = encoder.encode(cycle),
          cycleItems.count == 1,
          case .handle(let cycleHandle) = cycleItems[0] else {
        Issue.record("Expected cycle element to encode as handle")
        return
    }
    #expect(objects.resolve(cycleHandle.handle).map(ObjectIdentifier.init) == ObjectIdentifier(cycle))

    guard case .summary(let structSummary) = encoder.encode(SampleRecord(id: 3, title: "Draft")) else {
        Issue.record("Expected value summary for Swift struct")
        return
    }
    #expect(structSummary.type.hasSuffix("SampleRecord"))
    #expect(structSummary.description.contains("Draft"))

    guard case .summary(let enumSummary) = encoder.encode(LoadPhase.failed(503)) else {
        Issue.record("Expected value summary for Swift enum")
        return
    }
    #expect(enumSummary.description.contains("503"))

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
            let deepEncoded = EvalEncoder(objects: localObjects).encodeValue(nested)
            #expect(deepEncoded.handles == [localObjects.handle(for: localEntity)])
            deepBytesCount = try GeneratedWireCodec.encodeEvalValueBytes(
                deepEncoded,
                capacity: 32_768
            ).count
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

@Test
func evalValueTracksOnlyEmittedHandlesInEachResult() throws {
    let objects = SessionObjects()
    let encoder = EvalEncoder(objects: objects)
    let entity = PureSwiftEntity(7)
    let reused = objects.handle(for: entity)
    let lookalike = ["handle": "obj_0123456789abcdef0123456789abcdef", "type": "Demo.Item"]
    let cycle = NSMutableArray()
    cycle.add(cycle)
    defer { cycle.removeAllObjects() }

    let result = encoder.encodeValue([lookalike, ["entity": entity], cycle, entity] as [Any])
    let cycleHandle = try #require(result.handles.last)
    #expect(result.handles == [reused, cycleHandle])
    #expect(objects.resolve(cycleHandle) === cycle)
    #expect(objects.resolve(reused) === entity)
    #expect(encoder.encodeValue(lookalike).handles.isEmpty)
    #expect(encoder.encodeValue(entity).handles == [reused])
}

@Test
func evalContainersRetainPairOrderAndReuseSharedReferencesOutsideCycles() throws {
    let objects = SessionObjects()
    let encoder = EvalEncoder(objects: objects)
    let first = PureSwiftEntity(1)
    let second = PureSwiftEntity(2)
    let shared = NSMutableArray(objects: first, second)
    shared.add(shared)
    defer { shared.removeAllObjects() }

    let table = NSMapTable<AnyObject, AnyObject>(
        keyOptions: [.strongMemory, .objectPointerPersonality],
        valueOptions: [.strongMemory, .objectPointerPersonality]
    )
    table.setObject(shared, forKey: second)
    let result = encoder.encodeValue([table, shared] as [Any])
    let sequence = encoder.encode(shared)
    let key = encoder.encode(second)
    let encountered: [AnyObject] = [second, first, shared]
    #expect(result.handles == encountered.map { objects.handle(for: $0) })
    #expect(result.value == .array([.array([.array([key, sequence])]), sequence]))

    let pairs: [Int: Any] = [3: [7: second], 5: Optional<Int>.none as Any, 8: [1, 2]]
    let expected = pairs.map { key, value in
        EvalData.array([.int(Int64(key)), encoder.encode(value)])
    }
    #expect(encoder.encode(pairs) == .array(expected))
    let names = ["a": first, "b": second, "c": first]
    let ordered = names.values.first === first ? [first, second] : [second, first]
    #expect(encoder.encodeValue(names).handles == ordered.map { objects.handle(for: $0) })
}

@Test func mixedReferenceCyclesEndAtTheBackEdgeAndDuplicateStringKeysStayPairs() throws {
    let objects = SessionObjects()
    let encoder = EvalEncoder(objects: objects)
    let array = NSMutableArray()
    let dictionary = NSMutableDictionary()
    array.add(dictionary)
    dictionary["back"] = array
    defer {
        dictionary.removeAllObjects()
        array.removeAllObjects()
    }

    let result = encoder.encodeValue([array, dictionary, array] as [Any])
    #expect(result.handles == [objects.handle(for: array), objects.handle(for: dictionary)])
    #expect(result.value == .array([encoder.encode(array), encoder.encode(dictionary), encoder.encode(array)]))

    let table = NSMapTable<AnyObject, AnyObject>(
        keyOptions: [.strongMemory, .objectPointerPersonality], valueOptions: .strongMemory
    )
    for n in [1, 2] {
        table.setObject(NSNumber(value: n), forKey: NSMutableString(string: "same"))
    }
    guard case .array(let pairs) = encoder.encode(table) else {
        Issue.record("Equal strings from distinct keys must retain both values")
        return
    }
    #expect(pairs.count == 2)
    #expect(pairs.contains(.array([.string("same"), .int(1)])))
    #expect(pairs.contains(.array([.string("same"), .int(2)])))
}

private struct DecodedEvalValue: Decodable {
    let value: JsonValue
    let handles: [String]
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
    let evalValue = try JSONDecoder().decode(DecodedEvalValue.self, from: data)
    #expect(evalValue.handles.isEmpty)
    #expect(evalValue.value == .object(["ok": .bool(true), "items": .array([.int(1), .int(2), .int(3)])]))

    let liveEntity = PureSwiftEntity(5)
    let handleData = try readDescriptor(
        MobileUseEvalBridge.encodeSuccess(liveEntity, session: sessionId),
        expectedTag: "OK"
    )
    let decodedHandleValue = try JSONDecoder().decode(DecodedEvalValue.self, from: handleData)
    guard case .object(let wireHandle) = decodedHandleValue.value,
          case .string(let wireHandleId) = wireHandle["handle"],
          case .string(let wireHandleType) = wireHandle["type"] else {
        Issue.record("Expected EvalHandle v3 wire JSON from eval bridge buffer")
        return
    }
    #expect(decodedHandleValue.handles == [wireHandleId])
    #expect(objects.resolve(wireHandleId).map(ObjectIdentifier.init) == ObjectIdentifier(liveEntity))
    #expect(wireHandleType.hasSuffix("PureSwiftEntity"))

    let summaryData = try readDescriptor(
        MobileUseEvalBridge.encodeSuccess(SampleRecord(id: 7, title: "Shipped"), session: sessionId),
        expectedTag: "OK"
    )
    let decodedSummaryValue = try JSONDecoder().decode(DecodedEvalValue.self, from: summaryData)
    guard case .object(let wireSummary) = decodedSummaryValue.value,
          case .string(let wireSummaryType) = wireSummary["type"],
          case .string(let wireSummaryDesc) = wireSummary["description"] else {
        Issue.record("Expected EvalValueSummary v3 wire JSON from eval bridge buffer")
        return
    }
    #expect(decodedSummaryValue.handles.isEmpty)
    #expect(wireSummaryType.hasSuffix("SampleRecord"))
    #expect(wireSummaryDesc.contains("Shipped"))

    struct CustomFailure: Error { let reason = "boom-42" }
    let errData = try readDescriptor(MobileUseEvalBridge.encodeFailure(CustomFailure()), expectedTag: "ERR")
    let errText = String(decoding: errData, as: UTF8.self)
    #expect(errText.contains("boom-42"))

    let voidData = try readDescriptor(
        MobileUseEvalBridge.evaluate(session: sessionId) { () },
        expectedTag: "OK"
    )
    #expect(try JSONDecoder().decode(DecodedEvalValue.self, from: voidData).value == .null)

    let unknownSessionErr = try readDescriptor(
        MobileUseEvalBridge.encodeSuccess(PureSwiftEntity(1), session: 999_999),
        expectedTag: "ERR"
    )
    #expect(String(decoding: unknownSessionErr, as: UTF8.self).contains("999999"))

    MobileUseEvalBridge.unregister(sessionId, objects)
    let closedSessionErr = try readDescriptor(
        MobileUseEvalBridge.encodeSuccess(PureSwiftEntity(2), session: sessionId),
        expectedTag: "ERR"
    )
    #expect(String(decoding: closedSessionErr, as: UTF8.self).contains("\(sessionId)"))
}

@MainActor
private final class HostFixture {
    var mountedView: PureSwiftEntity? = PureSwiftEntity(10)
    let adapterChild = PureSwiftEntity(20)
    let nestedGrandChild = PureSwiftEntity(30)
    var adapterMounted = true
    var parentHandleAlive = true
}

private struct EvalFixtureUiService: UiService {
    let screen: ScreenInfo
    let fixture: HostFixture

    @MainActor
    func getTree(_ _: UiGetTreeParams, registry: NodeRegistry) async throws -> UiGetTreeResult {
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
                let parentHandle = AdapterBackedHandle(child: child)
                parentHandle.mounted = fixture.parentHandleAlive
                let childId = registry.idForAdapterChild(host: view, child: child) {
                    parentHandle
                }
                let grandChild = fixture.nestedGrandChild
                let grandChildId = registry.idForAdapterChild(host: view, child: grandChild) {
                    AdapterBackedHandle(child: grandChild, parentHandle: parentHandle)
                }
                roots.append(RawNode(
                    id: childId, className: "Tag", simpleName: "Tag",
                    bounds: Rect(x: 0, y: 40, width: 40, height: 20),
                    state: NodeState(enabled: true), actions: [], origin: "adapter",
                    children: [
                        RawNode(
                            id: grandChildId, className: "SubTag", simpleName: "SubTag",
                            bounds: Rect(x: 0, y: 40, width: 20, height: 20),
                            state: NodeState(enabled: true), actions: [], origin: "adapter"
                        ),
                    ]
                ))
            }
        }
        return UiGetTreeResult(screen: screen, maxLocalId: registry.maxIssuedId, roots: roots)
    }

    @MainActor
    func locate(_ _: UiLocateParams, registry _: NodeRegistry) throws -> UiLocateResult {
        .unavailable(.init(reason: "none"))
    }
}

@Test(.timeLimit(.minutes(1)))
func simulatorSessionResolvesAndReleasesEvalTargets() async throws {
    let screen = ScreenInfo(width: 393, height: 852, unit: .pt, scale: 3, rotation: 0)
    let fixture = await MainActor.run { HostFixture() }
    let server = SimulatorServer(ports: 49152...65535, uiService: EvalFixtureUiService(screen: screen, fixture: fixture))
    defer { server.stop() }

    let port = try await SimulatorTestClient.startServer(
        server,
        sdk: SdkInfo(version: "1", platform: .ios),
        app: AppInfo(id: "test", name: "Test", version: "1", pid: Int(getpid())),
        device: DeviceInfo(osVersion: "16", model: "Simulator", simulatorUdid: UUID().uuidString),
        screen: screen
    )

    let client = try SimulatorTestClient(port: port)
    defer { client.close() }

    _ = try await client.readMessage()
    try client.send(try SimulatorTestClient.welcomeFrame())

    func callResolve(_ id: String, _ target: EvalTarget) async throws -> RpcMessage {
        guard case .object(let params) = GeneratedWireCodec.encodeIosEvalResolveParams(IosEvalResolveParams(target: target)) else {
            throw ProtocolDecodeError("Expected object")
        }
        try client.send(.request(RpcRequest(id: id, method: ProtocolMethods.runtimeResolve, params: params, timeoutMs: nil)))
        return try await client.readMessage()
    }

    guard case .successResponse(let unboundResp) = try await callResolve("r1", .unbound(EvalUnbound())) else {
        Issue.record("Expected unbound resolve success")
        return
    }
    let unbound = try GeneratedWireCodec.decodeIosEvalResolveResult(unboundResp.result)
    #expect(unbound.bridgeModule == "MobileUseTransport")
    #expect(unbound.bridgeModule == MobileUseEvalBridge.bridgeModuleName)
    #expect(!unbound.pinId.isEmpty && unbound.address == nil)

    try client.send(.request(RpcRequest(id: "t1", method: ProtocolMethods.uiGetTree, params: [:], timeoutMs: nil)))
    guard case .successResponse = try await client.readMessage() else {
        Issue.record("Expected initial tree")
        return
    }

    guard case .successResponse(let viewResp) = try await callResolve("r2", .node(EvalNode(localId: 1))) else {
        Issue.record("Expected view node resolve success")
        return
    }
    let resolvedView = try GeneratedWireCodec.decodeIosEvalResolveResult(viewResp.result)
    let viewPin = resolvedView.pinId
    let viewAddr = try parseAddress(resolvedView.address)
    let liveViewId = await MainActor.run { fixture.mountedView.map(ObjectIdentifier.init) }
    #expect(ObjectIdentifier(MobileUseEvalBridge.object(at: viewAddr)) == liveViewId)

    guard case .object(let emptyReleaseParams) = GeneratedWireCodec.encodeEvalReleaseParams(EvalReleaseParams(pinId: "")) else {
        throw ProtocolDecodeError("Expected object")
    }
    try client.send(.request(RpcRequest(id: "rel0", method: ProtocolMethods.runtimeRelease, params: emptyReleaseParams, timeoutMs: nil)))
    guard case .errorResponse(let emptyReleaseErr) = try await client.readMessage() else {
        Issue.record("Expected invalidArgs for empty pinId")
        return
    }
    #expect(emptyReleaseErr.error.code == .invalidArgs)

    guard case .object(let releaseParams) = GeneratedWireCodec.encodeEvalReleaseParams(EvalReleaseParams(pinId: viewPin)) else {
        throw ProtocolDecodeError("Expected object")
    }
    try client.send(.request(RpcRequest(id: "rel1", method: ProtocolMethods.runtimeRelease, params: releaseParams, timeoutMs: nil)))
    guard case .successResponse(let relResp) = try await client.readMessage() else {
        Issue.record("Expected release success")
        return
    }
    let released = try GeneratedWireCodec.decodeEvalReleaseResult(relResp.result)
    #expect(released.released)

    guard case .errorResponse(let virtErr) = try await callResolve("r3", .node(EvalNode(localId: 2))) else {
        Issue.record("Expected virtual node UNSUPPORTED")
        return
    }
    #expect(virtErr.error.code == .unsupported)

    guard case .successResponse(let childResp) = try await callResolve("r4", .node(EvalNode(localId: 3))) else {
        Issue.record("Expected adapter child resolve success")
        return
    }
    let resolvedChild = try GeneratedWireCodec.decodeIosEvalResolveResult(childResp.result)
    let childAddr = try parseAddress(resolvedChild.address)
    let liveChild = await MainActor.run { fixture.adapterChild }
    let liveChildId = ObjectIdentifier(liveChild)
    #expect(ObjectIdentifier(MobileUseEvalBridge.object(at: childAddr)) == liveChildId)

    guard case .successResponse(let grandChildResp) = try await callResolve("r4b", .node(EvalNode(localId: 4))) else {
        Issue.record("Expected nested adapter grandchild resolve success")
        return
    }
    let resolvedGrandChild = try GeneratedWireCodec.decodeIosEvalResolveResult(grandChildResp.result)
    let grandChildAddr = try parseAddress(resolvedGrandChild.address)
    let liveGrandChildId = await MainActor.run { ObjectIdentifier(fixture.nestedGrandChild) }
    #expect(ObjectIdentifier(MobileUseEvalBridge.object(at: grandChildAddr)) == liveGrandChildId)

    await MainActor.run { fixture.parentHandleAlive = false }
    guard case .errorResponse(let detachedParentErr) = try await callResolve("r4c", .node(EvalNode(localId: 4))) else {
        Issue.record("Expected detached intermediate parent to invalidate nested grandchild")
        return
    }
    #expect(detachedParentErr.error.code == .notHittable)

    await MainActor.run {
        fixture.parentHandleAlive = true
        fixture.adapterMounted = false
    }
    guard case .errorResponse(let unmountedErr) = try await callResolve("r5", .node(EvalNode(localId: 3))) else {
        Issue.record("Expected removed adapter child NOT_HITTABLE")
        return
    }
    #expect(unmountedErr.error.code == .notHittable)

    let mintedData = try readDescriptor(
        MobileUseEvalBridge.encodeSuccess(liveChild, session: unbound.session),
        expectedTag: "OK"
    )
    let mintedVal = try JSONDecoder().decode(DecodedEvalValue.self, from: mintedData)
    guard case .object(let handleFields) = mintedVal.value,
          case .string(let mintedHandle) = handleFields["handle"] else {
        Issue.record("Expected minted object handle")
        return
    }
    guard case .successResponse(let objResp) = try await callResolve("r6", .object(EvalObject(handle: mintedHandle))) else {
        Issue.record("Expected object handle resolve success")
        return
    }
    let resolvedObj = try GeneratedWireCodec.decodeIosEvalResolveResult(objResp.result)
    let objAddr = try parseAddress(resolvedObj.address)
    #expect(ObjectIdentifier(MobileUseEvalBridge.object(at: objAddr)) == liveChildId)

    guard case .errorResponse(let staleObjErr) = try await callResolve(
        "r7", .object(EvalObject(handle: "obj_00000000000000000000000000000000"))
    ) else {
        Issue.record("Expected unknown handle STALE_REF")
        return
    }
    #expect(staleObjErr.error.code == .staleRef)
}

@Test
func swiftOverloadsDetermineAsyncResultWithoutRunningTheBody() {
    let entity = PureSwiftEntity(0)
    let noResult = MobileUseEvalBridge.evaluate(session: 1) {
        await Task.yield()
        entity.count += 1
    }
    let value = MobileUseEvalBridge.evaluate(session: 1) {
        await Task.yield()
        return entity
    }
    let nilValue = MobileUseEvalBridge.evaluate(session: 1) {
        await Task.yield()
        return nil
    }
    #expect(noResult == "ASYNC_VOID")
    #expect(value == "ASYNC_VALUE")
    #expect(nilValue == "ASYNC_VALUE")
    #expect(entity.count == 0)
}

@Test(.timeLimit(.minutes(1)))
func simulatorSessionExecutesRegisteredClosuresOnceAndDiscardsCancelledResults() async throws {
    let server = SimulatorServer(ports: 49152...65535, uiService: nil)
    defer { server.stop() }
    let port = try await SimulatorTestClient.startServer(
        server,
        sdk: SdkInfo(version: "1", platform: .ios),
        app: AppInfo(id: "test", name: "Test", version: "1", pid: Int(getpid())),
        device: DeviceInfo(osVersion: "16", model: "Simulator", simulatorUdid: UUID().uuidString),
        screen: ScreenInfo(width: 393, height: 852, unit: .pt, scale: 3, rotation: 0)
    )
    let client = try SimulatorTestClient(port: port)
    defer { client.close() }
    _ = try await client.readMessage()
    try client.send(try SimulatorTestClient.welcomeFrame())

    func resolve() async throws -> IosEvalResolveResult {
        try client.send(.request(.init(
            id: "resolve", method: ProtocolMethods.runtimeResolve,
            params: ["target": .object(["kind": .string("unbound")])], timeoutMs: nil
        )))
        guard case .successResponse(let response) = try await client.readMessage() else {
            throw ProtocolDecodeError("Expected eval pin")
        }
        return try GeneratedWireCodec.decodeIosEvalResolveResult(response.result)
    }

    func execute(_ pin: IosEvalResolveResult, timeoutMs: Int?) throws {
        try client.send(.request(.init(
            id: "execute", method: ProtocolMethods.runtimeExecute,
            params: ["pinId": .string(pin.pinId)], timeoutMs: timeoutMs
        )))
    }

    func expectError(_ code: ErrorCode, _ execution: EvalExecution) async throws {
        guard case .errorResponse(let response) = try await client.readMessage() else {
            throw ProtocolDecodeError("Expected eval error")
        }
        #expect(response.error.code == code)
        #expect(response.error.data == ["execution": .string(execution.rawValue)])
    }

    let released = try await resolve()
    weak var retained: PureSwiftEntity?
    do {
        let entity = PureSwiftEntity(42)
        retained = entity
        let registration = MobileUseEvalBridge.registerMain(session: released.session, pinId: released.pinId) {
            await Task.yield()
            return entity
        }
        #expect(registration == "ASYNC")
    }
    #expect(retained != nil)
    try client.send(.request(.init(
        id: "release", method: ProtocolMethods.runtimeRelease,
        params: ["pinId": .string(released.pinId)], timeoutMs: nil
    )))
    guard case .successResponse = try await client.readMessage() else { throw ProtocolDecodeError("Expected release") }
    #expect(retained == nil)
    try execute(released, timeoutMs: nil)
    try await expectError(.staleRef, .not_started)

    let timed = try await resolve()
    let (events, progress) = AsyncStream<String>.makeStream()
    var iterator = events.makeAsyncIterator()
    let pending = MobileUseEvalBridge.registerWorker(session: timed.session, pinId: timed.pinId) {
        progress.yield("started")
        defer { progress.yield(Task.isCancelled ? "cancelled" : "completed") }
        try await Task.sleep(nanoseconds: 10_000_000_000)
    }
    #expect(pending == "ASYNC")
    try execute(timed, timeoutMs: 200)
    #expect(await iterator.next() == "started")
    try await expectError(.timeout, .unknown)
    #expect(await iterator.next() == "cancelled")

    let oversized = try await resolve()
    let large = MobileUseEvalBridge.registerWorker(session: oversized.session, pinId: oversized.pinId) {
        await Task.yield()
        return String(repeating: "a", count: ProtocolConstants.maxFrameBytes)
    }
    #expect(large == "ASYNC")
    try execute(oversized, timeoutMs: nil)
    try await expectError(.evalFailed, .failed)

    let pin = try await resolve()
    let registration = MobileUseEvalBridge.registerMain(session: pin.session, pinId: pin.pinId) { () -> Any? in
        await Task.yield()
        MainActor.preconditionIsolated()
        return nil
    }
    #expect(registration == "ASYNC")
    let duplicate = MobileUseEvalBridge.registerWorker(session: pin.session, pinId: pin.pinId) { 42 }
    #expect(duplicate == "STALE")
    try execute(pin, timeoutMs: nil)
    guard case .successResponse(let result) = try await client.readMessage() else {
        throw ProtocolDecodeError("Expected async result")
    }
    #expect(try GeneratedWireCodec.decodeEvalValue(result.result) == EvalValue(value: .null, handles: []))
    try execute(pin, timeoutMs: nil)
    try await expectError(.staleRef, .not_started)

    let abandoned = try await resolve()
    do {
        let entity = PureSwiftEntity(43)
        retained = entity
        let pending = MobileUseEvalBridge.registerWorker(session: abandoned.session, pinId: abandoned.pinId) { entity }
        #expect(pending == "ASYNC")
    }
    #expect(retained != nil)
    let replacement = try SimulatorTestClient(port: port)
    defer { replacement.close() }
    _ = try await replacement.readMessage()
    #expect(retained == nil)
    let stale = MobileUseEvalBridge.registerWorker(session: abandoned.session, pinId: abandoned.pinId) { 42 }
    #expect(stale == "STALE")
}
#endif
