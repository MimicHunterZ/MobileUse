import CoreGraphics
import Foundation
#if !MOBILEUSE_SINGLE_MODULE
import MobileUseProtocol
#endif

@MainActor
public final class SnapshotContext {
    public struct DeferredTask: Sendable {
        fileprivate let run: @MainActor @Sendable () async throws -> Void
        fileprivate let cancelTask: @Sendable () -> Void

        @MainActor
        public func execute() async throws {
            try await run()
        }

        public func cancel() {
            cancelTask()
        }
    }

    public let registry: NodeRegistry
    public let includeHidden: Bool

    private let generation: UInt64
    private var pending: [DeferredTask] = []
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
        let task = Task(operation: operation)
        pending.append(DeferredTask(
            run: { [weak self] in
                let value = try await withTaskCancellationHandler {
                    try await task.value
                } onCancel: {
                    task.cancel()
                }
                guard let self, self.isActive() else {
                    #if DEBUG
                    throw CaptureError(.timeout, "Capture cancelled")
                    #else
                    throw CancellationError()
                    #endif
                }
                try merge(value)
            },
            cancelTask: {
                task.cancel()
            }
        ))
    }

    public func takePending() -> [DeferredTask] {
        let tasks = pending
        pending.removeAll()
        return tasks
    }

    public func setDeferredChildren(_ children: [RawNode], for nodeId: Int) {
        deferredChildren[nodeId] = children
    }

    public func spliceDeferredChildren(into roots: [RawNode]) -> [RawNode] {
        guard !deferredChildren.isEmpty else { return roots }
        let table = deferredChildren
        deferredChildren.removeAll()

        struct Frame {
            let node: RawNode
            let children: [RawNode]
            var index: Int
            var built: [RawNode]
        }

        func spliceRoot(_ root: RawNode) -> RawNode {
            guard let rootChildren = table[root.id] ?? root.children, !rootChildren.isEmpty else {
                return root
            }
            var stack: [Frame] = [Frame(node: root, children: rootChildren, index: 0, built: [])]
            while true {
                let topIndex = stack.count - 1
                if stack[topIndex].index < stack[topIndex].children.count {
                    let child = stack[topIndex].children[stack[topIndex].index]
                    stack[topIndex].index += 1
                    if let grandChildren = table[child.id] ?? child.children, !grandChildren.isEmpty {
                        stack.append(Frame(node: child, children: grandChildren, index: 0, built: []))
                    } else {
                        stack[topIndex].built.append(child)
                    }
                } else {
                    let finished = stack.removeLast()
                    let rebuilt = finished.node.replacing(children: .some(finished.built))
                    if stack.isEmpty {
                        return rebuilt
                    }
                    stack[stack.count - 1].built.append(rebuilt)
                }
            }
        }

        return roots.map(spliceRoot)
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
