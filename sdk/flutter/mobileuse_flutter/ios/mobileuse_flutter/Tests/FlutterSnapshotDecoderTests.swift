#if DEBUG && (os(macOS) || targetEnvironment(simulator))
import Foundation
import MobileUse
import Testing

private func row(_ id: Int, parent: Int?) throws -> [String: Any] {
    let node = RawNode(
        id: id, className: "flutter.Text", simpleName: "Text",
        bounds: Rect(x: 0.25, y: 0, width: 20, height: 12),
        state: NodeState(enabled: true), actions: [], origin: "flutter"
    )
    let data = try JSONEncoder().encode(node)
    var fields = try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
    fields["parentId"] = parent
    return fields
}

@Test func restoresSiblingOrderAndOmitsHiddenSubtrees() throws {
    var hidden = try row(2, parent: 1)
    hidden["visibility"] = ["kind": "hidden"]
    let rows = try [row(1, parent: nil), hidden, row(3, parent: 2), row(4, parent: 1)]
    let data = try JSONSerialization.data(withJSONObject: rows)
    let full = try FlutterSnapshotDecoder.decode(from: data, includeHidden: true)
    #expect(full.map(\.id) == [1])
    #expect(full.first?.children?.map(\.id) == [2, 4])
    #expect(full.first?.children?.first?.children?.map(\.id) == [3])
    let visible = try FlutterSnapshotDecoder.decode(from: data, includeHidden: false)
    #expect(visible.first?.children?.map(\.id) == [4])
}

@Test func rejectsDuplicateIdsAndMissingParents() throws {
    let root = try row(1, parent: nil)
    for rows in try [[root, root], [root, row(3, parent: 2)]] {
        let data = try JSONSerialization.data(withJSONObject: rows)
        #expect(throws: CaptureError.self) {
            try FlutterSnapshotDecoder.decode(from: data, includeHidden: true)
        }
    }
}

@Test func rejectsInvalidFlutterNodeFields() throws {
    let root = try row(1, parent: nil)
    let invalidFields: [[String: Any]] = [
        ["id": 1.9], ["visibility": ["kind": "blocked", "byId": 2.5, "byName": "Overlay"]],
        ["visibility": ["kind": "offscreen", "direction": "diagonal"]],
        ["state": ["enabled": true, "focused": 1]], ["text": false], ["ext": []],
        ["ext": ["platformViewId": 1.9]], ["ext": ["platformViewId": UInt64.max]],
        ["parentId": 0.5], ["parentId": NSNull()], ["children": []], ["children": NSNull()],
    ]
    for fields in invalidFields {
        let row = root.merging(fields) { _, new in new }
        let encoded = try JSONSerialization.data(withJSONObject: [row])
        #expect(throws: CaptureError.self, "\(fields)") {
            try FlutterSnapshotDecoder.decode(from: encoded, includeHidden: true)
        }
    }
}
#endif
