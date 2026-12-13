#if DEBUG && (os(macOS) || (os(iOS) && targetEnvironment(simulator)))
import Foundation
import MobileUseProtocol

private struct TreeMetadata: Encodable {
    let screen: ScreenInfo
    let maxLocalId: Int?
    let truncated: Bool?
}

package func encodeTreeResponse(id: String, result: UiGetTreeResult) throws -> Data {
    let encoder = JSONEncoder()
    var data = Data(#"{"id":"#.utf8)
    data.append(try encoder.encode(id))
    data.append(contentsOf: #","result":"#.utf8)
    let metadata = TreeMetadata(screen: result.screen, maxLocalId: result.maxLocalId, truncated: result.truncated)
    data.append(try encoder.encode(metadata).dropLast())

    // Codable recursion exhausts the worker stack on deeply nested SwiftUI pages.
    func appendForest<Node: Encodable>(
        _ nodes: [Node], children: KeyPath<Node, [Node]?>, shallow: (Node) -> Node
    ) throws {
        var stack = [nodes[...]]
        data.append(contentsOf: "[".utf8)
        while var siblings = stack.popLast() {
            try Task.checkCancellation()
            guard let node = siblings.first else {
                data.append(contentsOf: "]".utf8)
                if !stack.isEmpty { data.append(contentsOf: "}".utf8) }
                continue
            }
            if siblings.startIndex > 0 { data.append(contentsOf: ",".utf8) }
            siblings.removeFirst()
            stack.append(siblings)
            guard let nested = node[keyPath: children] else {
                data.append(try encoder.encode(node))
                continue
            }
            data.append(try encoder.encode(shallow(node)).dropLast())
            data.append(contentsOf: #","children":["#.utf8)
            stack.append(nested[...])
        }
    }

    data.append(contentsOf: #","roots":"#.utf8)
    try appendForest(result.roots, children: \.children) { node in
        RawNode(
            id: node.id, className: node.className, simpleName: node.simpleName, role: node.role,
            text: node.text, label: node.label, hint: node.hint, value: node.value, testId: node.testId,
            bounds: node.bounds, state: node.state, visibility: node.visibility, actions: node.actions,
            origin: node.origin, source: node.source, ext: node.ext
        )
    }
    if let pages = result.pages {
        data.append(contentsOf: #","pages":"#.utf8)
        try appendForest(pages, children: \.children) { page in
            PageNode(id: page.id, className: page.className, simpleName: page.simpleName, rootId: page.rootId)
        }
    }
    data.append(contentsOf: "}}".utf8)
    return data
}
#endif
