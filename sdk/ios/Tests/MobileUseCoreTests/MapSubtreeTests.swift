#if DEBUG && os(macOS)
import MobileUseCore
import MobileUseProtocol
import Testing

private func node(_ id: Int) -> RawNode {
    RawNode(
        id: id, className: "Widget", simpleName: "Widget",
        bounds: Rect(x: 0, y: 0, width: 1, height: 1),
        state: NodeState(enabled: true), actions: [], origin: "flutter"
    )
}

@Test
func mapSubtreePreservesMissingAndEmptyChildrenInPostorder() {
    let children = [1: [node(2), node(3)], 2: [node(4)], 3: []]
    var reads: [Int] = []
    var writes: [Int] = []
    let root = node(1).mapSubtree(childrenOf: { parent in
        reads.append(parent.id)
        return children[parent.id]
    }) { parent, rebuilt in
        writes.append(parent.id)
        return parent.replacing(id: parent.id * 10, children: .some(rebuilt))
    }
    #expect(reads == [1, 2, 4, 3])
    #expect(writes == [4, 2, 3, 1])
    #expect(root.children?.map(\.id) == [20, 30])
    #expect(root.children?.first?.children?.first?.id == 40)
    #expect(root.children?.first?.children?.first?.children == nil)
    #expect(root.children?.last?.children == [])
}

@Test
func mapSubtreeStopsOnTheFirstThrownTransform() {
    enum Failure: Error { case child }
    var visits: [Int] = []
    #expect(throws: Failure.child) {
        try node(1).mapSubtree(childrenOf: { $0.id == 1 ? [node(2), node(3)] : nil }) { parent, _ in
            visits.append(parent.id)
            if parent.id == 2 { throw Failure.child }
            return parent
        }
    }
    #expect(visits == [2])
}

@Test
func mapSubtreeFoldsDeepExternalChildrenWithoutRecursion() {
    let depth = 5000
    let root = node(1).mapSubtree(childrenOf: { $0.id < depth ? [node($0.id + 1)] : nil }) { parent, children in
        children?.first ?? parent
    }
    #expect(root.id == depth)
}
#endif
