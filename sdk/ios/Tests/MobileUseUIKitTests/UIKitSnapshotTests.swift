#if DEBUG && os(iOS) && targetEnvironment(simulator)
import MobileUseCore
import MobileUseProtocol
@testable import MobileUseUIKit
import Testing
import UIKit

private final class Item: NSObject {
    let child: Item?

    init(child: Item? = nil) {
        self.child = child
    }
}

private final class Panel: UIView {
    let item = Item(child: Item())
    let label = UILabel()
}

@MainActor
private final class PanelAdapter: NodeAdapter {
    func describe(_ target: Panel, into builder: NodeMetadataBuilder) {
        builder.text = "Panel"
        builder.putExt("count", 2)
    }

    func children(of target: Panel) -> [AnyObject] {
        [target.item, target.label]
    }
}

@MainActor
private final class ItemAdapter: NodeAdapter {
    func describe(_ target: Item, into builder: NodeMetadataBuilder) {
        builder.text = "Item"
        builder.label = "Item"
    }

    func children(of target: Item) -> [AnyObject] {
        target.child.map { [$0] } ?? []
    }
}

@Test @MainActor
func adaptersPreserveNativeFieldsAndMergeVirtualChildrenInOrder() throws {
    let panel = Panel(frame: CGRect(x: 8, y: 4, width: 90, height: 40))
    panel.accessibilityLabel = "Panel"
    panel.accessibilityIdentifier = "id"
    panel.accessibilityHint = "native"
    panel.label.text = "direct"
    let registry = NodeRegistry()
    registry.beginSnapshot()
    let adapters = NodeAdapterRunner(adapters: [PanelAdapter(), ItemAdapter()])
    let ctx = SnapshotContext(registry: registry, includeHidden: true, adapters: adapters)
    let reader = SnapshotReader(screen: .main, ctx: ctx, providers: [])
    let screen = UIScreen.main.bounds
    let traversal = reader.makeTraversal(screenRect: screen, clipRect: screen)
    let result = try reader.visit(panel, source: "original", traversal: traversal, parent: .root, mounts: nil)
    let root = try #require(result)
    #expect(root.text == "Panel")
    #expect(root.label == nil)
    #expect(root.hint == "native")
    #expect(root.testId == "id")
    #expect(root.source == "original")
    #expect(root.ext?["count"] == .int(2))
    let children = try #require(root.children)
    #expect(children.map(\.origin) == ["adapter", "uikit"])
    #expect(children.map(\.text) == ["Item", "direct"])
    let virtual = try #require(children.first)
    #expect(virtual.label == nil)
    #expect(virtual.bounds == root.bounds)
    let leaf = try #require(virtual.children?.first)
    #expect(leaf.label == nil)
    #expect(leaf.children == nil)
    #expect(leaf.source == "adapter:ItemAdapter")
    let handle = try #require(registry.resolve(leaf.id) as? any NodeHandle)
    #expect(handle.target === panel.item.child)
    #expect(handle.evalTarget === panel.item.child)
}
#endif
