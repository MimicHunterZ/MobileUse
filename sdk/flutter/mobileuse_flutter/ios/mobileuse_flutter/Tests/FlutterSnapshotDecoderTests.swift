#if DEBUG && (os(macOS) || targetEnvironment(simulator))
import Foundation
import MobileUse
import MobileUseProtocol
import Testing

private func row(_ id: Int, parent: Int?) -> [String: Any] {
    var fields: [String: Any] = [
        "id": id,
        "className": "flutter.Text",
        "simpleName": "Text",
        "bounds": ["x": 0.25, "y": 0, "width": 20, "height": 12],
        "state": ["enabled": true],
        "actions": [] as [String],
        "origin": "flutter",
        "flutter": [:] as [String: Any],
    ]
    if let parent {
        fields["parentId"] = parent
    }
    return fields
}

private func elements(_ ids: Int...) -> FlutterElementTable {
    FlutterElementTable(isolateId: "isolates/1", viewId: 0, byNode: ids, retained: [])
}

private func sourceTableJson(_ sources: FlutterSourceTable) -> [String: Any] {
    [
        "files": sources.files,
        "sites": sources.sites.map { site -> [String: Any] in
            [
                "fileIndex": site.fileIndex,
                "line": site.line,
                "column": site.column,
                "call": site.call,
                "local": site.local,
            ]
        },
        "byNode": sources.byNode,
    ]
}

private func elementTableJson(_ elements: FlutterElementTable) -> [String: Any] {
    [
        "isolateId": elements.isolateId,
        "viewId": elements.viewId,
        "byNode": elements.byNode,
        "retained": elements.retained,
    ]
}

private func payload(
    _ nodes: [[String: Any]], _ sources: FlutterSourceTable, _ elements: FlutterElementTable
) throws -> Data {
    try JSONSerialization.data(withJSONObject: [
        "nodes": nodes,
        "sources": sourceTableJson(sources),
        "elements": elementTableJson(elements),
    ])
}

private let disabled = FlutterSourceTable(files: [], sites: [], byNode: [])

@Test func locatesSelfAndOnlyLocalAncestorsAcrossRepeatedSites() throws {
    let nodes = (1...4).map { row($0, parent: $0 == 1 ? nil : $0 - 1) }
    let table = FlutterSourceTable(files: ["app.dart", "framework.dart"], sites: [
        .init(fileIndex: 0, line: 15, column: 8, call: "Card", local: true),
        .init(fileIndex: 1, line: 20, column: 9, call: "InkWell", local: false),
    ], byNode: [1, 1, 2, 2])
    let ids = elements(100, 80, 70, 60)
    let snapshot = try FlutterSnapshotDecoder.decode(from: payload(nodes, table, ids), includeHidden: true)
    #expect(try snapshot.sources.locate(4) == .flutter(.init(calls: [
        .init(file: "framework.dart", line: 20, column: 9, call: "InkWell", local: false, depth: 0),
        .init(file: "app.dart", line: 15, column: 8, call: "Card", local: true, depth: 2),
        .init(file: "app.dart", line: 15, column: 8, call: "Card", local: true, depth: 3),
    ])))
    let off = try FlutterSnapshotDecoder.decode(from: payload(nodes, disabled, ids), includeHidden: true)
    #expect(try off.sources.locate(4) == .unavailable(.init(reason: "Flutter widget creation tracking is disabled")))
    for byNode in [[1], [1, 2, 3, 4], [1, -1, 0, 0]] {
        let bad = FlutterSourceTable(files: table.files, sites: table.sites, byNode: byNode)
        #expect(throws: CaptureError.self) {
            try FlutterSnapshotDecoder.decode(from: payload(nodes, bad, ids), includeHidden: true)
        }
    }
}

@Test func restoresSiblingOrderAndOmitsHiddenSubtrees() throws {
    var hidden = row(2, parent: 1)
    hidden["visibility"] = ["kind": "hidden"]
    let rows = [row(1, parent: nil), hidden, row(3, parent: 2), row(4, parent: 1)]
    let data = try payload(rows, disabled, elements(10, 20, 30, 40))
    let full = try FlutterSnapshotDecoder.decode(from: data, includeHidden: true).roots
    #expect(full.map(\.id) == [1])
    #expect(full.first?.children?.map(\.id) == [2, 4])
    #expect(full.first?.children?.first?.children?.map(\.id) == [3])
    let visible = try FlutterSnapshotDecoder.decode(from: data, includeHidden: false)
    #expect(visible.roots.first?.children?.map(\.id) == [4])
    #expect(visible.liveKeys.count == 4)
}

@Test func elementKeysFollowReorderAndDistinguishIsolatesAndViews() throws {
    let nodes = [row(1, parent: nil), row(2, parent: 1), row(3, parent: 1)]
    func read(_ table: FlutterElementTable) throws -> FlutterSnapshot {
        try FlutterSnapshotDecoder.decode(from: payload(nodes, disabled, table), includeHidden: true)
    }
    let original = try read(elements(10, 20, 30))
    let moved = try read(.init(isolateId: "isolates/1", viewId: 0, byNode: [10, 30, 20], retained: [40]))
    let replaced = try read(elements(10, 40, 30))
    #expect(original.elementKeys[1] == moved.elementKeys[2])
    #expect(original.elementKeys[2] == moved.elementKeys[1])
    #expect(original.elementKeys[1] != replaced.elementKeys[1])
    #expect(moved.liveKeys == original.liveKeys.union([replaced.elementKeys[1]]))
    for (isolateId, viewId) in [("isolates/2", 0), ("isolates/1", 1)] {
        let other = try read(.init(isolateId: isolateId, viewId: viewId, byNode: [10, 20, 30], retained: []))
        #expect(original.liveKeys.isDisjoint(with: other.liveKeys))
    }
}

@Test func rejectsAmbiguousAndIncompleteElementTables() throws {
    let nodes = [row(1, parent: nil), row(2, parent: 1)]
    for table in [
        elements(1), elements(1, 2, 3), elements(1, 1), elements(0, 2),
        .init(isolateId: "", viewId: 0, byNode: [1, 2], retained: []),
        .init(isolateId: "isolates/1", viewId: -1, byNode: [1, 2], retained: []),
        .init(isolateId: "isolates/1", viewId: 0, byNode: [1, 2], retained: [2]),
        .init(isolateId: "isolates/1", viewId: 0, byNode: [1, 2], retained: [-1]),
    ] {
        let data = try payload(nodes, disabled, table)
        #expect(throws: CaptureError.self) {
            try FlutterSnapshotDecoder.decode(from: data, includeHidden: true)
        }
    }
}

@Test func rejectsDuplicateIdsAndMissingParents() throws {
    let root = row(1, parent: nil)
    for rows in [[root, root], [root, row(3, parent: 2)]] {
        let data = try payload(rows, disabled, elements(1, 2))
        #expect(throws: CaptureError.self) {
            try FlutterSnapshotDecoder.decode(from: data, includeHidden: true)
        }
    }
}

@Test func channelPreservesFlatNodeFieldsWhileRebuildingChildren() throws {
    let fields: [String: Any] = [
        "id": 2, "className": "flutter.Text", "simpleName": "Text", "origin": "flutter",
        "role": "button", "text": "A", "label": "B", "hint": "C", "value": "D", "testId": "E",
        "bounds": ["x": 0.25, "y": 2, "width": 3, "height": 4], "state": ["enabled": true, "checked": false],
        "visibility": ["kind": "hidden"], "actions": ["click", "longClick"],
        "flutter": ["local": true, "platformViewId": 0, "noBox": false,
                    "clipRect": ["x": 1, "y": 2, "width": 3, "height": 4]] as [String: Any],
        "touch": ["blockerIds": [1]],
    ]
    var child = fields
    child["parentId"] = 1
    let data = try payload([row(1, parent: nil), child], disabled, elements(9, 5))
    let snapshot = try FlutterSnapshotDecoder.decode(from: data, includeHidden: true)
    let node = try #require(snapshot.roots.first?.children?.first)
    let expected = RawNode(
        id: 2,
        className: "flutter.Text",
        simpleName: "Text",
        role: "button",
        text: "A",
        label: "B",
        hint: "C",
        value: "D",
        testId: "E",
        bounds: Rect(x: 0.25, y: 2, width: 3, height: 4),
        state: NodeState(enabled: true, checked: false),
        visibility: .hidden(.init()),
        actions: [.click, .longClick],
        origin: "flutter",
        flutter: FlutterNodeInfo(
            local: true,
            platformViewId: 0,
            noBox: false,
            clipRect: Rect(x: 1, y: 2, width: 3, height: 4)
        ),
        touch: TouchGeometry(blockerIds: [1])
    )
    #expect(node == expected)
}

@Test func rejectsInvalidFlutterNodeFields() throws {
    let root = row(1, parent: nil)
    let invalidFields: [[String: Any]] = [
        ["id": 1.9], ["visibility": ["kind": "blocked", "byId": 2.5, "byName": "Overlay"]],
        ["visibility": ["kind": "offscreen", "direction": "diagonal"]],
        ["state": ["enabled": true, "focused": 1]], ["text": false], ["ext": ["badgeType": "forbidden"]],
        ["flutter": ["platformViewId": 1.9]], ["flutter": ["platformViewId": UInt64.max]],
        ["parentId": 0.5], ["parentId": NSNull()], ["children": []], ["children": NSNull()],
    ]
    for fields in invalidFields {
        let row = root.merging(fields) { _, new in new }
        let encoded = try payload([row], disabled, elements(1))
        #expect(throws: CaptureError.self, "\(fields)") {
            try FlutterSnapshotDecoder.decode(from: encoded, includeHidden: true)
        }
    }
}
#endif
