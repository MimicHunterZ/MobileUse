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

package protocol NodeCandidate: Hashable {
    @MainActor var isAlive: Bool { get }
}

@MainActor
public final class NodeRegistry {
    private final class WeakBox {
        weak var value: AnyObject?

        init(_ value: AnyObject) {
            self.value = value
        }
    }

    private enum VirtualLocalKey: Hashable {
        case string(String)
        case object(ObjectIdentifier)
        case candidate(AnyHashable)
    }

    private struct VirtualKey: Hashable {
        let provider: String
        let host: ObjectIdentifier
        let local: VirtualLocalKey
    }

    private struct VirtualEntry {
        let id: Int
        weak var host: AnyObject?
        let child: WeakBox?
        var evalHandle: (any WeakEvalHandle)?
    }

    private struct Unresolved {
        weak var host: AnyObject?
        var unavailable = IndexSet()
        var ambiguous = IndexSet()
    }

    private var objectToId: [ObjectIdentifier: (id: Int, ref: WeakBox)] = [:]
    private var virtualIds: [VirtualKey: VirtualEntry] = [:]
    private var unresolved: [ObjectIdentifier: Unresolved] = [:]

    private var observed: [Int: WeakBox] = [:]
    private var handles: [Int: any NodeHandle] = [:]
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
            objectToId = previous.objectToId
            virtualIds = previous.virtualIds
            unresolved = previous.unresolved
            generation = previous.generation
        }
        beginSnapshot()
    }

    package var observedCount: Int {
        observed.count + handles.count + transientCount
    }

    package func releaseObservations() {
        observed.removeAll()
        handles.removeAll()
        conflicts.removeAll()
        transientCount = 0
    }

    public func beginSnapshot() {
        generation &+= 1
        releaseObservations()
        objectToId = objectToId.filter { $0.value.ref.value != nil }
        unresolved = unresolved.filter { $0.value.host != nil }
        virtualIds = virtualIds.filter { key, entry in
            guard let host = entry.host, entry.child?.value != nil || entry.child == nil else { return false }
            guard case .candidate(let identity) = key.local,
                  let candidate = identity.base as? any NodeCandidate, !candidate.isAlive else { return true }
            // Losing the evidence does not imply that the owning control was destroyed.
            markUnresolved(entry.id, host: host, ambiguous: false)
            return false
        }
    }

    public func idFor(_ target: AnyObject) -> Int {
        if !hasSnapshot { beginSnapshot() }
        let key = ObjectIdentifier(target)
        if let entry = objectToId[key], entry.ref.value === target {
            observed[entry.id] = entry.ref
            return entry.id
        }
        let id = allocate()
        let ref = WeakBox(target)
        objectToId[key] = (id, ref)
        observed[id] = ref
        return id
    }

    public func idForVirtual(
        provider: String,
        host: AnyObject,
        localKey: String,
        evalHandle: (any WeakEvalHandle)? = nil,
        handleFactory: () -> any NodeHandle
    ) -> Int {
        registerVirtual(
            key: VirtualKey(provider: provider, host: ObjectIdentifier(host), local: .string(localKey)),
            host: host, child: nil, evalHandle: evalHandle, handleFactory: handleFactory
        )
    }

    public func retainVirtualKeys(provider: String, host: AnyObject, localKeys: Set<String>) {
        virtualIds = virtualIds.filter { key, entry in
            guard key.provider == provider, entry.host === host, case .string(let local) = key.local else {
                return true
            }
            return localKeys.contains(local)
        }
    }

    public func idForAdapterChild(
        host: AnyObject,
        child: AnyObject,
        handleFactory: () -> any NodeHandle
    ) -> Int {
        registerVirtual(
            key: VirtualKey(provider: "adapter", host: ObjectIdentifier(host), local: .object(ObjectIdentifier(child))),
            host: host, child: child, handleFactory: handleFactory
        )
    }

    package func idForCandidate<Identity: NodeCandidate>(
        provider: String, host: AnyObject, identity: Identity?,
        ambiguous: Bool, handleFactory: (Identity) -> any NodeHandle
    ) -> Int {
        if !hasSnapshot { beginSnapshot() }
        let key = identity.map {
            VirtualKey(provider: provider, host: ObjectIdentifier(host), local: .candidate($0))
        }
        guard let key, let identity, !ambiguous else {
            if let key, let entry = virtualIds[key], entry.host === host {
                conflicts.insert(entry.id)
            }
            let id = allocate()
            transientCount += 1
            markUnresolved(id, host: host, ambiguous: ambiguous)
            return id
        }
        return registerVirtual(key: key, host: host, child: nil) { handleFactory(identity) }
    }

    public func existingIdFor(_ target: AnyObject) -> Int? {
        guard let entry = objectToId[ObjectIdentifier(target)], observed[entry.id]?.value === target else {
            return nil
        }
        return entry.id
    }

    public func resolve(_ id: Int) -> AnyObject? {
        if let handle = handles[id] { return handle }
        return observed[id]?.value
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

    private func registerVirtual(
        key: VirtualKey, host: AnyObject, child: AnyObject?,
        evalHandle: (any WeakEvalHandle)? = nil,
        handleFactory: () -> any NodeHandle
    ) -> Int {
        if !hasSnapshot { beginSnapshot() }
        let id: Int
        if var entry = virtualIds[key], entry.host === host,
           child == nil || entry.child?.value === child {
            id = entry.id
            if let evalHandle {
                entry.evalHandle = evalHandle
                virtualIds[key] = entry
            }
        } else {
            id = allocate()
            virtualIds[key] = VirtualEntry(
                id: id, host: host, child: child.map(WeakBox.init), evalHandle: evalHandle
            )
        }
        if handles[id] == nil { handles[id] = handleFactory() }
        return id
    }

    #if DEBUG
    public func evalHandle(_ id: Int) throws -> (any WeakEvalHandle)? {
        guard id > 0, id <= maxIssuedId else {
            throw CaptureError(.staleRef, "Unknown node in this session")
        }
        if let entry = virtualIds.values.first(where: { $0.id == id }) {
            guard entry.host != nil, entry.child == nil || entry.child?.value != nil else {
                throw CaptureError(.staleRef, "Unknown or released node")
            }
            return entry.evalHandle
        }
        if objectToId.values.contains(where: { $0.id == id && $0.ref.value != nil }) {
            return nil
        }
        throw CaptureError(.staleRef, "Unknown or released node")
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
        if objectToId.values.contains(where: { $0.id == id && $0.ref.value != nil }) ||
            virtualIds.values.contains(where: {
                $0.id == id && $0.host != nil && ($0.child == nil || $0.child?.value != nil)
            }) {
            return CaptureError(.notHittable, "Requested node is not currently mounted")
        }
        return CaptureError(.staleRef, "Unknown or released node")
    }
    #endif
}
#endif
