#if DEBUG
import CoreFoundation
import CoreGraphics
import Foundation
#if !MOBILEUSE_SINGLE_MODULE
import MobileUseProtocol
#endif

private protocol AnyOptional {
    var unwrappedOptional: Any? { get }
}

extension Optional: AnyOptional {
    var unwrappedOptional: Any? {
        switch self {
        case .some(let wrapped):
            if let inner = wrapped as? any AnyOptional {
                return inner.unwrappedOptional
            }
            return wrapped
        case .none:
            return nil
        }
    }
}

private protocol AnyDictionary {
    func collectEntries() -> [(Any, Any)]
}

extension Dictionary: AnyDictionary {
    func collectEntries() -> [(Any, Any)] {
        map { ($0.key as Any, $0.value as Any) }
    }
}

private protocol AnySequenceCollection {
    func collectElements() -> [Any]
}

extension Array: AnySequenceCollection {
    func collectElements() -> [Any] { map { $0 as Any } }
}

extension ArraySlice: AnySequenceCollection {
    func collectElements() -> [Any] { map { $0 as Any } }
}

extension ContiguousArray: AnySequenceCollection {
    func collectElements() -> [Any] { map { $0 as Any } }
}

extension Set: AnySequenceCollection {
    func collectElements() -> [Any] { map { $0 as Any } }
}

@objc private protocol WeakBarrierReadable {
    var usesWeakReadAndWriteBarriers: Bool { get }
}

private struct ObjectPointerSignature: Sendable {
    let description: UInt
    let objectHash: UInt
    let objectEqual: UInt
    let pointerHash: UInt
    let pointerEqual: UInt
    let strongAcquire: UInt
    let strongRelinquish: UInt

    static let shared: ObjectPointerSignature = {
        let strongObj = NSPointerFunctions(options: [.strongMemory, .objectPersonality])
        let strongPtr = NSPointerFunctions(options: [.strongMemory, .objectPointerPersonality])
        return ObjectPointerSignature(
            description: rawAddress(strongObj.descriptionFunction),
            objectHash: rawAddress(strongObj.hashFunction),
            objectEqual: rawAddress(strongObj.isEqualFunction),
            pointerHash: rawAddress(strongPtr.hashFunction),
            pointerEqual: rawAddress(strongPtr.isEqualFunction),
            strongAcquire: rawAddress(strongObj.acquireFunction),
            strongRelinquish: rawAddress(strongObj.relinquishFunction)
        )
    }()

    private static func rawAddress<T>(_ fn: T?) -> UInt {
        guard let fn else { return 0 }
        return UInt(bitPattern: unsafeBitCast(fn, to: UnsafeRawPointer.self))
    }

    func matches(_ pointerFunctions: NSPointerFunctions) -> Bool {
        guard description != 0, Self.rawAddress(pointerFunctions.descriptionFunction) == description else {
            return false
        }
        let hash = Self.rawAddress(pointerFunctions.hashFunction)
        let equal = Self.rawAddress(pointerFunctions.isEqualFunction)
        let matchesObjectPersonality =
            (hash == objectHash && equal == objectEqual) ||
            (hash == pointerHash && equal == pointerEqual)
        guard matchesObjectPersonality else {
            return false
        }
        let acquire = Self.rawAddress(pointerFunctions.acquireFunction)
        let relinquish = Self.rawAddress(pointerFunctions.relinquishFunction)
        if acquire == strongAcquire && relinquish == strongRelinquish {
            return true
        }
        if acquire == 0 && relinquish == 0,
           pointerFunctions.responds(to: #selector(getter: WeakBarrierReadable.usesWeakReadAndWriteBarriers)) {
            return (pointerFunctions as AnyObject).usesWeakReadAndWriteBarriers
        }
        return false
    }
}

package struct EvalEncoder {
    private static let maxSafeInt64: Int64 = 9_007_199_254_740_991
    private static let minSafeInt64: Int64 = -9_007_199_254_740_991
    private static let maxSafeUInt64: UInt64 = 9_007_199_254_740_991
    private static let maxSafeDecimal = Decimal(maxSafeInt64)
    private static let minSafeDecimal = Decimal(minSafeInt64)

    private enum Frame {
        case enter(Any?)
        case exitObject(ObjectIdentifier)
        case finishArray(Int)
        case finishMapObject([String])
        case finishMapPairs(Int)
    }

    private let objects: SessionObjects

    package init(objects: SessionObjects) {
        self.objects = objects
    }

    package func encodeValue(_ root: Any?) -> EvalValue {
        EvalValue(value: encode(root))
    }

    package func encode(_ root: Any?) -> JsonValue {
        var frames: [Frame] = [.enter(root)]
        var results: [JsonValue] = []
        var activePath: Set<ObjectIdentifier> = []

        while let frame = frames.popLast() {
            switch frame {
            case .exitObject(let id):
                activePath.remove(id)
            case .finishArray(let count):
                if count == 0 {
                    results.append(.array([]))
                } else {
                    let items = Array(results.suffix(count))
                    results.removeLast(count)
                    results.append(.array(items))
                }
            case .finishMapObject(let keys):
                if keys.isEmpty {
                    results.append(.object([:]))
                } else {
                    let values = results.suffix(keys.count)
                    var dict = [String: JsonValue](minimumCapacity: keys.count)
                    for (key, val) in zip(keys, values) {
                        dict[key] = val
                    }
                    results.removeLast(keys.count)
                    results.append(.object(dict))
                }
            case .finishMapPairs(let count):
                if count == 0 {
                    results.append(.array([]))
                } else {
                    let flat = Array(results.suffix(count * 2))
                    results.removeLast(count * 2)
                    var pairs: [JsonValue] = []
                    pairs.reserveCapacity(count)
                    var index = 0
                    while index < flat.count {
                        pairs.append(.array([flat[index], flat[index + 1]]))
                        index += 2
                    }
                    results.append(.array(pairs))
                }
            case .enter(let raw):
                guard let value = Self.unwrap(raw) else {
                    results.append(.null)
                    continue
                }

                if type(of: value) is AnyClass {
                    let object = value as AnyObject
                    if object is NSNull {
                        results.append(.null)
                    } else if let num = object as? NSNumber {
                        results.append(Self.encodeNSNumber(num))
                    } else if let str = object as? NSString {
                        results.append(.string(str as String))
                    } else if let entries = Self.referenceMapEntries(object) {
                        enterReferenceContainer(object, activePath: &activePath, frames: &frames, results: &results) {
                            pushEntries(entries, into: &$0)
                        }
                    } else if let items = Self.referenceSequenceElements(object) {
                        enterReferenceContainer(object, activePath: &activePath, frames: &frames, results: &results) {
                            pushElements(items, into: &$0)
                        }
                    } else {
                        results.append(handleValue(for: object))
                    }
                    continue
                }

                if let scalar = Self.encodeValueScalar(value) {
                    results.append(scalar)
                } else if let dict = value as? any AnyDictionary {
                    pushEntries(dict.collectEntries(), into: &frames)
                } else if let seq = value as? any AnySequenceCollection {
                    pushElements(seq.collectElements(), into: &frames)
                } else {
                    let summary = EvalValueSummary(
                        type: Self.typeName(of: value),
                        description: String(describing: value)
                    )
                    results.append(summary.jsonValue)
                }
            }
        }

        return results.last ?? .null
    }

    private func pushElements(_ items: [Any], into frames: inout [Frame]) {
        frames.append(.finishArray(items.count))
        for index in stride(from: items.count - 1, through: 0, by: -1) {
            frames.append(.enter(items[index]))
        }
    }

    private func pushEntries(_ entries: [(Any, Any)], into frames: inout [Frame]) {
        if let keys = Self.uniqueStringKeys(entries) {
            frames.append(.finishMapObject(keys))
            for index in stride(from: entries.count - 1, through: 0, by: -1) {
                frames.append(.enter(entries[index].1))
            }
        } else {
            frames.append(.finishMapPairs(entries.count))
            for index in stride(from: entries.count - 1, through: 0, by: -1) {
                frames.append(.enter(entries[index].1))
                frames.append(.enter(entries[index].0))
            }
        }
    }

    private func enterReferenceContainer(
        _ object: AnyObject,
        activePath: inout Set<ObjectIdentifier>,
        frames: inout [Frame],
        results: inout [JsonValue],
        push: (inout [Frame]) -> Void
    ) {
        let id = ObjectIdentifier(object)
        guard activePath.insert(id).inserted else {
            results.append(handleValue(for: object))
            return
        }
        frames.append(.exitObject(id))
        push(&frames)
    }

    private func handleValue(for object: AnyObject) -> JsonValue {
        EvalHandle(handle: objects.handle(for: object), type: Self.typeName(of: object)).jsonValue
    }

    private static func unwrap(_ raw: Any?) -> Any? {
        var candidate = raw
        while let current = candidate {
            if let opt = current as? any AnyOptional {
                candidate = opt.unwrappedOptional
            } else if type(of: current) == AnyHashable.self, let hashable = current as? AnyHashable {
                candidate = hashable.base
            } else {
                break
            }
        }
        return candidate
    }

    private static func uniqueStringKeys(_ entries: [(Any, Any)]) -> [String]? {
        var keys: [String] = []
        keys.reserveCapacity(entries.count)
        var seen = Set<String>(minimumCapacity: entries.count)
        for (rawKey, _) in entries {
            guard let key = unwrap(rawKey), let str = stringKey(key), seen.insert(str).inserted else {
                return nil
            }
            keys.append(str)
        }
        return keys
    }

    private static func stringKey(_ key: Any) -> String? {
        if type(of: key) is AnyClass {
            return (key as? NSString).map { $0 as String }
        }
        if let s = key as? String { return s }
        if let sub = key as? Substring { return String(sub) }
        return nil
    }

    private static func referenceMapEntries(_ object: AnyObject) -> [(Any, Any)]? {
        if let dict = object as? NSDictionary {
            var entries: [(Any, Any)] = []
            entries.reserveCapacity(dict.count)
            for (key, val) in dict {
                entries.append((key, val))
            }
            return entries
        }
        if let mapClass = NSClassFromString("NSMapTable"),
           (object as? NSObject)?.isKind(of: mapClass) == true {
            let table = unsafeDowncast(object, to: NSMapTable<AnyObject, AnyObject>.self)
            guard ObjectPointerSignature.shared.matches(table.keyPointerFunctions),
                  ObjectPointerSignature.shared.matches(table.valuePointerFunctions) else {
                return nil
            }
            var entries: [(Any, Any)] = []
            let enumerator = table.keyEnumerator()
            while let key = enumerator.nextObject() {
                let objKey = key as AnyObject
                if let val = table.object(forKey: objKey) {
                    entries.append((key, val))
                }
            }
            return entries
        }
        return nil
    }

    private static func referenceSequenceElements(_ object: AnyObject) -> [Any]? {
        if let array = object as? NSArray {
            return array.map { $0 }
        }
        if let ordered = object as? NSOrderedSet {
            return ordered.array
        }
        if let set = object as? NSSet {
            return set.allObjects
        }
        if let hashClass = NSClassFromString("NSHashTable"),
           (object as? NSObject)?.isKind(of: hashClass) == true {
            let table = unsafeDowncast(object, to: NSHashTable<AnyObject>.self)
            guard ObjectPointerSignature.shared.matches(table.pointerFunctions) else {
                return nil
            }
            return table.allObjects
        }
        return nil
    }

    private static func encodeValueScalar(_ value: Any) -> JsonValue? {
        if value is Void { return .null }
        if type(of: value) == Bool.self, let b = value as? Bool { return .bool(b) }
        if let s = value as? String { return .string(s) }
        if let sub = value as? Substring { return .string(String(sub)) }
        if let ch = value as? Character { return .string(String(ch)) }
        if let n = value as? Int { return encodeInt64(Int64(n)) }
        if let n = value as? Int8 { return .int(Int64(n)) }
        if let n = value as? Int16 { return .int(Int64(n)) }
        if let n = value as? Int32 { return .int(Int64(n)) }
        if let n = value as? Int64 { return encodeInt64(n) }
        if let u = value as? UInt { return encodeUInt64(UInt64(u)) }
        if let u = value as? UInt8 { return .int(Int64(u)) }
        if let u = value as? UInt16 { return .int(Int64(u)) }
        if let u = value as? UInt32 { return .int(Int64(u)) }
        if let u = value as? UInt64 { return encodeUInt64(u) }
        if let d = value as? Double { return encodeDouble(d) }
        if let f = value as? Float { return encodeDouble(Double(f)) }
        #if arch(arm64)
        if #available(iOS 14.0, macOS 11.0, *), let f16 = value as? Float16 {
            return encodeDouble(Double(f16))
        }
        #endif
        if let cg = value as? CGFloat { return encodeDouble(Double(cg)) }
        return nil
    }

    private static func encodeNSNumber(_ num: NSNumber) -> JsonValue {
        if CFGetTypeID(num) == CFBooleanGetTypeID() {
            return .bool(num.boolValue)
        }
        if let decimal = num as? NSDecimalNumber {
            return encodeDecimalNumber(decimal)
        }
        switch num.objCType.pointee {
        case CChar(UInt8(ascii: "f")), CChar(UInt8(ascii: "d")):
            return encodeDouble(num.doubleValue)
        case CChar(UInt8(ascii: "I")), CChar(UInt8(ascii: "L")), CChar(UInt8(ascii: "Q")):
            return encodeUInt64(num.uint64Value)
        default:
            return encodeInt64(num.int64Value)
        }
    }

    private static func encodeDecimalNumber(_ num: NSDecimalNumber) -> JsonValue {
        var value = num.decimalValue
        if value.isNaN {
            return .string("NaN")
        }
        var rounded = Decimal()
        NSDecimalRound(&rounded, &value, 0, .plain)
        if rounded == value {
            if value > maxSafeDecimal || value < minSafeDecimal {
                return .string(NSDecimalString(&rounded, nil))
            }
            return .int(NSDecimalNumber(decimal: rounded).int64Value)
        }
        return encodeDouble(num.doubleValue)
    }

    private static func encodeInt64(_ value: Int64) -> JsonValue {
        if value >= minSafeInt64 && value <= maxSafeInt64 {
            return .int(value)
        }
        return .string(String(value))
    }

    private static func encodeUInt64(_ value: UInt64) -> JsonValue {
        if value <= maxSafeUInt64 {
            return .int(Int64(value))
        }
        return .string(String(value))
    }

    private static func encodeDouble(_ value: Double) -> JsonValue {
        if value.isFinite {
            return .double(value)
        }
        if value.isNaN {
            return .string("NaN")
        }
        return .string(value > 0 ? "Infinity" : "-Infinity")
    }

    private static func typeName(of value: Any) -> String {
        let raw = String(reflecting: type(of: value))
        if raw.hasPrefix("__C.") {
            return String(raw.dropFirst(4))
        }
        return raw
    }
}
#endif
