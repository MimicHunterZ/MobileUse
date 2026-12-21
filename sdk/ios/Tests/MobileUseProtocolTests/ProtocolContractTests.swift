import Foundation
import Testing
@testable import MobileUseProtocol

@Test func roundTripsDistinctRpcMessageKinds() throws {
    let messages: [RpcMessage] = [
        .request(RpcRequest(id: "1", method: ProtocolMethods.uiGetTree)),
        .successResponse(RpcSuccessResponse(id: "1", result: .null)),
        .errorResponse(RpcErrorResponse(id: "1", error: RpcError(code: .notFound, message: "missing"))),
        .cancel(RpcCancel(id: "1")),
        .event(RpcEvent(method: ProtocolMethods.ping)),
    ]
    for message in messages {
        let data = try JSONEncoder().encode(message)
        let decoded = try JSONDecoder().decode(RpcMessage.self, from: data)
        #expect(decoded == message)
    }
}

@Test func encodesTypedActionParamsToJsonValueAndCodable() throws {
    #expect(ActionParams().jsonValue == .object([:]))
    let params = ActionParams(
        longClick: LongClickActionParams(minimumDurationMs: 500),
        drag: DragActionParams(axis: .horizontal, minimumDistance: 24),
        longPressDrag: LongPressDragActionParams(minimumDurationMs: 350, minimumDistance: 36),
        swipe: SwipeActionParams(direction: .left)
    )
    let encodedJsonValue = try JSONEncoder().encode(params.jsonValue)
    let decoded = try JSONDecoder().decode(ActionParams.self, from: encodedJsonValue)
    #expect(decoded == params)
}

@Test func encodesGeneratedProtocolTypesToJsonValue() throws {
    let handle = EvalHandle(handle: "obj_0123456789abcdef0123456789abcdef", type: "Demo.Item")
    let decodedHandle = try JSONDecoder().decode(
        EvalHandle.self,
        from: try JSONEncoder().encode(handle.jsonValue)
    )
    #expect(decodedHandle == handle)

    let summary = EvalValueSummary(type: "Demo.State", description: "State(count: 2)")
    let decodedSummary = try JSONDecoder().decode(
        EvalValueSummary.self,
        from: try JSONEncoder().encode(summary.jsonValue)
    )
    #expect(decodedSummary == summary)

    let hitPath = HitPath(
        clip: Rect(x: 1, y: 2, width: 30, height: 40),
        evenOdd: true,
        elements: [.m(HitPathM(coords: [1, 2])), .z(HitPathZ(coords: []))]
    )
    let decodedHitPath = try JSONDecoder().decode(
        HitPath.self,
        from: try JSONEncoder().encode(hitPath.jsonValue)
    )
    #expect(decodedHitPath == hitPath)

    let touch = TouchGeometry(clip: Rect(x: 0, y: 0, width: 10, height: 20), clipsChildren: true)
    let decodedTouch = try JSONDecoder().decode(
        TouchGeometry.self,
        from: try JSONEncoder().encode(touch.jsonValue)
    )
    #expect(decodedTouch == touch)

    let window = TouchWindow(displayId: 0, touchable: true)
    let decodedWindow = try JSONDecoder().decode(
        TouchWindow.self,
        from: try JSONEncoder().encode(window.jsonValue)
    )
    #expect(decodedWindow == window)
}

@Test func hostExtensionsOnlySerializesInsideExtAndRejectsNonFiniteDouble() throws {
    #expect(HostExtensions.buildOrNil { _ in } == nil)
    #expect(HostExtensions.empty.isEmpty)

    let ext = HostExtensions.build {
        $0.put("id", "host-id")
        $0.put("origin", "custom")
        $0.put("flag", true)
        $0.put("count", 42)
        $0.put("big", Int64(9_007_199_254_740_991))
        $0.put("ratio", 1.5)
        $0.putNull("empty")
        $0.putArray("list", [.int(1), .string("a")])
        $0.putObject("nested") { inner in
            inner.put("inner", false)
        }
    }
    #expect(ext["id"] == .string("host-id"))
    #expect(ext["count"] == .int(42))

    let node = RawNode(
        id: 7,
        className: "Demo.Widget",
        simpleName: "Widget",
        bounds: Rect(x: 0, y: 0, width: 10, height: 20),
        state: NodeState(enabled: true),
        actions: [],
        origin: "uikit",
        ext: ext
    )

    let encoded = try JSONEncoder().encode(node)
    let jsonObj = try #require(JSONSerialization.jsonObject(with: encoded) as? [String: Any])
    #expect(jsonObj["id"] as? Int == 7)
    #expect(jsonObj["origin"] as? String == "uikit")
    let extObj = try #require(jsonObj["ext"] as? [String: Any])
    #expect(extObj["id"] as? String == "host-id")
    #expect(extObj["origin"] as? String == "custom")
    #expect(try JSONDecoder().decode(RawNode.self, from: encoded) == node)

    let decodedFromJsonValue = try JSONDecoder().decode(
        RawNode.self,
        from: try JSONEncoder().encode(node.jsonValue)
    )
    #expect(decodedFromJsonValue == node)

    let tree = UiGetTreeResult(
        screen: ScreenInfo(width: 393, height: 852, unit: .pt, scale: 3, rotation: 0),
        roots: [node]
    )
    let streamData = try encodeRpcSuccessResponse(id: "req-ext", result: tree)
    let envelope = try JSONDecoder().decode(RpcSuccessResponse.self, from: streamData)
    let streamedTree = try JSONDecoder().decode(
        UiGetTreeResult.self,
        from: try JSONEncoder().encode(envelope.result)
    )
    #expect(streamedTree == tree)

    for nonFinite in [Double.nan, Double.infinity, -Double.infinity] {
        let badExt = HostExtensions.build { $0.put("bad", nonFinite) }
        #expect(throws: EncodingError.self) {
            _ = try JSONEncoder().encode(badExt)
        }
        let badNode = RawNode(
            id: 1, className: "Bad", simpleName: "Bad",
            bounds: Rect(x: 0, y: 0, width: 1, height: 1),
            state: NodeState(enabled: true), actions: [], origin: "uikit",
            ext: badExt
        )
        #expect(throws: EncodingError.self) {
            _ = try encodeRpcSuccessResponse(
                id: "bad-ext",
                result: UiGetTreeResult(
                    screen: ScreenInfo(width: 1, height: 1, unit: .pt, scale: 1, rotation: 0),
                    roots: [badNode]
                )
            )
        }
    }
}

@Test func evalDataEncodesScalarsCollectionsHandleAndSummaryToV3WireJson() throws {
    let handle = EvalHandle(handle: "obj_0123456789abcdef0123456789abcdef", type: "Demo.Item")
    let summary = EvalValueSummary(type: "Demo.State", description: "State(count: 2)")
    let evalValue = EvalValue(value: .object([
        "nullVal": .null,
        "boolVal": .bool(true),
        "intVal": .int(-9_007_199_254_740_991),
        "doubleVal": .double(2.25),
        "strVal": .string("ok"),
        "arrVal": .array([.int(1), .handle(handle)]),
        "summaryVal": .summary(summary),
    ]))

    let expected: JsonValue = .object([
        "value": .object([
            "nullVal": .null,
            "boolVal": .bool(true),
            "intVal": .int(-9_007_199_254_740_991),
            "doubleVal": .double(2.25),
            "strVal": .string("ok"),
            "arrVal": .array([
                .int(1),
                .object([
                    "handle": .string("obj_0123456789abcdef0123456789abcdef"),
                    "type": .string("Demo.Item"),
                ]),
            ]),
            "summaryVal": .object([
                "type": .string("Demo.State"),
                "description": .string("State(count: 2)"),
            ]),
        ]),
    ])

    let streamBytes = try evalValue.encodedBytes(capacity: 256)
    let fromStream = try JSONDecoder().decode(JsonValue.self, from: Data(streamBytes))
    #expect(fromStream == expected)

    let fromCodable = try JSONDecoder().decode(JsonValue.self, from: try JSONEncoder().encode(evalValue))
    #expect(fromCodable == expected)

    #expect(evalValue.jsonValue == expected)

    for nonFinite in [Double.nan, Double.infinity, -Double.infinity] {
        let bad = EvalValue(value: .double(nonFinite))
        #expect(throws: EncodingError.self) {
            _ = try bad.encodedBytes(capacity: 64)
        }
        #expect(throws: EncodingError.self) {
            _ = try JSONEncoder().encode(bad)
        }
    }
}

@Test func evalDataAndExtValueEncodeDeepNestingIteratively() throws {
    let finished = DispatchSemaphore(value: 0)
    nonisolated(unsafe) var evalPrefix = ""
    nonisolated(unsafe) var extNonNull = false
    nonisolated(unsafe) var evalNonNull = false
    nonisolated(unsafe) var threadError: (any Error)?
    let thread = Thread {
        do {
            var evalNested: EvalData = .int(1)
            var extNested: ExtValue = .int(1)
            for _ in 0..<2000 {
                evalNested = .array([evalNested])
                extNested = .array([extNested])
            }
            let evalBytes = try EvalValue(value: evalNested).encodedBytes(capacity: 4096)
            evalPrefix = String(decoding: evalBytes.prefix(16), as: UTF8.self)
            if case .array = evalNested.jsonValue { evalNonNull = true }
            if case .array = extNested.jsonValue { extNonNull = true }
        } catch {
            threadError = error
        }
        finished.signal()
    }
    thread.stackSize = 8 * 1024 * 1024
    thread.start()
    finished.wait()
    if let threadError { throw threadError }
    #expect(evalPrefix.hasPrefix(#"{"value":[[["#))
    #expect(evalNonNull)
    #expect(extNonNull)
}
