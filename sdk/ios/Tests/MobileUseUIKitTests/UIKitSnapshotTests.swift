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

@Test @MainActor
func deferredMountUsesOuterBlockersBeforeInnerOnes() throws {
    let occlusion = Occlusion()
    let host = UIView()
    let area = CGRect(x: 0, y: 0, width: 40, height: 20)
    func node(_ id: Int, _ children: [RawNode]? = nil) -> RawNode {
        RawNode(
            id: id, className: "Item", simpleName: "Item", bounds: Rect(area),
            state: NodeState(enabled: true), actions: [.click], origin: "swiftui", children: children
        )
    }
    let context = SnapshotContext(registry: NodeRegistry(), includeHidden: false)
    let mount = node(2)
    let outer = node(1, [mount, node(3)])
    occlusion.stack(1, branches: [
        .init(targets: [.mount(2)], conditional: false),
        .init(targets: [.target(3)], conditional: false),
    ])
    _ = occlusion.register(node(3), owner: host, rect: CGRect(x: 0, y: 0, width: 20, height: 20))
    let inner = node(4, [node(5), node(6)])
    context.setDeferredChildren([inner], for: 2)
    occlusion.stack(4, branches: [
        .init(targets: [.target(5)], conditional: false),
        .init(targets: [.target(6)], conditional: false),
    ])
    _ = occlusion.register(node(5), owner: host, rect: area)
    _ = occlusion.register(node(6), owner: host, rect: CGRect(x: 20, y: 0, width: 20, height: 20))
    let roots = context.spliceDeferredChildren(into: [outer])
    let result = try occlusion.apply(roots, windows: [], registry: context.registry)
    let target = try #require(result.first?.children?.first?.children?.first?.children?.first)
    #expect(target.occlusion?.coverage == .full)
    #expect(target.occlusion?.blockers.map(\.byId) == [3, 6])
    #expect(target.visibility == .blocked(.init(byId: 3, byName: "Item", inferred: true)))
}

@Test @MainActor
func conditionalPlaceholderIgnoresOnlyTheEmptyEditorAboveIt() throws {
    let occlusion = Occlusion()
    let host = UIView()
    let area = CGRect(x: 0, y: 0, width: 40, height: 20)
    func node(_ id: Int, text: String? = nil, focused: Bool? = nil) -> RawNode {
        RawNode(
            id: id, className: "Item", simpleName: "Item", text: text, bounds: Rect(area),
            state: NodeState(enabled: true, focused: focused), actions: [], origin: "swiftui"
        )
    }
    let label = node(2, text: "Search")
    let editor = node(3, focused: false)
    let cover = node(4, focused: false)
    var root = node(1)
    root.children = [label, editor, cover]
    occlusion.stack(1, branches: [
        .init(targets: [.target(2)], conditional: true),
        .init(targets: [.target(3)], conditional: false),
        .init(targets: [.target(4)], conditional: false),
    ])
    _ = occlusion.register(label, owner: host, rect: area)
    _ = occlusion.register(editor, owner: host, rect: area)
    _ = occlusion.register(cover, owner: host, rect: CGRect(x: 0, y: 0, width: 10, height: 20))
    let result = try occlusion.apply([root], windows: [], registry: NodeRegistry())
    let placeholder = try #require(result.first?.children?.first)
    #expect(placeholder.ios?.placeholder == true)
    #expect(placeholder.visibility == nil)
    #expect(placeholder.occlusion?.coverage == .partial)
    #expect(placeholder.occlusion?.blockers.map(\.byId) == [4])
}
#endif
