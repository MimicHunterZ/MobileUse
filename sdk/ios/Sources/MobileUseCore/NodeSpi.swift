import CoreGraphics
import Foundation
import MobileUseProtocol

@MainActor
public final class SnapshotContext {
    public let registry: NodeRegistry
    public let includeHidden: Bool

    private let generation: UInt64
    private var pending: [@MainActor () async throws -> Void] = []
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
        merge: @escaping @MainActor (T) -> Void
    ) {
        pending.append { [weak self] in
            let value = try await operation()
            guard let self, self.isActive() else { return }
            merge(value)
        }
    }

    public func takePending() -> [@MainActor () async throws -> Void] {
        let tasks = pending
        pending.removeAll()
        return tasks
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
    public let parentHidden: Bool
    public let snapshotChild: @MainActor (AnyObject, TraversalContext) throws -> RawNode?

    public init(
        screenRect: CGRect,
        clipRect: CGRect,
        parentHidden: Bool,
        snapshotChild: @escaping @MainActor (AnyObject, TraversalContext) throws -> RawNode?
    ) {
        self.screenRect = screenRect
        self.clipRect = clipRect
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
        visibility: NodeVisibility?? = nil,
        ext: [String: JsonValue]?? = nil,
        children: [RawNode]?? = nil
    ) -> RawNode {
        RawNode(
            id: id,
            className: className,
            simpleName: simpleName,
            role: role,
            text: text,
            label: label,
            hint: hint,
            value: value,
            testId: testId,
            bounds: bounds,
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
