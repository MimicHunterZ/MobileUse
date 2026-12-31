#if DEBUG && (os(macOS) || (os(iOS) && targetEnvironment(simulator)))
import Foundation
#if !MOBILEUSE_SINGLE_MODULE
import MobileUse
import MobileUseProtocol
#endif

struct FlutterSources: Sendable {
    let table: FlutterSourceTable
    let parents: [Int]

    func locate(_ id: Int) throws -> UiLocateResult {
        guard !table.byNode.isEmpty else {
            return .unavailable(.init(reason: "Flutter widget creation tracking is disabled"))
        }
        var calls: [FlutterCallSite] = []
        var current = id
        var depth = 0
        while current > 0 {
            try Task.checkCancellation()
            let index = table.byNode[current - 1]
            if index > 0 {
                let site = table.sites[index - 1]
                if depth == 0 || site.local {
                    calls.append(.init(file: table.files[site.fileIndex], line: site.line, column: site.column,
                                       call: site.call, local: site.local, depth: depth))
                }
            }
            current = parents[current - 1]
            depth += 1
        }
        guard !calls.isEmpty else { return .unavailable(.init(reason: "No Flutter creation location")) }
        return .flutter(.init(calls: calls))
    }
}

struct FlutterSnapshot: Sendable {
    let roots: [RawNode]
    let sources: FlutterSources
    let isolateId: String
    let elementIds: [Int]
    let elementKeys: [String]
    let liveKeys: Set<String>
}

// Destroying the engine can discard a pending platform message without a reply.
final class FlutterSnapshotReply: NSObject, Sendable {
    private let complete: @Sendable (Result<String, Error>) -> Void

    init(
        token: NSObject,
        invalidation: Notification.Name,
        complete: @escaping @Sendable (Result<String, Error>) -> Void
    ) {
        self.complete = complete
        super.init()
        NotificationCenter.default.addObserver(
            self, selector: #selector(invalidated), name: invalidation, object: token
        )
    }

    deinit {
        NotificationCenter.default.removeObserver(self)
    }

    @objc private func invalidated(_ notification: Notification) {
        complete(.failure(CaptureError(.timeout, "Flutter host changed during capture")))
    }

    func receive(_ reply: FlutterChannelReply) {
        switch reply {
        case .string(let payload):
            complete(.success(payload))
        case .error(let code, let message):
            complete(.failure(CaptureError(.internal, "Flutter \(code): \(message ?? "")")))
        case .notImplemented:
            complete(.failure(CaptureError(.notFound, "Flutter snapshot channel unavailable")))
        case .invalid:
            complete(.failure(CaptureError(.internal, "Invalid Flutter snapshot")))
        }
    }
}

enum FlutterSnapshotDecoder {
    static func decode(from data: Data, includeHidden: Bool) throws -> FlutterSnapshot {
        let payload: FlutterSnapshotPayload
        do {
            payload = try FlutterSnapshotPayload.decode(data)
        } catch is FlutterDecodeError {
            throw CaptureError(.internal, "Malformed Flutter snapshot")
        }
        let rows = payload.nodes
        let elements = payload.elements
        guard !elements.isolateId.isEmpty, elements.viewId >= 0, elements.byNode.count == rows.count else {
            throw CaptureError(.internal, "Invalid Flutter element table")
        }
        var liveKeys = Set<String>()
        func register(_ id: Int) throws -> String {
            try Task.checkCancellation()
            let key = "\(elements.isolateId):\(elements.viewId):\(id)"
            guard id > 0, liveKeys.insert(key).inserted else {
                throw CaptureError(.internal, "Invalid Flutter element id: \(id)")
            }
            return key
        }
        let keys = try elements.byNode.map(register)
        for id in elements.retained { _ = try register(id) }
        let table = payload.sources
        guard table.files.allSatisfy({ !$0.isEmpty }),
              table.sites.allSatisfy({ table.files.indices.contains($0.fileIndex) && $0.line > 0 &&
                  $0.column > 0 && !$0.call.isEmpty }),
              table.byNode.isEmpty ? (table.sites.isEmpty && table.files.isEmpty) : table.byNode.count == rows.count,
              table.byNode.allSatisfy({ (0...table.sites.count).contains($0) }) else {
            throw CaptureError(.internal, "Invalid Flutter source table")
        }
        var children: [Int: [RawNode]] = [:]
        for (offset, row) in rows.enumerated().reversed() {
            try Task.checkCancellation()
            let node = row.node
            guard node.id == offset + 1 else {
                throw CaptureError(.internal, "Unexpected Flutter node id: \(node.id)")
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
        return FlutterSnapshot(
            roots: Array(roots.reversed()),
            sources: FlutterSources(table: table, parents: table.byNode.isEmpty ? [] : rows.map(\.parentId)),
            isolateId: elements.isolateId,
            elementIds: elements.byNode,
            elementKeys: keys,
            liveKeys: liveKeys
        )
    }
}
#endif
