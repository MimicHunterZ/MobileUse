import Foundation
import MobileUseProtocol
import Testing

@Test func buildsImmutableHostExtensionsAndValues() {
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
    #expect(!ext.isEmpty)
    #expect(ext["id"] == .string("host-id"))
    #expect(ext["flag"] == .bool(true))
    #expect(ext["count"] == .int(42))
    #expect(ext["big"] == .int(9_007_199_254_740_991))
    #expect(ext["ratio"] == .double(1.5))
    #expect(ext["empty"] == .null)
    #expect(ext["list"] == .array([.int(1), .string("a")]))
    #expect(ext["nested"] == .object(["inner": .bool(false)]))
}

@Test func constructsTypedDtosAndEvalDataAlgebraicVariants() {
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
    if case .object(let fields) = evalValue.value {
        #expect(fields["summaryVal"] == .summary(summary))
        #expect(fields["arrVal"] == .array([.int(1), .handle(handle)]))
    } else {
        Issue.record("Expected EvalData.object")
    }

    let node = RawNode(
        id: 7,
        className: "Demo.Widget",
        simpleName: "Widget",
        bounds: Rect(x: 0, y: 0, width: 10, height: 20),
        state: NodeState(enabled: true),
        actions: [.click],
        origin: "uikit",
        ext: HostExtensions.build { $0.put("tag", "vip") }
    )
    #expect(node.id == 7)
    #expect(node.ext?["tag"] == .string("vip"))
    #expect(ProtocolConstants.protocolVersion == 1)
    #expect(ProtocolMethods.uiGetTree == "ui.getTree")
}
