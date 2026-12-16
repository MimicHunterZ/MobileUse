#if DEBUG && (os(macOS) || targetEnvironment(simulator))
import Foundation
import MobileUse
import Testing

private func omitEmptyChildren(_ node: [String: Any]) -> [String: Any] {
    var result = node
    if let children = node["children"] as? [[String: Any]] {
        result["children"] = children.isEmpty ? nil : children.map(omitEmptyChildren)
    }
    return result
}

private func loadFixture() throws -> [String: [[String: Any]]] {
    let file = URL(fileURLWithPath: #filePath)
    let fixture = file.deletingLastPathComponent()
        .appendingPathComponent("../../../../../../protocol/fixtures/flutter-snapshot.json")
    let data = try Data(contentsOf: fixture)
    return try #require(JSONSerialization.jsonObject(with: data) as? [String: [[String: Any]]])
}

@Test func decodesFlatFlutterSnapshotInFixtureOrder() throws {
    let snapshots = try loadFixture()
    let flat = try #require(snapshots["flat"])
    let nested = try #require(snapshots["nested"])
    let encoded = try JSONSerialization.data(withJSONObject: flat)
    let actual = try FlutterSnapshotDecoder.decode(from: encoded, includeHidden: true)
    let expected = try JSONSerialization.data(withJSONObject: nested.map(omitEmptyChildren))
    let roots = try JSONDecoder().decode([RawNode].self, from: expected)
    #expect(actual == roots)
}

@Test func rejectsInvalidFlutterNodeFields() throws {
    let snapshots = try loadFixture()
    let root = try #require(snapshots["flat"]?.first)
    let overrides = try #require(snapshots["invalidNodeOverrides"])
    let invalidFlatFields: [[String: Any]] = [
        ["ext": ["platformViewId": 1.9]],
        ["ext": ["platformViewId": UInt64.max]],
        ["parentId": 0.5], ["parentId": NSNull()], ["children": []], ["children": NSNull()],
    ]
    for fields in overrides + invalidFlatFields {
        let row = root.merging(fields) { _, new in new }
        let encoded = try JSONSerialization.data(withJSONObject: [row])
        #expect(throws: CaptureError.self, "\(fields)") {
            try FlutterSnapshotDecoder.decode(from: encoded, includeHidden: true)
        }
    }
}
#endif
