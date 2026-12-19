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

private func payload(_ nodes: [[String: Any]], _ sources: FlutterSourceTable) throws -> Data {
    let table = try JSONSerialization.jsonObject(with: JSONEncoder().encode(sources))
    return try JSONSerialization.data(withJSONObject: ["nodes": nodes, "sources": table])
}

private let disabled = FlutterSourceTable(files: [], sites: [], byNode: [])

@Test func locatesSelfAndOnlyLocalAncestorsAcrossRepeatedSites() throws {
    let nodes = try (1...4).map { try row($0, parent: $0 == 1 ? nil : $0 - 1) }
    let table = FlutterSourceTable(files: ["app.dart", "framework.dart"], sites: [
        .init(fileIndex: 0, line: 15, column: 8, call: "Card", local: true),
        .init(fileIndex: 1, line: 20, column: 9, call: "InkWell", local: false)
    ], byNode: [1, 1, 2, 2])
    let snapshot = try FlutterSnapshotDecoder.decode(from: payload(nodes, table), includeHidden: true)
    #expect(try snapshot.sources.locate(4) == .flutter(.init(calls: [
        .init(file: "framework.dart", line: 20, column: 9, call: "InkWell", local: false, depth: 0),
        .init(file: "app.dart", line: 15, column: 8, call: "Card", local: true, depth: 2),
        .init(file: "app.dart", line: 15, column: 8, call: "Card", local: true, depth: 3)
    ])))
    let off = try FlutterSnapshotDecoder.decode(from: payload(nodes, disabled), includeHidden: true)
    #expect(try off.sources.locate(4) == .unavailable(.init(reason: "Flutter widget creation tracking is disabled")))
    for ids in [[1], [1, 2, 3, 4], [1, -1, 0, 0]] {
        let bad = FlutterSourceTable(files: table.files, sites: table.sites, byNode: ids)
        #expect(throws: CaptureError.self) {
            try FlutterSnapshotDecoder.decode(from: payload(nodes, bad), includeHidden: true)
        }
    }
}

@Test func restoresSiblingOrderAndOmitsHiddenSubtrees() throws {
    var hidden = try row(2, parent: 1)
    hidden["visibility"] = ["kind": "hidden"]
    let rows = try [row(1, parent: nil), hidden, row(3, parent: 2), row(4, parent: 1)]
    let data = try payload(rows, disabled)
    let full = try FlutterSnapshotDecoder.decode(from: data, includeHidden: true).roots
    #expect(full.map(\.id) == [1])
    #expect(full.first?.children?.map(\.id) == [2, 4])
    #expect(full.first?.children?.first?.children?.map(\.id) == [3])
    let visible = try FlutterSnapshotDecoder.decode(from: data, includeHidden: false).roots
    #expect(visible.first?.children?.map(\.id) == [4])
}

@Test func rejectsDuplicateIdsAndMissingParents() throws {
    let root = try row(1, parent: nil)
    for rows in try [[root, root], [root, row(3, parent: 2)]] {
        let data = try payload(rows, disabled)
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
        let encoded = try payload([row], disabled)
        #expect(throws: CaptureError.self, "\(fields)") {
            try FlutterSnapshotDecoder.decode(from: encoded, includeHidden: true)
        }
    }
}
#endif
