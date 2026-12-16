#if DEBUG && (os(macOS) || (os(iOS) && targetEnvironment(simulator)))
import Foundation
#if !MOBILEUSE_SINGLE_MODULE
import MobileUse
#endif

enum FlutterSnapshotDecoder {
    private struct FlatRow: Decodable {
        private enum CodingKeys: CodingKey {
            case parentId, children
        }

        let node: RawNode
        let parentId: Int

        init(from decoder: Decoder) throws {
            try Task.checkCancellation()
            let row = try decoder.container(keyedBy: CodingKeys.self)
            guard !row.contains(.children) else {
                throw CaptureError(.internal, "Invalid Flutter snapshot row")
            }
            node = try RawNode(from: decoder)
            guard node.id > 0 else {
                throw CaptureError(.internal, "Invalid Flutter snapshot row")
            }
            if case .double = node.ext?["platformViewId"] {
                throw CaptureError(.internal, "Invalid Flutter platform view id")
            }
            parentId = row.contains(.parentId) ? try row.decode(Int.self, forKey: .parentId) : 0
            guard parentId >= 0, parentId < node.id else {
                throw CaptureError(.internal, "Invalid Flutter parent id")
            }
        }
    }

    static func decode(from data: Data, includeHidden: Bool) throws -> [RawNode] {
        let rows: [FlatRow]
        do {
            rows = try JSONDecoder().decode([FlatRow].self, from: data)
        } catch is DecodingError {
            throw CaptureError(.internal, "Malformed Flutter snapshot")
        }
        var children: [Int: [RawNode]] = [:]
        var seenIds: Set<Int> = []
        for row in rows.reversed() {
            try Task.checkCancellation()
            let node = row.node
            guard seenIds.insert(node.id).inserted else {
                throw CaptureError(.internal, "Duplicate Flutter node id: \(node.id)")
            }
            let nested = children.removeValue(forKey: node.id)
            if !includeHidden, case .hidden = node.visibility { continue }
            let subtree = nested.map { node.replacing(children: Array($0.reversed())) } ?? node
            children[row.parentId, default: []].append(subtree)
        }
        let roots = children.removeValue(forKey: 0) ?? []
        guard children.isEmpty else {
            throw CaptureError(.internal, "Missing Flutter snapshot parent")
        }
        return Array(roots.reversed())
    }
}
#endif
