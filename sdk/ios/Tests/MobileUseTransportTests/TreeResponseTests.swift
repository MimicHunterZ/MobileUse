#if DEBUG && os(macOS)
import Foundation
import MobileUseCore
import MobileUseProtocol
@testable import MobileUseTransport
import Testing

@Test
func requiredLiteralAfterLeadingOptional() throws {
    for label in [nil, "a{"] {
        var writer = JsonStreamWriter(capacity: 1)
        writer.byte(0x7B)
        try writer.optional(#""label":"#, label) { field, writer in writer.string(field) }
        writer.key(#""kind":"示例""#)
        writer.raw(#","count":"#)
        writer.int(0)
        writer.byte(0x7D)
        let expected = label == nil ? #"{"kind":"示例","count":0}"# : #"{"label":"a{","kind":"示例","count":0}"#
        #expect(String(decoding: writer.bytes, as: UTF8.self) == expected)
    }
}

@Test
func sparseObjectSeparatorsFollowEmittedValues() throws {
    for mask in 0...7 {
        let info = IosNodeInfo(
            sceneId: mask & 1 == 0 ? nil : "{",
            stackIndex: mask & 2 == 0 ? nil : 0,
            placeholder: mask & 4 == 0 ? nil : false
        )
        var writer = JsonStreamWriter(capacity: 1)
        try GeneratedWireCodec.writeIosNodeInfo(info, to: &writer)
        let json = try GeneratedWireCodec.parseJson(Data(writer.bytes))
        #expect(json == GeneratedWireCodec.encodeIosNodeInfo(info))
        #expect(try GeneratedWireCodec.decodeIosNodeInfo(json) == info)
    }
    let params = ActionParams(drag: .init(), swipe: .init())
    var writer = JsonStreamWriter(capacity: 1)
    try GeneratedWireCodec.writeActionParams(params, to: &writer)
    #expect(String(decoding: writer.bytes, as: UTF8.self) == #"{"drag":{},"swipe":{}}"#)
}

@Test
func deepTreeResponse() throws {
    let depth = 180
    let screen = ScreenInfo(width: 393, height: 852, unit: .pt, scale: 3, rotation: 0)
    var roots: [RawNode] = []
    var pages: [PageNode] = []
    for id in (1...depth).reversed() {
        roots = [RawNode(
            id: id, className: "Example.Button", simpleName: "Button", role: "button",
            text: "\"Save\"", label: "Title", hint: "Hint", value: "Value", testId: "save",
            bounds: Rect(x: 12, y: 20, width: 90, height: 32), state: NodeState(enabled: true),
            visibility: .hidden(.init()), actions: [.click], origin: "swiftui", source: "example",
            ext: HostExtensions.build { $0.put("index", id) }, children: roots
        )]
        pages = [PageNode(id: depth + id, className: "Example.Page", simpleName: "Page", rootId: id, children: pages)]
    }
    let tree = UiGetTreeResult(screen: screen, maxLocalId: depth * 2, roots: roots, pages: pages, truncated: false)
    let data = try encodeTreeResponse(id: "a\"b", result: tree, nodeCount: depth * 2)
    let response = try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
    #expect(response["id"] as? String == "a\"b")
    let result = try #require(response["result"] as? [String: Any])
    #expect(result["maxLocalId"] as? Int == depth * 2)
    #expect(result["truncated"] as? Bool == false)
    var nodes = try #require(result["roots"] as? [[String: Any]])
    var controllers = try #require(result["pages"] as? [[String: Any]])
    for id in 1...depth {
        var node = try #require(nodes.first)
        var page = try #require(controllers.first)
        nodes = try #require(node.removeValue(forKey: "children") as? [[String: Any]])
        controllers = try #require(page.removeValue(forKey: "children") as? [[String: Any]])
        let view = try GeneratedWireCodec.decodeRawNode(
            try GeneratedWireCodec.parseJson(try JSONSerialization.data(withJSONObject: node))
        )
        let controller = try GeneratedWireCodec.decodePageNode(
            try GeneratedWireCodec.parseJson(try JSONSerialization.data(withJSONObject: page))
        )
        #expect(view.id == id && controller.rootId == id && controller.id == depth + id)
        #expect(view.text == "\"Save\"" && view.actions == [.click] && view.ext?["index"] == .int(Int64(id)))
    }
    #expect(nodes.isEmpty && controllers.isEmpty)
}

@Test
func fullFieldsRoundTripMatchesWireCodec() throws {
    let screen = ScreenInfo(
        width: 393,
        height: 852,
        unit: .pt,
        scale: 3.5,
        rotation: 90,
        windowOrigin: Point(x: -12.5, y: 0),
        hasWindowFocus: true
    )
    let hiddenNode = RawNode(
        id: 1,
        className: "Example.Hidden",
        simpleName: "Hidden",
        bounds: Rect(x: 0, y: 0, width: 10, height: 10),
        state: NodeState(enabled: false, checked: true, selected: false, focused: true, scrollable: false),
        visibility: .hidden(.init()),
        actions: [],
        origin: "uikit"
    )
    let offscreenNode = RawNode(
        id: 2,
        className: "Example.Offscreen",
        simpleName: "Offscreen",
        role: "text",
        text: "line1\nline2\t\"quoted\"\\slash",
        label: "Label",
        hint: "Hint",
        value: "Val",
        testId: "tid-2",
        bounds: Rect(x: 1.25, y: 2.5, width: 100, height: 44.5),
        state: NodeState(enabled: true, checked: false, selected: true, focused: false, scrollable: true),
        visibility: .offscreen(.init(direction: .below)),
        actions: [.click, .longClick, .scroll],
        origin: "swiftui",
        source: "ExampleApp",
        ios: IosNodeInfo(geometry: "layout", allowsHitTesting: false),
        touch: TouchGeometry(blockerIds: [3]),
        gesture: GestureBinding(priority: .default, mask: 3, tree: .sequence(.init(children: [
            .longPress(.init(seconds: 0.3, maximumDistance: 8)), .drag(.init(minimumDistance: 4)),
        ]))),
        actionParams: ActionParams(drag: DragActionParams(axis: .horizontal)),
        ext: HostExtensions.build {
            $0.put("touch", "host")
            $0.putNull("nullVal")
            $0.put("boolVal", true)
            $0.put("intVal", -42)
            $0.put("doubleVal", 3.14)
            $0.put("strVal", "hi")
            $0.putArray("arrVal", [.int(1), .string("a")])
            $0.putObject("objVal") { $0.put("nested", false) }
        },
        children: [hiddenNode]
    )
    let blockedNode = RawNode(
        id: 3,
        className: "Example.Blocked",
        simpleName: "Blocked",
        bounds: Rect(x: 10, y: 20, width: 30, height: 40),
        state: NodeState(enabled: true),
        visibility: .blocked(.init(byId: 99, byName: "Overlay", inferred: true)),
        actions: [.setText],
        origin: "uikit",
        children: [offscreenNode]
    )
    let page = PageNode(
        id: 100,
        className: "Example.RootController",
        simpleName: "RootController",
        rootId: 3,
        children: [
            PageNode(id: 101, className: "Example.ChildController", simpleName: "ChildController", rootId: 2),
        ]
    )
    let tree = UiGetTreeResult(
        screen: screen,
        maxLocalId: 101,
        roots: [blockedNode],
        pages: [page],
        truncated: true
    )

    let data = try encodeTreeResponse(id: "req-1", result: tree, nodeCount: 5)
    let envelope = try GeneratedWireCodec.decodeRpcSuccessResponse(try GeneratedWireCodec.parseJson(data))
    #expect(envelope.id == "req-1")
    let decoded = try GeneratedWireCodec.decodeUiGetTreeResult(envelope.result)
    #expect(decoded == tree)
}

@Test
func edgeCasesSiblingsEmptyAndPrimitives() throws {
    let screen = ScreenInfo(
        width: 393,
        height: 852,
        unit: .pt,
        scale: 3.0,
        rotation: 0,
        windowOrigin: Point(x: -0.0, y: 0.0)
    )
    let controlChars = "\u{0000}\u{0007}\u{0008}\u{000C}\u{001F}"
    let a1 = RawNode(
        id: 11, className: "A1", simpleName: "A1", text: controlChars,
        bounds: Rect(x: -0.0, y: 0, width: 1, height: 1),
        state: NodeState(enabled: true), actions: [], origin: "uikit",
        ext: HostExtensions.build {
            $0.put("minInt", Int64.min)
            $0.put("maxInt", Int64.max)
        }
    )
    let a2 = RawNode(
        id: 12, className: "A2", simpleName: "A2",
        bounds: Rect(x: 0, y: 0, width: 1, height: 1),
        state: NodeState(enabled: true), actions: [], origin: "uikit"
    )
    let nodeA = RawNode(
        id: 1, className: "A", simpleName: "A",
        bounds: Rect(x: 0, y: 0, width: 1, height: 1),
        state: NodeState(enabled: true), actions: [], origin: "uikit",
        children: [a1, a2]
    )
    let nodeB = RawNode(
        id: 2, className: "B", simpleName: "B",
        bounds: Rect(x: 0, y: 0, width: 1, height: 1),
        state: NodeState(enabled: true), actions: [], origin: "uikit",
        children: []
    )
    let nodeC = RawNode(
        id: 3, className: "C", simpleName: "C",
        bounds: Rect(x: 0, y: 0, width: 1, height: 1),
        state: NodeState(enabled: true), actions: [], origin: "uikit"
    )
    let tree = UiGetTreeResult(screen: screen, maxLocalId: 12, roots: [nodeA, nodeB, nodeC])
    let data = try encodeTreeResponse(id: "edge-1", result: tree, nodeCount: 5)
    let envelope = try GeneratedWireCodec.decodeRpcSuccessResponse(try GeneratedWireCodec.parseJson(data))
    let decoded = try GeneratedWireCodec.decodeUiGetTreeResult(envelope.result)
    #expect(decoded == tree)

    let emptyTree = UiGetTreeResult(screen: screen, roots: [])
    let emptyData = try encodeTreeResponse(id: "empty-1", result: emptyTree, nodeCount: 0)
    let emptyEnv = try GeneratedWireCodec.decodeRpcSuccessResponse(try GeneratedWireCodec.parseJson(emptyData))
    let emptyDecoded = try GeneratedWireCodec.decodeUiGetTreeResult(emptyEnv.result)
    #expect(emptyDecoded == emptyTree)

    let nanTree = UiGetTreeResult(
        screen: ScreenInfo(width: 1, height: 1, unit: .pt, scale: .nan, rotation: 0),
        roots: []
    )
    #expect(throws: EncodingError.self) {
        _ = try encodeTreeResponse(id: "nan-1", result: nanTree, nodeCount: 0)
    }
}
#endif
