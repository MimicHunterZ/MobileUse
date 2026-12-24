#if !os(iOS) || (DEBUG && targetEnvironment(simulator))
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
    public let adapters: NodeAdapterRunner

    private let generation: UInt64
    private var pending: [Pending] = []
    private var deferredChildren: [Int: [RawNode]] = [:]
    private var attachments: [ObjectIdentifier: Any] = [:]

    public init(
        registry: NodeRegistry,
        includeHidden: Bool,
        adapters: NodeAdapterRunner = NodeAdapterRunner()
    ) {
        self.registry = registry
        self.includeHidden = includeHidden
        self.adapters = adapters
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
    private var extBuilder: HostExtensions.Builder?

    public init() {}

    private func ext() -> HostExtensions.Builder {
        if let existing = extBuilder { return existing }
        let created = HostExtensions.Builder()
        extBuilder = created
        return created
    }

    @discardableResult
    public func putExt(_ key: String, _ value: ExtValue) -> NodeMetadataBuilder {
        ext().put(key, value)
        return self
    }

    @discardableResult
    public func putExt(_ key: String, _ value: String) -> NodeMetadataBuilder {
        ext().put(key, value)
        return self
    }

    @discardableResult
    public func putExt(_ key: String, _ value: Bool) -> NodeMetadataBuilder {
        ext().put(key, value)
        return self
    }

    @discardableResult
    public func putExt(_ key: String, _ value: Int) -> NodeMetadataBuilder {
        ext().put(key, value)
        return self
    }

    @discardableResult
    public func putExt(_ key: String, _ value: Int64) -> NodeMetadataBuilder {
        ext().put(key, value)
        return self
    }

    @discardableResult
    public func putExt(_ key: String, _ value: Double) -> NodeMetadataBuilder {
        ext().put(key, value)
        return self
    }

    @discardableResult
    public func putExtNull(_ key: String) -> NodeMetadataBuilder {
        ext().putNull(key)
        return self
    }

    @discardableResult
    public func putExtArray(_ key: String, _ items: [ExtValue]) -> NodeMetadataBuilder {
        ext().putArray(key, items)
        return self
    }

    @discardableResult
    public func putExtObject(_ key: String, _ configure: (HostExtensions.Builder) -> Void) -> NodeMetadataBuilder {
        ext().putObject(key, configure)
        return self
    }

    public func buildExtensions() -> HostExtensions? {
        extBuilder?.buildOrNil()
    }
}

public struct ResolvedMetadata: Equatable, Sendable {
    public let role: String?
    public let text: String?
    public let label: String?
    public let hint: String?
    public let value: String?
    public let testId: String?
    public let source: String
    public let ext: HostExtensions?

    public init(
        role: String? = nil,
        text: String? = nil,
        label: String? = nil,
        hint: String? = nil,
        value: String? = nil,
        testId: String? = nil,
        source: String,
        ext: HostExtensions? = nil
    ) {
        self.role = role
        self.text = text
        self.label = label
        self.hint = hint
        self.value = value
        self.testId = testId
        self.source = source
        self.ext = ext
    }

    public func merged(
        role: String? = nil,
        text: String? = nil,
        label: String? = nil,
        hint: String? = nil,
        value: String? = nil,
        testId: String? = nil,
        source: String? = nil
    ) -> ResolvedMetadata {
        let finalText = self.text ?? text
        let candidateLabel = self.label ?? label
        return ResolvedMetadata(
            role: self.role ?? role,
            text: finalText,
            label: candidateLabel == finalText ? nil : candidateLabel,
            hint: self.hint ?? hint,
            value: self.value ?? value,
            testId: self.testId ?? testId,
            source: source ?? self.source,
            ext: self.ext
        )
    }
}

@MainActor
public final class NodeAdapterRunner {
    private let adapters: [any NodeAdapter]

    public init(adapters: [any NodeAdapter] = []) {
        self.adapters = adapters
    }

    public func find(for target: AnyObject) -> (any NodeAdapter)? {
        guard !adapters.isEmpty else { return nil }
        var current: AnyClass? = type(of: target)
        while let cls = current {
            if let exact = adapters.first(where: { $0.targetType == cls }) {
                return exact
            }
            current = class_getSuperclass(cls)
        }
        return adapters.first { $0.matches(target) }
    }

    public func describe(_ target: AnyObject) -> ResolvedMetadata? {
        guard let adapter = find(for: target) else { return nil }
        let builder = NodeMetadataBuilder()
        _ = adapter.describeAny(target, into: builder)
        return ResolvedMetadata(
            role: builder.role,
            text: builder.text,
            label: builder.label,
            hint: builder.hint,
            value: builder.value,
            testId: builder.testId,
            source: "adapter:\(String(describing: type(of: adapter)))",
            ext: builder.buildExtensions()
        )
    }

    public func children(of target: AnyObject) -> [AnyObject] {
        guard let adapter = find(for: target) else { return [] }
        return adapter.childrenAny(of: target) ?? []
    }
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
        children: [RawNode]?? = nil
    ) -> RawNode {
        var copy = self
        if let id { copy.id = id }
        if let bounds { copy.bounds = bounds }
        if let visibility { copy.visibility = visibility }
        if let children { copy.children = children }
        return copy
    }
}
#endif
