#if !os(iOS) || (DEBUG && targetEnvironment(simulator))
import Foundation
#if !MOBILEUSE_SINGLE_MODULE
import MobileUseProtocol
#endif

@MainActor
public protocol NodeHandle: AnyObject {
    var isAlive: Bool { get }
    var target: AnyObject? { get }
    var evalTarget: AnyObject? { get }
}

public extension NodeHandle {
    var evalTarget: AnyObject? { nil }
}

// Session bindings may retain this handle. It must hold its host and engine weakly.
@MainActor
public protocol WeakEvalHandle: NodeHandle {}

#if DEBUG
@MainActor
public protocol EvalNodeLookup: Sendable {
    func evalHandle(_ id: Int) throws -> (any WeakEvalHandle)?
}

extension NodeRegistry: EvalNodeLookup {}
#endif

package protocol NodeCandidate: Hashable {
    @MainActor var isAlive: Bool { get }
}

@MainActor
public final class NodeRegistry {
    private struct WeakBox {
        weak var value: AnyObject?
    }

    private enum Key: Hashable {
        case object(ObjectIdentifier)
        case local(String, ObjectIdentifier, String)
        case adapter(ObjectIdentifier, ObjectIdentifier)
        case candidate(String, ObjectIdentifier, AnyHashable)
    }

    private struct Binding {
        let id: Int
        weak var host: AnyObject?
        let child: WeakBox?
        var evalHandle: (any WeakEvalHandle)?

        var liveHost: AnyObject? {
            if let child, child.value == nil { return nil }
            return host
        }
    }

    private enum Observation {
        case object(WeakBox)
        case handle(any NodeHandle)
    }

    private struct Unresolved {
        weak var host: AnyObject?
        var unavailable = IndexSet()
        var ambiguous = IndexSet()
    }

    private var bindings: [Key: Binding] = [:]
    private var unresolved: [ObjectIdentifier: Unresolved] = [:]
    private var observed: [Int: Observation] = [:]
    private var conflicts = Set<Int>()
    private var transientCount = 0
    public private(set) var maxIssuedId = 0
    public private(set) var generation: UInt64 = 0
    public var hasSnapshot: Bool { generation != 0 }

    public init() {}

    // Only identity bindings cross the request boundary. A cancelled capture owns its writes.
    package convenience init(continuing previous: NodeRegistry?) {
        self.init()
        if let previous {
            maxIssuedId = previous.maxIssuedId
            bindings = previous.bindings
            unresolved = previous.unresolved
            generation = previous.generation
        }
        beginSnapshot()
    }

    package var observedCount: Int {
        observed.count + transientCount
    }

    package func releaseObservations() {
        observed.removeAll()
        conflicts.removeAll()
        transientCount = 0
    }

    public func beginSnapshot() {
        generation &+= 1
        releaseObservations()
        unresolved = unresolved.filter { $0.value.host != nil }
        bindings = bindings.filter { key, entry in
            guard let host = entry.liveHost else { return false }
            guard case .candidate(_, _, let identity) = key,
                  let candidate = identity.base as? any NodeCandidate, !candidate.isAlive else { return true }
            // Losing the evidence does not imply that the owning control was destroyed.
            markUnresolved(entry.id, host: host, ambiguous: false)
            return false
        }
    }

    public func idFor(_ target: AnyObject) -> Int {
        register(.object(ObjectIdentifier(target)), host: target) {
            .object(WeakBox(value: target))
        }
    }

    public func idForVirtual(
        provider: String,
        host: AnyObject,
        localKey: String,
        evalHandle: (any WeakEvalHandle)? = nil,
        handleFactory: () -> any NodeHandle
    ) -> Int {
        register(.local(provider, ObjectIdentifier(host), localKey), host: host, evalHandle: evalHandle) {
            .handle(handleFactory())
        }
    }

    public func retainVirtualKeys(provider: String, host: AnyObject, localKeys: Set<String>) {
        bindings = bindings.filter { key, entry in
            guard case .local(provider, _, let local) = key, entry.host === host else { return true }
            return localKeys.contains(local)
        }
    }

    public func idForAdapterChild(
        host: AnyObject,
        child: AnyObject,
        handleFactory: () -> any NodeHandle
    ) -> Int {
        register(.adapter(ObjectIdentifier(host), ObjectIdentifier(child)), host: host, child: child) {
            .handle(handleFactory())
        }
    }

    package func idForCandidate<Identity: NodeCandidate>(
        provider: String, host: AnyObject, identity: Identity?,
        ambiguous: Bool, handleFactory: (Identity) -> any NodeHandle
    ) -> Int {
        if !hasSnapshot { beginSnapshot() }
        let key = identity.map {
            Key.candidate(provider, ObjectIdentifier(host), $0)
        }
        guard let key, let identity, !ambiguous else {
            if let key, let entry = bindings[key], entry.host === host {
                conflicts.insert(entry.id)
            }
            let id = allocate()
            transientCount += 1
            markUnresolved(id, host: host, ambiguous: ambiguous)
            return id
        }
        return register(key, host: host) { .handle(handleFactory(identity)) }
    }

    public func existingIdFor(_ target: AnyObject) -> Int? {
        guard let entry = bindings[.object(ObjectIdentifier(target))],
              entry.host === target, observed[entry.id] != nil else { return nil }
        return entry.id
    }

    public func resolve(_ id: Int) -> AnyObject? {
        switch observed[id] {
        case .object(let ref): ref.value
        case .handle(let handle): handle
        case nil: nil
        }
    }

    private func allocate() -> Int {
        maxIssuedId += 1
        return maxIssuedId
    }

    private func markUnresolved(_ id: Int, host: AnyObject, ambiguous: Bool) {
        let key = ObjectIdentifier(host)
        if unresolved[key]?.host !== host { unresolved[key] = Unresolved(host: host) }
        if ambiguous {
            unresolved[key]?.ambiguous.insert(id)
        } else {
            unresolved[key]?.unavailable.insert(id)
        }
    }

    private func register(
        _ key: Key, host: AnyObject, child: AnyObject? = nil,
        evalHandle: (any WeakEvalHandle)? = nil,
        observe: () -> Observation
    ) -> Int {
        if !hasSnapshot { beginSnapshot() }
        let id: Int
        if let entry = bindings[key], entry.host === host, entry.child?.value === child {
            id = entry.id
            if let evalHandle { bindings[key]?.evalHandle = evalHandle }
        } else {
            id = allocate()
            bindings[key] = Binding(
                id: id, host: host, child: child.map(WeakBox.init), evalHandle: evalHandle
            )
        }
        if observed[id] == nil { observed[id] = observe() }
        return id
    }

    #if DEBUG
    private func liveBinding(_ id: Int) -> Binding? {
        bindings.values.first { $0.id == id && $0.liveHost != nil }
    }

    public func evalHandle(_ id: Int) throws -> (any WeakEvalHandle)? {
        guard id > 0, id <= maxIssuedId else {
            throw CaptureError(.staleRef, "Unknown node in this session")
        }
        guard let binding = liveBinding(id) else {
            throw CaptureError(.staleRef, "Unknown or released node")
        }
        return binding.evalHandle
    }

    package func validate(_ ids: [Int], in tree: UiGetTreeResult) throws {
        guard maxIssuedId <= Int(Int32.max) else {
            throw CaptureError(.internal, "Session node IDs exhausted")
        }
        guard !ids.isEmpty else { return }
        let targets = Set(ids)
        var seen = Set<Int>()
        func observe(_ id: Int) throws {
            if targets.contains(id), !seen.insert(id).inserted {
                throw CaptureError(.ambiguous, "Multiple records for the requested node")
            }
        }
        var nodes = tree.roots
        while let node = nodes.popLast() {
            try observe(node.id)
            if let children = node.children { nodes += children }
        }
        var pages = tree.pages ?? []
        while let page = pages.popLast() {
            try observe(page.id)
            if let children = page.children { pages += children }
        }
        for id in ids {
            guard seen.contains(id), let object = resolve(id) else {
                throw missing(id)
            }
            if let handle = object as? any NodeHandle, !handle.isAlive {
                throw CaptureError(.notHittable, "Requested node is detached")
            }
        }
    }

    private func missing(_ id: Int) -> CaptureError {
        if conflicts.contains(id) || unresolved.values.contains(where: { $0.host != nil && $0.ambiguous.contains(id) }) {
            return CaptureError(.ambiguous, "Multiple candidates for the requested node")
        }
        if unresolved.values.contains(where: { $0.host != nil && $0.unavailable.contains(id) }) {
            return CaptureError(.notHittable, "Cannot verify the identity of the requested node")
        }
        if liveBinding(id) != nil {
            return CaptureError(.notHittable, "Requested node is not currently mounted")
        }
        return CaptureError(.staleRef, "Unknown or released node")
    }
    #endif
}
#endif
