#if DEBUG && (!os(iOS) || targetEnvironment(simulator))
import Foundation

internal final class SessionObjects: @unchecked Sendable {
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
    private var pins: [String: AnyObject] = [:]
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

    internal func pin(_ object: AnyObject) -> (pinId: String, address: String) {
        lock.lock()
        defer { lock.unlock() }

        let pinId = UUID().uuidString.lowercased()
        pins[pinId] = object
        let raw = UInt(bitPattern: Unmanaged.passUnretained(object).toOpaque())
        return (pinId, "0x" + String(raw, radix: 16))
    }

    internal func release(pinId: String) -> Bool {
        lock.lock()
        defer { lock.unlock() }

        return pins.removeValue(forKey: pinId) != nil
    }

    internal func clear() {
        lock.lock()
        defer { lock.unlock() }

        byHandle.removeAll()
        byIdentifier.removeAll()
        pins.removeAll()
        insertsSinceSweep = 0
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
