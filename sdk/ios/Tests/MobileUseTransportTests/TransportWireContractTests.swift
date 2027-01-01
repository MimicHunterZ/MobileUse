#if DEBUG && os(macOS)
import Foundation
import MobileUseCore
import MobileUseProtocol
@testable import MobileUseTransport
import Testing

@Test func roundTripsDistinctRpcMessageKinds() throws {
    let messages: [RpcMessage] = [
        .request(RpcRequest(id: "1", method: ProtocolMethods.uiGetTree, params: nil, timeoutMs: nil)),
        .successResponse(RpcSuccessResponse(id: "1", result: .null)),
        .errorResponse(RpcErrorResponse(id: "1", error: RpcError(code: .notFound, message: "missing", data: nil))),
        .cancel(RpcCancel(id: "1")),
        .event(RpcEvent(method: ProtocolMethods.ping, params: nil)),
    ]
    for message in messages {
        let data = try GeneratedWireCodec.encodeMessage(message)
        let decoded = try GeneratedWireCodec.decodeMessage(data)
        #expect(decoded == message)
    }
}

@Test func encodesAndDecodesTypedActionParamsThroughWireCodec() throws {
    #expect(GeneratedWireCodec.encodeActionParams(ActionParams()) == .object([:]))
    let params = ActionParams(
        longClick: LongClickActionParams(minimumDurationMs: 500),
        drag: DragActionParams(axis: .horizontal, minimumDistance: 24),
        longPressDrag: LongPressDragActionParams(minimumDurationMs: 350, minimumDistance: 36),
        swipe: SwipeActionParams(direction: .left)
    )
    let encoded = try GeneratedWireCodec.stringifyJson(GeneratedWireCodec.encodeActionParams(params), capacity: 256)
    let decoded = try GeneratedWireCodec.decodeActionParams(try GeneratedWireCodec.parseJson(encoded))
    #expect(decoded == params)
}

@Test func roundTripsGeneratedProtocolTypesThroughWireCodec() throws {
    let handle = EvalHandle(handle: "obj_0123456789abcdef0123456789abcdef", type: "Demo.Item")
    #expect(try GeneratedWireCodec.decodeEvalHandle(GeneratedWireCodec.encodeEvalHandle(handle)) == handle)

    let summary = EvalValueSummary(type: "Demo.State", description: "State(count: 2)")
    #expect(try GeneratedWireCodec.decodeEvalValueSummary(GeneratedWireCodec.encodeEvalValueSummary(summary)) == summary)

    let hitPath = HitPath(
        clip: Rect(x: 1, y: 2, width: 30, height: 40),
        evenOdd: true,
        elements: [.m(HitPathM(coords: [1, 2])), .z(HitPathZ(coords: []))]
    )
    #expect(try GeneratedWireCodec.decodeHitPath(GeneratedWireCodec.encodeHitPath(hitPath)) == hitPath)

    let touch = TouchGeometry(clip: Rect(x: 0, y: 0, width: 10, height: 20), clipsChildren: true)
    #expect(try GeneratedWireCodec.decodeTouchGeometry(GeneratedWireCodec.encodeTouchGeometry(touch)) == touch)

    let window = TouchWindow(displayId: 0, touchable: true)
    #expect(try GeneratedWireCodec.decodeTouchWindow(GeneratedWireCodec.encodeTouchWindow(window)) == window)
}

@Test func hostExtensionsOnlySerializesInsideExtAndRejectsNonFiniteDouble() throws {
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

    let encoded = try GeneratedWireCodec.stringifyJson(GeneratedWireCodec.encodeRawNode(node), capacity: 256)
    let jsonObj = try #require(JSONSerialization.jsonObject(with: encoded) as? [String: Any])
    #expect(jsonObj["id"] as? Int == 7)
    #expect(jsonObj["origin"] as? String == "uikit")
    let extObj = try #require(jsonObj["ext"] as? [String: Any])
    #expect(extObj["id"] as? String == "host-id")
    #expect(extObj["origin"] as? String == "custom")
    #expect(try GeneratedWireCodec.decodeRawNode(try GeneratedWireCodec.parseJson(encoded)) == node)

    let tree = UiGetTreeResult(
        screen: ScreenInfo(width: 393, height: 852, unit: .pt, scale: 3, rotation: 0),
        roots: [node]
    )
    let streamData = try GeneratedWireCodec.encodeRpcSuccessResponse(id: "req-ext", capacity: 65536, result: tree)
    let envelope = try GeneratedWireCodec.decodeRpcSuccessResponse(try GeneratedWireCodec.parseJson(streamData))
    let streamedTree = try GeneratedWireCodec.decodeUiGetTreeResult(envelope.result)
    #expect(streamedTree == tree)

    for nonFinite in [Double.nan, Double.infinity, -Double.infinity] {
        let badExt = HostExtensions.build { $0.put("bad", nonFinite) }
        #expect(throws: EncodingError.self) {
            _ = try GeneratedWireCodec.stringifyJson(GeneratedWireCodec.encodeHostExtensions(badExt), capacity: 256)
        }
        let badNode = RawNode(
            id: 1, className: "Bad", simpleName: "Bad",
            bounds: Rect(x: 0, y: 0, width: 1, height: 1),
            state: NodeState(enabled: true), actions: [], origin: "uikit",
            ext: badExt
        )
        #expect(throws: EncodingError.self) {
            _ = try GeneratedWireCodec.encodeRpcSuccessResponse(
                id: "bad-ext",
                capacity: 65536,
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
    ]), handles: [handle.handle])

    let expected: JsonValue = .object([
        "handles": .array([.string("obj_0123456789abcdef0123456789abcdef")]),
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

    let streamBytes = try GeneratedWireCodec.encodeEvalValueBytes(evalValue, capacity: 256)
    let fromStream = try GeneratedWireCodec.parseJson(Data(streamBytes))
    #expect(fromStream == expected)

    let fromWire = GeneratedWireCodec.encodeEvalValue(evalValue)
    #expect(fromWire == expected)

    for nonFinite in [Double.nan, Double.infinity, -Double.infinity] {
        let bad = EvalValue(value: .double(nonFinite), handles: [])
        #expect(throws: EncodingError.self) {
            _ = try GeneratedWireCodec.encodeEvalValueBytes(bad, capacity: 64)
        }
        #expect(throws: EncodingError.self) {
            _ = try GeneratedWireCodec.stringifyJson(GeneratedWireCodec.encodeEvalValue(bad), capacity: 64)
        }
    }
}

@Test func dynamicValuesKeepSiblingOrderAndEmptyContainers() throws {
    let source = #"[{"a":[null,[],{},false],"b":{}},[],{},-9223372036854775808,9223372036854775807,0,2.25,"a\nb"]"#
    let json = try GeneratedWireCodec.parseJson(Data(source.utf8))
    let ext = try GeneratedWireCodec.decodeExtValue(json)
    let eval = try GeneratedWireCodec.decodeEvalData(json)
    #expect(GeneratedWireCodec.encodeExtValue(ext) == json)
    #expect(GeneratedWireCodec.encodeEvalData(eval) == json)
    var writer = JsonStreamWriter(capacity: 0)
    try GeneratedWireCodec.writeExtValue(ext, to: &writer)
    #expect(try GeneratedWireCodec.parseJson(Data(writer.bytes)) == json)
    writer = JsonStreamWriter(capacity: 0)
    try GeneratedWireCodec.writeEvalData(eval, to: &writer)
    #expect(try GeneratedWireCodec.parseJson(Data(writer.bytes)) == json)
    let bytes = try GeneratedWireCodec.stringifyJson(json, capacity: 0)
    #expect(try GeneratedWireCodec.parseJson(bytes) == json)
    #expect(String(decoding: bytes, as: UTF8.self).contains("-9223372036854775808,9223372036854775807,0,2.25"))
    #expect(throws: ProtocolDecodeError("Non-finite ExtValue.double")) {
        _ = try GeneratedWireCodec.decodeExtValue(.array([.double(.nan)]))
    }
    #expect(throws: ProtocolDecodeError("Non-finite EvalData.double")) {
        _ = try GeneratedWireCodec.decodeEvalData(.object(["bad": .double(.infinity)]))
    }
}

@Test func wideContainersResumeAtTheNextSiblingAfterNestedValues() throws {
    let fields = Dictionary(uniqueKeysWithValues: (0..<4096).map { i in
        ("k\(i)", JsonValue.array([.int(Int64(i)), .array([]), .object([:])]))
    })
    let expected = fields.keys.map { key in
        #""\#(key)":[\#(key.dropFirst()),[],{}]"#
    }.joined(separator: ",")
    let data = try GeneratedWireCodec.stringifyJson(.array([.object(fields), .null]), capacity: 0)
    #expect(String(decoding: data, as: UTF8.self) == "[{\(expected)},null]")
}

@Test func alternatingArraysAndObjectsKeepAllDelimitersAndEscapedKeys() throws {
    var value = JsonValue.double(-0.0)
    var expected = "0"
    for _ in 0..<300 {
        value = .array([.string("中\n"), .object(["\"\\": value]), .object([:]), .array([])])
        expected = #"["中\n",{"\"\\":\#(expected)},{},[]]"#
    }
    let bytes = Array(expected.utf8)
    #expect(try GeneratedWireCodec.stringifyJson(value, capacity: 0) == Data(bytes))

    let ext = try GeneratedWireCodec.decodeExtValue(value)
    var extWriter = JsonStreamWriter(capacity: 0)
    try GeneratedWireCodec.writeExtValue(ext, to: &extWriter)
    #expect(extWriter.bytes == bytes)
    #expect(try GeneratedWireCodec.stringifyJson(GeneratedWireCodec.encodeExtValue(ext), capacity: 0) == Data(bytes))

    let eval = try GeneratedWireCodec.decodeEvalData(value)
    var evalWriter = JsonStreamWriter(capacity: 0)
    try GeneratedWireCodec.writeEvalData(eval, to: &evalWriter)
    #expect(evalWriter.bytes == bytes)
    #expect(try GeneratedWireCodec.stringifyJson(GeneratedWireCodec.encodeEvalData(eval), capacity: 0) == Data(bytes))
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
            let evalBytes = try GeneratedWireCodec.encodeEvalValueBytes(
                EvalValue(value: evalNested, handles: []),
                capacity: 4096
            )
            evalPrefix = String(decoding: evalBytes.prefix(16), as: UTF8.self)
            if case .array = GeneratedWireCodec.encodeEvalData(evalNested) { evalNonNull = true }
            if case .array = GeneratedWireCodec.encodeExtValue(extNested) { extNonNull = true }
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

@Test func enumDecodingKeepsWireValuesAndReportsTheDeclaredType() throws {
    for code in ErrorCode.allCases {
        #expect(try GeneratedWireCodec.decodeErrorCode(.string(code.rawValue)) == code)
    }
    #expect(throws: ProtocolDecodeError("Unknown ErrorCode: invalidArgs")) {
        _ = try GeneratedWireCodec.decodeErrorCode(.string("invalidArgs"))
    }
    #expect(throws: ProtocolDecodeError("Expected string for ScreenUnit")) {
        _ = try GeneratedWireCodec.decodeScreenUnit(.int(1))
    }
}

@Test func strictVariantsCheckKeysBeforeReadingTheRequiredLiteral() throws {
    let invalid = [
        (#"{"kind":"node","unexpected":true}"#, "Unexpected field in EvalUnbound"),
        ("{}", "Missing required field 'kind' in EvalUnbound"),
        (#"{"kind":null}"#, "Expected string for EvalUnbound.kind"),
        (#"{"kind":"node"}"#, "Expected EvalUnbound.kind == 'unbound', got 'node'"),
    ]
    for (source, reason) in invalid {
        let value = try GeneratedWireCodec.parseJson(Data(source.utf8))
        #expect(throws: ProtocolDecodeError(reason)) {
            _ = try GeneratedWireCodec.decodeEvalUnbound(value)
        }
    }
    let valid = try GeneratedWireCodec.parseJson(Data(#"{"kind":"unbound"}"#.utf8))
    #expect(try GeneratedWireCodec.decodeEvalUnbound(valid) == EvalUnbound())
}

@Test func rejectsUnknownKeysAndInvalidTypesInStrictPayloads() {
    #expect(throws: ProtocolDecodeError.self) {
        _ = try GeneratedWireCodec.decodeUiGetTreeParams(.object(["unknownKey": .bool(true)]))
    }
    #expect(throws: ProtocolDecodeError.self) {
        _ = try GeneratedWireCodec.decodeUiGetTreeParams(.object(["includeHidden": .null]))
    }
    #expect(throws: ProtocolDecodeError.self) {
        _ = try GeneratedWireCodec.decodeUiLocateParams(.object(["localId": .int(1), "extra": .bool(false)]))
    }
    #expect(throws: ProtocolDecodeError.self) {
        _ = try GeneratedWireCodec.decodeIosEvalResolveParams(
            .object(["target": .object(["kind": .string("unbound"), "extra": .int(1)])])
        )
    }
}

@Test func roundTripsAndDispatchesInputEditPayloadsAndDescriptors() throws {
    let typeParams = InputTypeParams(text: "中A🙂")
    #expect(try GeneratedWireCodec.decodeInputTypeParams(GeneratedWireCodec.encodeInputTypeParams(typeParams)) == typeParams)

    let fillParams = InputFillParams(text: "")
    #expect(try GeneratedWireCodec.decodeInputFillParams(GeneratedWireCodec.encodeInputFillParams(fillParams)) == fillParams)

    let actionParams = InputPerformEditorActionParams()
    #expect(try GeneratedWireCodec.decodeInputPerformEditorActionParams(
        GeneratedWireCodec.encodeInputPerformEditorActionParams(actionParams)
    ) == actionParams)

    let editResult = InputEditResult()
    let encodedResult = GeneratedWireCodec.encodeInputEditResult(editResult)
    #expect(encodedResult == .object(["delivery": .string("sent")]))
    #expect(try GeneratedWireCodec.decodeInputEditResult(encodedResult) == editResult)

    for failure in InputEditFailure.allCases {
        let errorData = InputEditErrorData(delivery: failure)
        let encoded = GeneratedWireCodec.encodeInputEditErrorData(errorData)
        #expect(encoded == .object(["delivery": .string(failure.rawValue)]))
        #expect(try GeneratedWireCodec.decodeInputEditErrorData(encoded) == errorData)
    }

    #expect(throws: ProtocolDecodeError.self) {
        _ = try GeneratedWireCodec.decodeInputTypeParams(.object([:]))
    }
    #expect(throws: ProtocolDecodeError.self) {
        _ = try GeneratedWireCodec.decodeInputTypeParams(.object(["text": .int(1)]))
    }
    #expect(throws: ProtocolDecodeError.self) {
        _ = try GeneratedWireCodec.decodeInputFillParams(.object(["text": .string("a"), "extra": .bool(true)]))
    }
    #expect(throws: ProtocolDecodeError.self) {
        _ = try GeneratedWireCodec.decodeInputPerformEditorActionParams(.object(["extra": .bool(true)]))
    }
    #expect(throws: ProtocolDecodeError.self) {
        _ = try GeneratedWireCodec.decodeInputEditResult(.object(["delivery": .string("not_sent")]))
    }
    #expect(throws: ProtocolDecodeError.self) {
        _ = try GeneratedWireCodec.decodeInputEditErrorData(.object(["delivery": .string("sent")]))
    }

    let withoutInput = GeneratedDispatcher.descriptors(
        hasUiService: true,
        hasFlutterEvalService: false,
        hasInputService: false
    )
    #expect(!withoutInput.contains { $0.name == ProtocolMethods.inputModule })

    let withInput = GeneratedDispatcher.descriptors(
        hasUiService: false,
        hasFlutterEvalService: false,
        hasInputService: true
    )
    #expect(withInput.contains(ModuleDescriptor(
        name: ProtocolMethods.inputModule,
        version: 1,
        methods: [
            ProtocolMethods.inputTypeMethod,
            ProtocolMethods.inputFillMethod,
            ProtocolMethods.inputPerformEditorActionMethod,
        ]
    )))

    struct StubHandler: GeneratedRpcHandler {
        typealias Deferred = String

        func handleUiGetTree(id _: String, params _: UiGetTreeParams) throws -> String {
            "ui.getTree"
        }
        func handleUiLocate(id _: String, params _: UiLocateParams) throws -> GeneratedRpcOutcome<UiLocateResult, String> {
            .deferred("ui.locate")
        }
        func handleRuntimeResolve(id _: String, params _: IosEvalResolveParams) throws -> GeneratedRpcOutcome<IosEvalResolveResult, String> {
            .deferred("runtime.resolve")
        }
        func handleRuntimeExecute(id _: String, params _: IosEvalExecuteParams) throws -> GeneratedRpcOutcome<EvalValue, String> {
            .deferred("runtime.execute")
        }
        func handleRuntimeRelease(id _: String, params _: EvalReleaseParams) throws -> GeneratedRpcOutcome<EvalReleaseResult, String> {
            .deferred("runtime.release")
        }
        func handleRuntimeFlutterResolve(id _: String, params _: FlutterEvalResolveRpcParams) throws -> GeneratedRpcOutcome<FlutterEvalResolveResult, String> {
            .deferred("runtime.flutterResolve")
        }
        func handleRuntimeFlutterRelease(id _: String, params _: EvalReleaseParams) throws -> GeneratedRpcOutcome<EvalReleaseResult, String> {
            .deferred("runtime.flutterRelease")
        }
        func handleInputType(id _: String, params: InputTypeParams) throws -> GeneratedRpcOutcome<InputEditResult, String> {
            .deferred("type:\(params.text)")
        }
        func handleInputFill(id _: String, params: InputFillParams) throws -> GeneratedRpcOutcome<InputEditResult, String> {
            .deferred("fill:\(params.text)")
        }
        func handleInputPerformEditorAction(id _: String, params _: InputPerformEditorActionParams) throws -> GeneratedRpcOutcome<InputEditResult, String> {
            .immediate(InputEditResult())
        }
    }

    let handler = StubHandler()
    let tree = try GeneratedDispatcher.dispatch(
        RpcRequest(id: "tree", method: ProtocolMethods.uiGetTree, params: nil, timeoutMs: nil),
        to: handler
    )
    if case .deferred(let tag) = tree {
        #expect(tag == "ui.getTree")
    } else {
        Issue.record("Expected deferred ui.getTree outcome")
    }
    #expect(throws: CaptureError(.invalidArgs, "Invalid tree request")) {
        _ = try GeneratedDispatcher.dispatch(
            RpcRequest(id: "bad-tree", method: ProtocolMethods.uiGetTree, params: ["extra": .null], timeoutMs: nil),
            to: handler
        )
    }

    let dispatchedType = try GeneratedDispatcher.dispatch(
        RpcRequest(id: "t1", method: ProtocolMethods.inputType, params: ["text": .string("hello")], timeoutMs: nil),
        to: handler
    )
    if case .deferred(let tag) = dispatchedType {
        #expect(tag == "type:hello")
    } else {
        Issue.record("Expected deferred input.type outcome")
    }

    let dispatchedFill = try GeneratedDispatcher.dispatch(
        RpcRequest(id: "f1", method: ProtocolMethods.inputFill, params: ["text": .string("world")], timeoutMs: nil),
        to: handler
    )
    if case .deferred(let tag) = dispatchedFill {
        #expect(tag == "fill:world")
    } else {
        Issue.record("Expected deferred input.fill outcome")
    }

    let dispatchedAction = try GeneratedDispatcher.dispatch(
        RpcRequest(id: "a1", method: ProtocolMethods.inputPerformEditorAction, params: nil, timeoutMs: nil),
        to: handler
    )
    if case .immediate(let response) = dispatchedAction {
        #expect(response == RpcSuccessResponse(id: "a1", result: .object(["delivery": .string("sent")])))
    } else {
        Issue.record("Expected immediate input.performEditorAction outcome")
    }

    #expect(throws: CaptureError(.invalidArgs, "Invalid editor request")) {
        _ = try GeneratedDispatcher.dispatch(
            RpcRequest(id: "bad", method: ProtocolMethods.inputType, params: [:], timeoutMs: nil),
            to: handler
        )
    }
}
#endif
