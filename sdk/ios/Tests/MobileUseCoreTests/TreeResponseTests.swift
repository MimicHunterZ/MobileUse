#if DEBUG && os(macOS)
import Foundation
import MobileUseCore
import MobileUseProtocol
import Testing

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
            ext: ["index": .int(Int64(id))], children: roots
        )]
        pages = [PageNode(id: depth + id, className: "Example.Page", simpleName: "Page", rootId: id, children: pages)]
    }
    let tree = UiGetTreeResult(screen: screen, maxLocalId: depth * 2, roots: roots, pages: pages, truncated: false)
    let data = try encodeTreeResponse(id: "a\"b", result: tree)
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
        let view = try JSONDecoder().decode(RawNode.self, from: JSONSerialization.data(withJSONObject: node))
        let controller = try JSONDecoder().decode(PageNode.self, from: JSONSerialization.data(withJSONObject: page))
        #expect(view.id == id && controller.rootId == id && controller.id == depth + id)
        #expect(view.text == "\"Save\"" && view.actions == [.click] && view.ext?["index"] == .int(Int64(id)))
    }
    #expect(nodes.isEmpty && controllers.isEmpty)
}
#endif
