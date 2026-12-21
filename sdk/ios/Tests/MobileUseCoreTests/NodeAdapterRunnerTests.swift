#if DEBUG && os(macOS)
import Foundation
import MobileUseCore
import MobileUseProtocol
import Testing

@objc private protocol TaggableTarget: AnyObject {}

private class BaseWidget: NSObject, TaggableTarget {
    let title: String

    init(_ title: String) {
        self.title = title
    }
}

private final class SubWidget: BaseWidget {}

private final class GrandChildWidget: BaseWidget {}

private final class ProtocolOnlyWidget: NSObject, TaggableTarget {}

private class PureSwiftBase {
    let name: String

    init(_ name: String) {
        self.name = name
    }
}

private final class PureSwiftSub: PureSwiftBase {}

@MainActor
private final class BaseWidgetAdapter: NodeAdapter {
    func describe(_ target: BaseWidget, into builder: NodeMetadataBuilder) {
        builder.role = "base"
        builder.text = target.title
        builder.putExt("tier", "base")
    }

    func children(of target: BaseWidget) -> [AnyObject] {
        [NSString(string: "base-child")]
    }
}

@MainActor
private final class SubWidgetAdapter: NodeAdapter {
    func describe(_ target: SubWidget, into builder: NodeMetadataBuilder) {
        builder.role = "sub"
        builder.text = target.title
        builder.putExt("tier", "sub")
    }

    func children(of target: SubWidget) -> [AnyObject] {
        [NSString(string: "sub-child")]
    }
}

@MainActor
private final class TaggableAdapter: NodeAdapter {
    func describe(_ target: TaggableTarget, into builder: NodeMetadataBuilder) {
        builder.role = "taggable"
    }
}

@MainActor
private final class PureSwiftBaseAdapter: NodeAdapter {
    func describe(_ target: PureSwiftBase, into builder: NodeMetadataBuilder) {
        builder.role = "swift-base"
        builder.text = target.name
    }
}

@MainActor
private final class CardAdapter: NodeAdapter {
    func describe(_ target: BaseWidget, into builder: NodeMetadataBuilder) {
        builder.role = "card"
        builder.text = target.title
        builder.label = target.title
        builder.hint = "tap"
        builder.value = "active"
        builder.testId = "card-1"
        builder
            .putExt("name", target.title)
            .putExt("enabled", true)
            .putExt("rank", 3)
            .putExt("timestamp", Int64(9_007_199_254_740_991))
            .putExt("score", 4.5)
            .putExtNull("note")
            .putExtArray("tags", [.string("a"), .int(2)])
            .putExtObject("meta") { $0.put("nested", true) }
    }
}

@Test
@MainActor
func resolvesMostSpecificAdapterAcrossClassSuperclassAndProtocol() throws {
    let runner = NodeAdapterRunner(adapters: [
        TaggableAdapter(),
        BaseWidgetAdapter(),
        SubWidgetAdapter(),
        PureSwiftBaseAdapter(),
    ])

    let sub = SubWidget("vip")
    let exactMeta = try #require(runner.describe(sub))
    #expect(exactMeta.role == "sub")
    #expect(exactMeta.ext?["tier"] == .string("sub"))
    #expect((runner.children(of: sub).first as? String) == "sub-child")

    let inheritedMeta = try #require(runner.describe(GrandChildWidget("grand")))
    #expect(inheritedMeta.role == "base")
    #expect(inheritedMeta.ext?["tier"] == .string("base"))

    let swiftInherited = try #require(runner.describe(PureSwiftSub("pure")))
    #expect(swiftInherited.role == "swift-base")
    #expect(swiftInherited.text == "pure")

    let protoTarget = ProtocolOnlyWidget()
    let protoMeta = try #require(runner.describe(protoTarget))
    #expect(protoMeta.role == "taggable")
    #expect(protoMeta.ext == nil)
    #expect(runner.children(of: protoTarget).isEmpty)

    let unmatched = NSObject()
    #expect(runner.describe(unmatched) == nil)
    #expect(runner.children(of: unmatched).isEmpty)
}

@Test
@MainActor
func buildsTypedHostExtensionsAndDeduplicatesLabelMatchingText() throws {
    let runner = NodeAdapterRunner(adapters: [CardAdapter()])
    let resolved = try #require(runner.describe(BaseWidget("Hello")))
    #expect(resolved.role == "card")
    #expect(resolved.text == "Hello")
    #expect(resolved.label == nil)
    #expect(resolved.hint == "tap")
    #expect(resolved.value == "active")
    #expect(resolved.testId == "card-1")
    #expect(resolved.source == "adapter:CardAdapter")

    let expectedExt = HostExtensions.build {
        $0.put("name", "Hello")
        $0.put("enabled", true)
        $0.put("rank", 3)
        $0.put("timestamp", Int64(9_007_199_254_740_991))
        $0.put("score", 4.5)
        $0.putNull("note")
        $0.putArray("tags", [.string("a"), .int(2)])
        $0.putObject("meta") { $0.put("nested", true) }
    }
    #expect(resolved.ext == expectedExt)
}

@Test
@MainActor
func customNodeProviderCanUseSnapshotContextAdaptersOrDirectHostExtensions() throws {
    let ctx = SnapshotContext(
        registry: NodeRegistry(),
        includeHidden: true,
        adapters: NodeAdapterRunner(adapters: [BaseWidgetAdapter()])
    )

    let viaAdapter = try #require(ctx.adapters.describe(BaseWidget("A")))
    let directExt = HostExtensions.build { $0.put("canvasLayer", 2) }
    var node = RawNode(
        id: 1,
        className: "Custom",
        simpleName: "Custom",
        role: viaAdapter.role,
        text: viaAdapter.text,
        bounds: Rect(x: 0, y: 0, width: 10, height: 10),
        state: NodeState(enabled: true),
        actions: [],
        origin: "custom-canvas",
        source: viaAdapter.source,
        ext: viaAdapter.ext
    )
    #expect(node.ext?["tier"] == .string("base"))
    node.ext = directExt
    #expect(node.ext?["canvasLayer"] == .int(2))
}
#endif
