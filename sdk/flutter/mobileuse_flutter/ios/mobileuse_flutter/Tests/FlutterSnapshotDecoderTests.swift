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

@Test func decodesFlatFlutterSnapshotInFixtureOrder() throws {
    let file = URL(fileURLWithPath: #filePath)
    let fixture = file.deletingLastPathComponent()
        .appendingPathComponent("../../../../../../protocol/fixtures/flutter-snapshot.json")
    let data = try Data(contentsOf: fixture)
    let snapshots = try #require(JSONSerialization.jsonObject(with: data) as? [String: [[String: Any]]])
    let flat = try #require(snapshots["flat"])
    let nested = try #require(snapshots["nested"])
    let encoded = try JSONSerialization.data(withJSONObject: flat)
    let actual = try FlutterSnapshotDecoder.decode(from: encoded, includeHidden: true)
    let expected = try JSONSerialization.data(withJSONObject: nested.map(omitEmptyChildren))
    let roots = try JSONDecoder().decode([RawNode].self, from: expected)
    #expect(actual == roots)
}
#endif
