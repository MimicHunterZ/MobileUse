import CoreGraphics
import Foundation
#if !MOBILEUSE_SINGLE_MODULE
import MobileUseProtocol
#endif

@MainActor
public final class SnapshotContext {
    private typealias Merge = @MainActor @Sendable () throws -> Void
    private typealias Pending = @Sendable () async throws -> Merge

    public let registry: NodeRegistry
    public let includeHidden: Bool

    private let generation: UInt64
    private var pending: [Pending] = []
    private var deferredChildren: [Int: [RawNode]] = [:]
    private var attachments: [ObjectIdentifier: Any] = [:]

    public init(registry: NodeRegistry, includeHidden: Bool) {
        self.registry = registry
        self.includeHidden = includeHidden
        self.generation = registry.generation
    }

    public func isActive() -> Bool {
        generation == registry.generation && !Task.isCancelled
    }

    public func `defer`<T: Sendable>(
        _ operation: @escaping @Sendable () async throws -> T,
        merge: @escaping @MainActor @Sendable (T) throws -> Void
    ) {
        pending.append {
            let value = try await operation()
            return { try merge(value) }
        }
    }

    public func deferReply<Reply: Sendable, Value: Sendable>(
        _ send: (@escaping @Sendable (Result<Reply, Error>) -> Void) -> Void,
        decode: @escaping @Sendable (Reply) throws -> Value,
        merge: @escaping @MainActor @Sendable (Value) throws -> Void
    ) {
        let replies = AsyncThrowingStream<Reply, Error> { continuation in
            send { result in
                continuation.yield(with: result)
                continuation.finish()
            }
        }
        self.defer({
            for try await reply in replies {
                try Task.checkCancellation()
                return try decode(reply)
            }
            throw CancellationError()
        }, merge: merge)
    }

    package func captureRoots(_ traverse: () throws -> [RawNode]) async throws -> [RawNode] {
        defer {
            pending.removeAll()
            attachments.removeAll()
            deferredChildren.removeAll()
        }
        let roots = try traverse()
        while !pending.isEmpty {
            try Task.checkCancellation()
            let batch = pending
            pending.removeAll()
            let merges = try await withThrowingTaskGroup(of: (Int, Merge).self) { group in
                for (index, operation) in batch.enumerated() {
                    group.addTask {
                        try Task.checkCancellation()
                        return (index, try await operation())
                    }
                }
                var ordered = [Merge?](repeating: nil, count: batch.count)
                for try await (index, merge) in group {
                    ordered[index] = merge
                }
                return ordered
            }
            for merge in merges {
                try Task.checkCancellation()
                guard isActive() else {
                    #if DEBUG
                    throw CaptureError(.timeout, "Capture cancelled")
                    #else
                    throw CancellationError()
                    #endif
                }
                try merge?()
            }
        }
        try Task.checkCancellation()
        return spliceDeferredChildren(into: roots)
    }

    public func setDeferredChildren(_ children: [RawNode], for nodeId: Int) {
        deferredChildren[nodeId] = children
    }

    public func spliceDeferredChildren(into roots: [RawNode]) -> [RawNode] {
        guard !deferredChildren.isEmpty else { return roots }
        let table = deferredChildren
        deferredChildren.removeAll()

        return roots.map { root in
            root.mapSubtree(childrenOf: { table[$0.id] ?? $0.children }) { node, children in
                guard let children, !children.isEmpty else { return node }
                return node.replacing(children: .some(children))
            }
        }
    }

    package func setAttachment<T>(_ value: T, for type: T.Type = T.self) {
        attachments[ObjectIdentifier(type)] = value
    }

    package func attachment<T>(for type: T.Type = T.self) -> T? {
        attachments[ObjectIdentifier(type)] as? T
    }
}

public struct TraversalContext {
    public let screenRect: CGRect
    public let clipRect: CGRect
    public let scrollBounds: CGRect?
    public let mountedFrame: CGRect?
    public let parentHidden: Bool
    public let snapshotChild: @MainActor (AnyObject, TraversalContext) throws -> RawNode?

    public init(
        screenRect: CGRect,
        clipRect: CGRect,
        parentHidden: Bool,
        scrollBounds: CGRect? = nil,
        mountedFrame: CGRect? = nil,
        snapshotChild: @escaping @MainActor (AnyObject, TraversalContext) throws -> RawNode?
    ) {
        self.screenRect = screenRect
        self.clipRect = clipRect
        self.scrollBounds = scrollBounds
        self.mountedFrame = mountedFrame
        self.parentHidden = parentHidden
        self.snapshotChild = snapshotChild
    }
}

@MainActor
public protocol NodeProvider: AnyObject {
    var id: String { get }
    var priority: Int { get }
    func claims(_ host: AnyObject) -> Bool
    func snapshot(mount: AnyObject, ctx: SnapshotContext, traversal: TraversalContext) throws -> RawNode?
}

@MainActor
public final class NodeMetadataBuilder {
    public var role: String?
    public var text: String?
    public var label: String?
    public var hint: String?
    public var value: String?
    public var testId: String?
    public var ext: [String: JsonValue] = [:]

    public init() {}
}

@MainActor
public protocol NodeAdapter: AnyObject {
    associatedtype Target: AnyObject
    func describe(_ target: Target, into builder: NodeMetadataBuilder)
    func children(of target: Target) -> [AnyObject]
}

@MainActor
public extension NodeAdapter {
    func children(of target: Target) -> [AnyObject] {
        []
    }

    var targetType: AnyObject.Type {
        Target.self
    }

    func matches(_ candidate: AnyObject) -> Bool {
        candidate is Target
    }

    func describeAny(_ candidate: AnyObject, into builder: NodeMetadataBuilder) -> Bool {
        guard let target = candidate as? Target else { return false }
        describe(target, into: builder)
        return true
    }

    func childrenAny(of candidate: AnyObject) -> [AnyObject]? {
        guard let target = candidate as? Target else { return nil }
        return children(of: target)
    }
}

public extension RawNode {
    func mapSubtree(
        childrenOf: (RawNode) -> [RawNode]? = { $0.children },
        _ transform: (RawNode, [RawNode]?) throws -> RawNode
    ) rethrows -> RawNode {
        struct Frame {
            let node: RawNode
            let children: [RawNode]
            var built: [RawNode] = []
        }

        let initial = childrenOf(self)
        guard let children = initial, !children.isEmpty else {
            return try transform(self, initial)
        }
        var stack = [Frame(node: self, children: children)]
        while true {
            let top = stack.count - 1
            let index = stack[top].built.count
            if index == stack[top].children.count {
                let finished = stack.removeLast()
                let rebuilt = try transform(finished.node, finished.built)
                if stack.isEmpty { return rebuilt }
                stack[top - 1].built.append(rebuilt)
                continue
            }
            let child = stack[top].children[index]
            let descendants = childrenOf(child)
            if let nested = descendants, !nested.isEmpty {
                stack.append(Frame(node: child, children: nested))
            } else {
                stack[top].built.append(try transform(child, descendants))
            }
        }
    }

    func replacing(
        id: Int? = nil,
        bounds: Rect? = nil,
        visibility: NodeVisibility?? = nil,
        ext: [String: JsonValue]?? = nil,
        children: [RawNode]?? = nil
    ) -> RawNode {
        RawNode(
            id: id ?? self.id,
            className: className,
            simpleName: simpleName,
            role: role,
            text: text,
            label: label,
            hint: hint,
            value: value,
            testId: testId,
            bounds: bounds ?? self.bounds,
            state: state,
            visibility: visibility ?? self.visibility,
            actions: actions,
            origin: origin,
            source: source,
            ext: ext ?? self.ext,
            children: children ?? self.children
        )
    }
}
