import Foundation

@MainActor
public protocol NodeHandle: AnyObject {
    var isAlive: Bool { get }
    var target: AnyObject? { get }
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
    }

    private struct VirtualKey: Hashable {
        let provider: String
        let host: ObjectIdentifier
        let local: VirtualLocalKey
    }

    private struct VirtualEntry {
        let handle: any NodeHandle
        let host: WeakBox
        let child: WeakBox?
    }

    private var idToObject: [Int: WeakBox] = [:]
    private var objectToId: [ObjectIdentifier: (id: Int, ref: WeakBox)] = [:]
    private var virtualHandlesByKey: [VirtualKey: VirtualEntry] = [:]
    private var nextId = 1

    public private(set) var hasSnapshot = false
    public private(set) var generation: UInt64 = 0

    public var maxIssuedId: Int {
        nextId - 1
    }

    public init() {}

    public func beginSnapshot() {
        generation &+= 1
        idToObject.removeAll(keepingCapacity: true)
        objectToId.removeAll(keepingCapacity: true)
        virtualHandlesByKey.removeAll(keepingCapacity: true)
        nextId = 1
        hasSnapshot = true
    }

    public func idFor(_ target: AnyObject) -> Int {
        if !hasSnapshot { beginSnapshot() }
        let key = ObjectIdentifier(target)
        if let entry = objectToId[key], entry.ref.value === target {
            return entry.id
        }
        let assigned = nextId
        nextId += 1
        let ref = WeakBox(target)
        objectToId[key] = (assigned, ref)
        idToObject[assigned] = ref
        return assigned
    }

    public func idForVirtual(
        provider: String,
        host: AnyObject,
        localKey: String,
        handleFactory: () -> any NodeHandle
    ) -> Int {
        registerVirtual(
            key: VirtualKey(provider: provider, host: ObjectIdentifier(host), local: .string(localKey)),
            host: host,
            child: nil,
            handleFactory: handleFactory
        )
    }

    public func idForAdapterChild(
        host: AnyObject,
        child: AnyObject,
        handleFactory: () -> any NodeHandle
    ) -> Int {
        registerVirtual(
            key: VirtualKey(provider: "adapter", host: ObjectIdentifier(host), local: .object(ObjectIdentifier(child))),
            host: host,
            child: child,
            handleFactory: handleFactory
        )
    }

    public func existingIdFor(_ target: AnyObject) -> Int? {
        guard hasSnapshot else { return nil }
        guard let entry = objectToId[ObjectIdentifier(target)], entry.ref.value === target else {
            return nil
        }
        return entry.id
    }

    public func resolve(_ id: Int) -> AnyObject? {
        idToObject[id]?.value
    }

    private func registerVirtual(
        key: VirtualKey,
        host: AnyObject,
        child: AnyObject?,
        handleFactory: () -> any NodeHandle
    ) -> Int {
        if !hasSnapshot { beginSnapshot() }
        if let existing = virtualHandlesByKey[key],
           existing.host.value === host,
           child == nil || existing.child?.value === child {
            return idFor(existing.handle)
        }
        let handle = handleFactory()
        virtualHandlesByKey[key] = VirtualEntry(
            handle: handle,
            host: WeakBox(host),
            child: child.map(WeakBox.init)
        )
        return idFor(handle)
    }
}
