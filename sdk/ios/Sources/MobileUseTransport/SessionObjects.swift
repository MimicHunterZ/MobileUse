#if DEBUG && (!os(iOS) || targetEnvironment(simulator))
import Foundation
#if !MOBILEUSE_SINGLE_MODULE
import MobileUseProtocol
#endif

internal final class SessionObjects: @unchecked Sendable {
    typealias Evaluation = @Sendable (SessionObjects) async throws -> EvalValue

    private struct Pin {
        let target: AnyObject?
        var evaluation: Evaluation?
    }

    private final class Entry {
        weak var value: AnyObject?
        let identifier: ObjectIdentifier
        let handle: String

        init(value: AnyObject, identifier: ObjectIdentifier, handle: String) {
            self.value = value
            self.identifier = identifier
            self.handle = handle
        }
    }

    private let lock = NSLock()
    private var byHandle: [String: Entry] = [:]
    private var byIdentifier: [ObjectIdentifier: Entry] = [:]
    private var pins: [String: Pin] = [:]
    private var insertsSinceSweep = 0

    internal init() {}

    internal func handle(for object: AnyObject) -> String {
        lock.lock()
        defer { lock.unlock() }

        let id = ObjectIdentifier(object)
        if let existing = byIdentifier[id] {
            if existing.value === object {
                return existing.handle
            }
            byHandle.removeValue(forKey: existing.handle)
            byIdentifier.removeValue(forKey: id)
        }

        insertsSinceSweep += 1
        if insertsSinceSweep >= 64 {
            sweepDeadLocked()
        }

        let handle = "obj_" + UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased()
        let entry = Entry(value: object, identifier: id, handle: handle)
        byHandle[handle] = entry
        byIdentifier[id] = entry
        return handle
    }

    internal func resolve(_ handle: String) -> AnyObject? {
        lock.lock()
        defer { lock.unlock() }

        guard let entry = byHandle[handle] else { return nil }
        guard let value = entry.value else {
            byHandle.removeValue(forKey: handle)
            if byIdentifier[entry.identifier] === entry {
                byIdentifier.removeValue(forKey: entry.identifier)
            }
            return nil
        }
        return value
    }

    internal func pin(_ object: AnyObject?) -> (pinId: String, address: String?) {
        let pinId = UUID().uuidString.lowercased()
        lock.withLock { pins[pinId] = Pin(target: object) }
        let address = object.map {
            "0x" + String(UInt(bitPattern: Unmanaged.passUnretained($0).toOpaque()), radix: 16)
        }
        return (pinId, address)
    }

    internal func register(_ evaluation: @escaping Evaluation, pinId: String) -> Bool {
        lock.withLock {
            guard let pin = pins[pinId], pin.evaluation == nil else { return false }
            pins[pinId]?.evaluation = evaluation
            return true
        }
    }

    internal func takeEvaluation(pinId: String) -> Evaluation? {
        let pin: Pin? = lock.withLock {
            guard pins[pinId]?.evaluation != nil else { return nil }
            return pins.removeValue(forKey: pinId)
        }
        return pin?.evaluation
    }

    internal func release(pinId: String) -> Bool {
        lock.withLock { pins.removeValue(forKey: pinId) } != nil
    }

    internal func clear() {
        // Captured application objects may run deinitializers as the last reference drops.
        var released: [String: Pin] = [:]
        lock.withLock {
            byHandle.removeAll()
            byIdentifier.removeAll()
            swap(&released, &pins)
            insertsSinceSweep = 0
        }
    }

    internal static func isValidHandleFormat(_ handle: String) -> Bool {
        guard handle.utf8.count == 36, handle.hasPrefix("obj_") else { return false }
        for byte in handle.utf8.dropFirst(4) {
            let isDigit = byte >= 0x30 && byte <= 0x39
            let isLowerHex = byte >= 0x61 && byte <= 0x66
            if !isDigit && !isLowerHex { return false }
        }
        return true
    }

    private func sweepDeadLocked() {
        insertsSinceSweep = 0
        for (handle, entry) in byHandle where entry.value == nil {
            byHandle.removeValue(forKey: handle)
            if byIdentifier[entry.identifier] === entry {
                byIdentifier.removeValue(forKey: entry.identifier)
            }
        }
    }
}
#endif
