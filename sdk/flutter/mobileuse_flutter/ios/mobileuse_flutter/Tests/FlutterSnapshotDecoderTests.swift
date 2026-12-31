#if DEBUG && (os(macOS) || targetEnvironment(simulator))
import Foundation
import MobileUse
import MobileUseProtocol
import Testing

private extension FlutterSnapshot {
    var roots: [RawNode] {
        mapRoots { node, children in node.replacing(children: .some(children)) }
    }
}

private func row(_ id: Int, parent: Int?) -> [String: Any] {
    var fields: [String: Any] = [
        "id": id,
        "className": "flutter.Text",
        "simpleName": "Text",
        "bounds": ["x": 0.25, "y": 0, "width": 20, "height": 12],
        "state": ["enabled": true],
        "actions": [] as [String],
        "origin": "flutter",
        "flutter": [:] as [String: Any],
    ]
    if let parent {
        fields["parentId"] = parent
    }
    return fields
}

private func elements(_ ids: Int...) -> FlutterElementTable {
    FlutterElementTable(isolateId: "isolates/1", viewId: 0, byNode: ids, retained: [])
}

private func sourceTableJson(_ sources: FlutterSourceTable) -> [String: Any] {
    [
        "files": sources.files,
        "sites": sources.sites.map { site -> [String: Any] in
            [
                "fileIndex": site.fileIndex,
                "line": site.line,
                "column": site.column,
                "call": site.call,
                "local": site.local,
            ]
        },
        "byNode": sources.byNode,
    ]
}

private func elementTableJson(_ elements: FlutterElementTable) -> [String: Any] {
    [
        "isolateId": elements.isolateId,
        "viewId": elements.viewId,
        "byNode": elements.byNode,
        "retained": elements.retained,
    ]
}

private func payload(
    _ nodes: [[String: Any]], _ sources: FlutterSourceTable, _ elements: FlutterElementTable
) throws -> Data {
    try JSONSerialization.data(withJSONObject: [
        "nodes": nodes,
        "sources": sourceTableJson(sources),
        "elements": elementTableJson(elements),
    ])
}

private let disabled = FlutterSourceTable(files: [], sites: [], byNode: [])

@Test(arguments: [true, false])
@MainActor
func pendingSnapshotOnlyStopsWhenItsMountIsInvalidated(_ sameMount: Bool) async throws {
    let token = NSObject()
    let name = Notification.Name("MobileUseFlutterMountInvalidated")
    let ctx = SnapshotContext(registry: NodeRegistry(continuing: nil), includeHidden: false)
    var merged: String?
    do {
        _ = try await ctx.captureRoots {
            ctx.deferReply({ complete in
                let reply = FlutterSnapshotReply(token: token, invalidation: name, complete: complete)
                NotificationCenter.default.post(name: name, object: sameMount ? token : NSObject())
                reply.receive(.string("snapshot"))
            }, decode: { (payload: String) in payload }, merge: { merged = $0 })
            return []
        }
        #expect(!sameMount)
        #expect(merged == "snapshot")
    } catch let error as CaptureError {
        #expect(sameMount)
        #expect(error.code == .timeout)
        #expect(merged == nil)
    }
}

@Test func locatesSelfAndOnlyLocalAncestorsAcrossRepeatedSites() throws {
    let nodes = (1...4).map { row($0, parent: $0 == 1 ? nil : $0 - 1) }
    let table = FlutterSourceTable(files: ["app.dart", "framework.dart"], sites: [
        .init(fileIndex: 0, line: 15, column: 8, call: "Card", local: true),
        .init(fileIndex: 1, line: 20, column: 9, call: "InkWell", local: false),
    ], byNode: [1, 1, 2, 2])
    let ids = elements(100, 80, 70, 60)
    let snapshot = try FlutterSnapshotDecoder.decode(from: payload(nodes, table, ids), includeHidden: true)
    #expect(try snapshot.sources.locate(4) == .flutter(.init(calls: [
        .init(file: "framework.dart", line: 20, column: 9, call: "InkWell", local: false, depth: 0),
        .init(file: "app.dart", line: 15, column: 8, call: "Card", local: true, depth: 2),
        .init(file: "app.dart", line: 15, column: 8, call: "Card", local: true, depth: 3),
    ])))
    let off = try FlutterSnapshotDecoder.decode(from: payload(nodes, disabled, ids), includeHidden: true)
    #expect(try off.sources.locate(4) == .unavailable(.init(reason: "Flutter widget creation tracking is disabled")))
    for byNode in [[1], [1, 2, 3, 4], [1, -1, 0, 0]] {
        let bad = FlutterSourceTable(files: table.files, sites: table.sites, byNode: byNode)
        #expect(throws: CaptureError.self) {
            try FlutterSnapshotDecoder.decode(from: payload(nodes, bad, ids), includeHidden: true)
        }
    }
}

@Test func restoresSiblingOrderAndOmitsHiddenSubtrees() throws {
    var hidden = row(2, parent: 1)
    hidden["visibility"] = ["kind": "hidden"]
    let rows = [row(1, parent: nil), hidden, row(3, parent: 2), row(4, parent: 1)]
    let data = try payload(rows, disabled, elements(10, 20, 30, 40))
    let full = try FlutterSnapshotDecoder.decode(from: data, includeHidden: true).roots
    #expect(full.map(\.id) == [1])
    #expect(full.first?.children?.map(\.id) == [2, 4])
    #expect(full.first?.children?.first?.children?.map(\.id) == [3])
    let visible = try FlutterSnapshotDecoder.decode(from: data, includeHidden: false)
    #expect(visible.roots.first?.children?.map(\.id) == [4])
    #expect(visible.liveKeys.count == 4)
}

@Test func interleavedRootsKeepSiblingOrderAndPruneOnlyHiddenBranches() throws {
    var hidden = row(3, parent: 1)
    hidden["visibility"] = ["kind": "hidden"]
    let rows = [
        row(1, parent: nil), row(2, parent: nil), hidden, row(4, parent: 2),
        row(5, parent: 1), row(6, parent: 3), row(7, parent: 2), row(8, parent: 1),
    ]
    let data = try payload(rows, disabled, elements(11, 22, 33, 44, 55, 66, 77, 88))
    for includeHidden in [true, false] {
        let snapshot = try FlutterSnapshotDecoder.decode(from: data, includeHidden: includeHidden)
        let roots = snapshot.roots
        #expect(roots.map(\.id) == [1, 2])
        #expect(roots[0].children?.map(\.id) == (includeHidden ? [3, 5, 8] : [5, 8]))
        #expect(roots[1].children?.map(\.id) == [4, 7])
        #expect(roots[0].children?.first?.children?.first?.id == (includeHidden ? 6 : nil))
        #expect(snapshot.liveKeys.count == 8)
    }
}

@Test func elementKeysFollowReorderAndDistinguishIsolatesAndViews() throws {
    let nodes = [row(1, parent: nil), row(2, parent: 1), row(3, parent: 1)]
    func read(_ table: FlutterElementTable) throws -> FlutterSnapshot {
        try FlutterSnapshotDecoder.decode(from: payload(nodes, disabled, table), includeHidden: true)
    }
    let original = try read(elements(10, 20, 30))
    let moved = try read(.init(isolateId: "isolates/1", viewId: 0, byNode: [10, 30, 20], retained: [40]))
    let replaced = try read(elements(10, 40, 30))
    #expect(original.elementKeys[1] == moved.elementKeys[2])
    #expect(original.elementKeys[2] == moved.elementKeys[1])
    #expect(original.elementKeys[1] != replaced.elementKeys[1])
    #expect(moved.liveKeys == original.liveKeys.union([replaced.elementKeys[1]]))
    for (isolateId, viewId) in [("isolates/2", 0), ("isolates/1", 1)] {
        let other = try read(.init(isolateId: isolateId, viewId: viewId, byNode: [10, 20, 30], retained: []))
        #expect(original.liveKeys.isDisjoint(with: other.liveKeys))
    }
}

@Test func rejectsAmbiguousAndIncompleteElementTables() throws {
    let nodes = [row(1, parent: nil), row(2, parent: 1)]
    for table in [
        elements(1), elements(1, 2, 3), elements(1, 1), elements(0, 2),
        .init(isolateId: "", viewId: 0, byNode: [1, 2], retained: []),
        .init(isolateId: "isolates/1", viewId: -1, byNode: [1, 2], retained: []),
        .init(isolateId: "isolates/1", viewId: 0, byNode: [1, 2], retained: [2]),
        .init(isolateId: "isolates/1", viewId: 0, byNode: [1, 2], retained: [-1]),
    ] {
        let data = try payload(nodes, disabled, table)
        #expect(throws: CaptureError.self) {
            try FlutterSnapshotDecoder.decode(from: data, includeHidden: true)
        }
    }
}

@Test func rejectsDuplicateIdsAndMissingParents() throws {
    let root = row(1, parent: nil)
    for rows in [[root, root], [root, row(3, parent: 2)]] {
        let data = try payload(rows, disabled, elements(1, 2))
        #expect(throws: CaptureError.self) {
            try FlutterSnapshotDecoder.decode(from: data, includeHidden: true)
        }
    }
}

@Test func channelPreservesFlatNodeFieldsWhileRebuildingChildren() throws {
    let fields: [String: Any] = [
        "id": 2, "className": "flutter.Text", "simpleName": "Text", "origin": "flutter",
        "role": "button", "text": "A", "label": "B", "hint": "C", "value": "D", "testId": "E",
        "bounds": ["x": 0.25, "y": 2, "width": 3, "height": 4], "state": ["enabled": true, "checked": false],
        "visibility": ["kind": "hidden"], "actions": ["click", "longClick"],
        "flutter": ["local": true, "platformViewId": 0, "noBox": false,
                    "clipRect": ["x": 1, "y": 2, "width": 3, "height": 4]] as [String: Any],
        "touch": ["blockerIds": [1]],
    ]
    var child = fields
    child["parentId"] = 1
    let data = try payload([row(1, parent: nil), child], disabled, elements(9, 5))
    let snapshot = try FlutterSnapshotDecoder.decode(from: data, includeHidden: true)
    let node = try #require(snapshot.roots.first?.children?.first)
    let expected = RawNode(
        id: 2,
        className: "flutter.Text",
        simpleName: "Text",
        role: "button",
        text: "A",
        label: "B",
        hint: "C",
        value: "D",
        testId: "E",
        bounds: Rect(x: 0.25, y: 2, width: 3, height: 4),
        state: NodeState(enabled: true, checked: false),
        visibility: .hidden(.init()),
        actions: [.click, .longClick],
        origin: "flutter",
        flutter: FlutterNodeInfo(
            local: true,
            platformViewId: 0,
            noBox: false,
            clipRect: Rect(x: 1, y: 2, width: 3, height: 4)
        ),
        touch: TouchGeometry(blockerIds: [1])
    )
    #expect(node == expected)
}

@Test func rejectsInvalidFlutterNodeFields() throws {
    let root = row(1, parent: nil)
    let invalidFields: [[String: Any]] = [
        ["id": 1.9], ["visibility": ["kind": "blocked", "byId": 2.5, "byName": "Overlay"]],
        ["visibility": ["kind": "offscreen", "direction": "diagonal"]],
        ["state": ["enabled": true, "focused": 1]], ["text": false], ["ext": ["badgeType": "forbidden"]],
        ["flutter": ["platformViewId": 1.9]], ["flutter": ["platformViewId": UInt64.max]],
        ["parentId": 0.5], ["parentId": NSNull()], ["children": []], ["children": NSNull()],
    ]
    for fields in invalidFields {
        let row = root.merging(fields) { _, new in new }
        let encoded = try payload([row], disabled, elements(1))
        #expect(throws: CaptureError.self, "\(fields)") {
            try FlutterSnapshotDecoder.decode(from: encoded, includeHidden: true)
        }
    }
}

@Test func snapshotRequiresExactFlutterNodeInfoKeysAndTypes() throws {
    var node = row(1, parent: nil)
    node["flutter"] = ["noBox": true]
    let decoded = try FlutterSnapshotDecoder.decode(from: payload([node], disabled, elements(11)), includeHidden: true)
    #expect(decoded.roots.first?.flutter?.noBox == true)

    for info: [String: Any] in [["no_box": true], ["noBox": "true"]] {
        node["flutter"] = info
        let malformed = try payload([node], disabled, elements(11))
        #expect(throws: CaptureError.self) {
            try FlutterSnapshotDecoder.decode(from: malformed, includeHidden: true)
        }
    }
}

@Test func snapshotExposesElementIdsAndEvalCallContracts() throws {
    let nodes = [row(1, parent: nil), row(2, parent: 1)]
    let snapshot = try FlutterSnapshotDecoder.decode(from: payload(nodes, disabled, elements(11, 22)), includeHidden: true)
    #expect(snapshot.elementIds == [11, 22])

    let unbound = FlutterEvalCall.resolve(FlutterEvalResolveParams(target: .unbound(.init()), session: 3))
    #expect(unbound.method == "evalResolve")
    #expect(unbound.payload == #"{"target":{"kind":"unbound"},"session":3}"#)
    let node = FlutterEvalCall.resolve(FlutterEvalResolveParams(target: .node(.init(localId: 42)), session: 4, pinTtlMs: 35_000))
    #expect(node.payload == #"{"target":{"kind":"node","localId":42},"session":4,"pinTtlMs":35000}"#)
    let obj = FlutterEvalCall.resolve(
        FlutterEvalResolveParams(target: .object(.init(handle: "obj_0123456789abcdef0123456789abcdef")), session: 5)
    )
    #expect(obj.payload == #"{"target":{"kind":"object","handle":"obj_0123456789abcdef0123456789abcdef"},"session":5}"#)

    let resolved = try unbound.decode(
        #"{"vmServiceUri":"ws://127.0.0.1:41234/tok=/ws","isolateId":"isolates/7","pinId":"pin_1"}"#
    )
    #expect(resolved == FlutterEvalResolveResult(vmServiceUri: "ws://127.0.0.1:41234/tok=/ws", isolateId: "isolates/7", pinId: "pin_1"))
    #expect(throws: FlutterDecodeError.self) {
        _ = try unbound.decode(#"{"vmServiceUri":"ws://127.0.0.1:41234/tok=/ws","isolateId":"isolates/7"}"#)
    }

    let release = FlutterEvalCall.release(EvalReleaseParams(pinId: "pin_1"))
    #expect(release.method == "evalRelease")
    #expect(release.payload == #"{"pinId":"pin_1"}"#)
    #expect(try release.decode(#"{"released":true}"#) == EvalReleaseResult(released: true))
    #expect(throws: FlutterDecodeError.self) {
        _ = try release.decode(#"{"released":true,"extra":1}"#)
    }

    let close = FlutterEvalCall.close(FlutterEvalCloseParams(session: 37))
    #expect(close.method == "evalClose")
    #expect(close.payload == #"{"session":37}"#)
}

@MainActor
private final class FakeFlutterChannel {
    var ready: Bool
    let handler: (String, String) -> FlutterChannelReply
    var received: [(String, String)] = []

    init(ready: Bool = true, handler: @escaping (String, String) -> FlutterChannelReply) {
        self.ready = ready
        self.handler = handler
    }

    var client: FlutterEvalChannel {
        FlutterEvalChannel(ready: { self.ready }) { method, arguments, completion in
            self.received.append((method, arguments))
            completion?(self.handler(method, arguments))
        }
    }
}

@MainActor
private final class FakeFlutterEvalTarget: FlutterEvalTarget {
    private weak var host: AnyObject?
    let elementId: Int
    var channel: FakeFlutterChannel?

    init(host: AnyObject, elementId: Int, channel: FakeFlutterChannel?) {
        self.host = host
        self.elementId = elementId
        self.channel = channel
    }

    var isAlive: Bool { host != nil && channel != nil }
    var target: AnyObject? { host }
    func resolveChannel() -> FlutterEvalChannel? { host != nil ? channel?.client : nil }
}

@MainActor
private final class ChannelRegistryBox {
    var channels: [FakeFlutterChannel] = []
}

@Test(arguments: [true, false])
@MainActor
func cancelledFlutterEvalDropsQueuedOrLateReply(replyQueued: Bool) async throws {
    let (callbacks, sent) = AsyncStream<@Sendable (FlutterChannelReply) -> Void>.makeStream()
    let request = Task {
        let channel = FlutterEvalChannel(ready: { true }) { _, _, complete in
            if let complete { sent.yield(complete) }
            sent.finish()
        }
        return try await channel.send(.resolve(.init(target: .unbound(.init()), session: 1)))
    }
    var iterator = callbacks.makeAsyncIterator()
    let complete = try #require(await iterator.next())
    let watchdog = Task {
        try await Task.sleep(for: .seconds(5))
        Issue.record("Cancelled eval is still waiting for a reply")
        complete(.string("delayed"))
    }
    defer { watchdog.cancel() }
    if replyQueued { complete(.string("queued")) }
    request.cancel()
    do {
        _ = try await request.value
        Issue.record("Expected cancellation")
    } catch is CancellationError {}
    if !replyQueued { complete(.string("late")) }
}

@Test
@MainActor
func iosFlutterEvalServiceDistinguishesStaleObjectsFromUnboundRequestsWithoutEngines() async throws {
    let service = IosFlutterEvalService { [] }
    let object = EvalTarget.object(.init(handle: "obj_0123456789abcdef0123456789abcdef"))
    do {
        _ = try await service.flutterResolve(FlutterEvalResolveParams(target: object, session: 1), nodes: nil)
        Issue.record("Expected staleRef after the last engine detached")
    } catch let error as CaptureError {
        #expect(error.code == .staleRef)
    }

    do {
        _ = try await service.flutterResolve(FlutterEvalResolveParams(target: .unbound(.init()), session: 1), nodes: nil)
        Issue.record("Expected notFound with zero engines")
    } catch let error as CaptureError {
        #expect(error.code == .notFound)
        #expect(error.message.contains("--runtime native"))
    }
}

@Test
@MainActor
func iosFlutterEvalServiceRoutesUnboundMultiEngineObjectsNodesAndRelease() async throws {
    let box = ChannelRegistryBox()
    let service = IosFlutterEvalService { box.channels.map(\.client) }
    let ch1 = FakeFlutterChannel { method, args in
        if method == "evalResolve" {
            if args.contains("obj_00000000000000000000000000000002") {
                return .error(code: "STALE_REF", message: "not in engine 1")
            }
            if args.contains("\"localId\":99") {
                return .error(code: "NOT_HITTABLE", message: "detached")
            }
            return .string(#"{"vmServiceUri":"ws://127.0.0.1:41001/a=/ws","isolateId":"isolates/101","pinId":"p1"}"#)
        }
        return .string(#"{"released":false}"#)
    }
    let ch2 = FakeFlutterChannel { method, args in
        if method == "evalResolve" {
            if args.contains("obj_00000000000000000000000000000002") {
                return .string(#"{"vmServiceUri":"ws://127.0.0.1:41002/b=/ws","isolateId":"isolates/202","pinId":"p2"}"#)
            }
            if args.contains("obj_ffffffffffffffffffffffffffffffff") {
                return .error(code: "STALE_REF", message: "missing")
            }
            return .string(#"{"vmServiceUri":"ws://127.0.0.1:41002/b=/ws","isolateId":"isolates/202","pinId":"p2"}"#)
        }
        return .string(#"{"released":true}"#)
    }

    box.channels = [ch1]
    let single = try await service.flutterResolve(FlutterEvalResolveParams(target: .unbound(.init()), session: 1), nodes: nil)
    #expect(single.isolateId == "isolates/101")

    box.channels = [ch1, ch2]
    do {
        _ = try await service.flutterResolve(FlutterEvalResolveParams(target: .unbound(.init()), session: 1), nodes: nil)
        Issue.record("Expected ambiguous with two engines")
    } catch let error as CaptureError {
        #expect(error.code == .ambiguous)
        #expect(error.message.contains("isolates/101"))
        #expect(error.message.contains("isolates/202"))
    }

    let objFound = try await service.flutterResolve(
        FlutterEvalResolveParams(target: .object(.init(handle: "obj_00000000000000000000000000000002")), session: 1),
        nodes: nil
    )
    #expect(objFound.isolateId == "isolates/202")
    #expect(objFound.pinId == "p2")

    let registry = NodeRegistry(continuing: nil)
    let nativeObj = NSObject()
    let hostObj = NSObject()
    let nativeId = registry.idFor(nativeObj)
    let targetHandle = FakeFlutterEvalTarget(host: hostObj, elementId: 77, channel: ch1)
    let flutterId = registry.idForVirtual(provider: "flutter", host: hostObj, localKey: "isolates/101:0:77", evalHandle: targetHandle) {
        targetHandle
    }
    let detachedHandle = FakeFlutterEvalTarget(host: hostObj, elementId: 99, channel: ch1)
    let detachedId = registry.idForVirtual(provider: "flutter", host: hostObj, localKey: "isolates/101:0:99", evalHandle: detachedHandle) {
        detachedHandle
    }
    registry.releaseObservations()

    let nodeRes = try await service.flutterResolve(
        FlutterEvalResolveParams(target: .node(.init(localId: flutterId)), session: 2, pinTtlMs: 35_000),
        nodes: registry
    )
    #expect(nodeRes.isolateId == "isolates/101")
    #expect(ch1.received.last?.1 == #"{"target":{"kind":"node","localId":77},"session":2,"pinTtlMs":35000}"#)

    do {
        _ = try await service.flutterResolve(
            FlutterEvalResolveParams(target: .node(.init(localId: nativeId)), session: 2),
            nodes: registry
        )
        Issue.record("Expected invalidArgs for native node")
    } catch let error as CaptureError {
        #expect(error.code == .invalidArgs)
    }

    do {
        _ = try await service.flutterResolve(
            FlutterEvalResolveParams(target: .node(.init(localId: detachedId)), session: 2),
            nodes: registry
        )
        Issue.record("Expected notHittable from Dart")
    } catch let error as CaptureError {
        #expect(error.code == .notHittable)
    }

    targetHandle.channel = nil
    do {
        _ = try await service.flutterResolve(
            FlutterEvalResolveParams(target: .node(.init(localId: flutterId)), session: 2),
            nodes: registry
        )
        Issue.record("Expected staleRef when engine is no longer current")
    } catch let error as CaptureError {
        #expect(error.code == .staleRef)
    }

    let released = try await service.flutterRelease(EvalReleaseParams(pinId: "p2"))
    #expect(released == EvalReleaseResult(released: true))
}

private struct FakeFlutterChannelError: FlutterChannelError {
    let code: String
    let message: String?
}

@Test func flutterChannelReplyClassifiesRawReplies() {
    func classify(_ raw: Any?) -> FlutterChannelReply {
        FlutterChannelReply(rawReply: raw, notImplementedSentinel: nil)
    }

    #expect(classify("payload") == .string("payload"))
    #expect(
        classify(FakeFlutterChannelError(code: "NOT_FOUND", message: "detached"))
            == .error(code: "NOT_FOUND", message: "detached")
    )
    #expect(
        classify(FakeFlutterChannelError(code: "INTERNAL", message: nil))
            == .error(code: "INTERNAL", message: nil)
    )
    #expect(classify(nil) == .invalid)
    #expect(classify(42) == .invalid)
    #expect(classify(NSNull()) == .invalid)

    let sentinel = NSObject()
    #expect(classify(sentinel) == .invalid)
    #expect(FlutterChannelReply(rawReply: sentinel, notImplementedSentinel: sentinel) == .notImplemented)
    #expect(FlutterChannelReply(rawReply: NSObject(), notImplementedSentinel: sentinel) == .invalid)
}

@Test
@MainActor
func iosFlutterEvalServiceMapsSendEvalDecodeAndChannelErrors() async throws {
    let box = ChannelRegistryBox()
    let service = IosFlutterEvalService { box.channels.map(\.client) }

    let malformed = FakeFlutterChannel { method, _ in
        if method == "evalResolve" {
            return .string(#"{"vmServiceUri":"ws://127.0.0.1:41001/a=/ws"}"#)
        }
        return .string(#"{"released":true,"extra":1}"#)
    }
    box.channels = [malformed]

    do {
        _ = try await service.flutterResolve(FlutterEvalResolveParams(target: .unbound(.init()), session: 1), nodes: nil)
        Issue.record("Expected protocolMismatch on malformed evalResolve payload")
    } catch let error as CaptureError {
        #expect(error.code == .protocolMismatch)
    }

    do {
        _ = try await service.flutterRelease(EvalReleaseParams(pinId: "p1"))
        Issue.record("Expected protocolMismatch on malformed evalRelease payload")
    } catch let error as CaptureError {
        #expect(error.code == .protocolMismatch)
    }

    let detached = FakeFlutterChannel { _, _ in
        .error(code: ErrorCode.notFound.rawValue, message: "Flutter plugin channel is detached")
    }
    box.channels = [detached]

    do {
        _ = try await service.flutterResolve(FlutterEvalResolveParams(target: .unbound(.init()), session: 1), nodes: nil)
        Issue.record("Expected notFound when plugin channel is detached")
    } catch let error as CaptureError {
        #expect(error.code == .notFound)
        #expect(error.message == "Flutter plugin channel is detached")
    }
}
#endif
