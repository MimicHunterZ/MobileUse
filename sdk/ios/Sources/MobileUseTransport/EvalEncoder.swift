#if DEBUG && (!os(iOS) || targetEnvironment(simulator))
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
        map { $0 as Any }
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

private protocol AnySequenceCollection: Sequence {}

extension Array: AnySequenceCollection {}
extension ArraySlice: AnySequenceCollection {}
extension ContiguousArray: AnySequenceCollection {}
extension Set: AnySequenceCollection {}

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

internal struct EvalEncoder {
    private static let maxSafeInt64: Int64 = 9_007_199_254_740_991
    private static let minSafeInt64: Int64 = -9_007_199_254_740_991
    private static let maxSafeDecimal = Decimal(maxSafeInt64)
    private static let minSafeDecimal = Decimal(minSafeInt64)

    private let objects: SessionObjects

    internal init(objects: SessionObjects) {
        self.objects = objects
    }

    internal func encodeValue(_ root: Any?) -> EvalValue {
        typealias Tree = JsonTree<Any, EvalData>
        var activePath: Set<ObjectIdentifier> = []
        var handles: [String] = []
        var seenHandles: Set<String> = []

        func handle(_ object: AnyObject) -> Tree {
            let id = objects.handle(for: object)
            if seenHandles.insert(id).inserted { handles.append(id) }
            return .scalar(.handle(EvalHandle(handle: id, type: Self.typeName(of: object))))
        }

        func container(_ children: [Any], owner: AnyObject? = nil, keys: [String]? = nil) -> Tree {
            let id = owner.map(ObjectIdentifier.init)
            if let id, let owner, !activePath.insert(id).inserted { return handle(owner) }
            return .children(children) { values in
                if let id { activePath.remove(id) }
                if let keys { return .object(Dictionary(uniqueKeysWithValues: zip(keys, values))) }
                return .array(Array(values))
            }
        }

        func dictionary(_ entries: [(Any, Any)], owner: AnyObject? = nil) -> Tree {
            // Preserve enumeration order for handles, including maps encoded as key/value pairs.
            if let keys = Self.uniqueStringKeys(entries) {
                return container(entries.map(\.1), owner: owner, keys: keys)
            }
            return container(entries.map { [$0.0, $0.1] }, owner: owner)
        }

        let result = Tree.map(root as Any) { raw in
            guard let value = Self.unwrap(raw) else { return .scalar(.null) }
            if type(of: value) is AnyClass {
                let object = value as AnyObject
                if object is NSNull { return .scalar(.null) }
                if let num = object as? NSNumber { return .scalar(Self.encodeNSNumber(num)) }
                if let str = object as? NSString { return .scalar(.string(str as String)) }
                if let entries = Self.referenceMapEntries(object) { return dictionary(entries, owner: object) }
                if let items = Self.referenceSequenceElements(object) { return container(items, owner: object) }
                return handle(object)
            }
            if let scalar = Self.encodeValueScalar(value) { return .scalar(scalar) }
            if let dict = value as? any AnyDictionary { return dictionary(dict.collectEntries()) }
            if let seq = value as? any AnySequenceCollection { return container(seq.map { $0 as Any }) }
            return .scalar(.summary(EvalValueSummary(
                type: Self.typeName(of: value),
                description: String(describing: value)
            )))
        }
        return EvalValue(value: result, handles: handles)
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
            return dict.map { ($0.key, $0.value) }
        }
        if let table = object as? NSMapTable<AnyObject, AnyObject> {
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
        if let table = object as? NSHashTable<AnyObject> {
            guard ObjectPointerSignature.shared.matches(table.pointerFunctions) else {
                return nil
            }
            return table.allObjects
        }
        return nil
    }

    private static func encodeValueScalar(_ value: Any) -> EvalData? {
        if value is Void { return .null }
        if type(of: value) == Bool.self, let b = value as? Bool { return .bool(b) }
        if let s = value as? String { return .string(s) }
        if let sub = value as? Substring { return .string(String(sub)) }
        if let ch = value as? Character { return .string(String(ch)) }
        if let n = value as? Int { return encodeInteger(n) }
        if let n = value as? Int8 { return .int(Int64(n)) }
        if let n = value as? Int16 { return .int(Int64(n)) }
        if let n = value as? Int32 { return .int(Int64(n)) }
        if let n = value as? Int64 { return encodeInteger(n) }
        if let u = value as? UInt { return encodeInteger(u) }
        if let u = value as? UInt8 { return .int(Int64(u)) }
        if let u = value as? UInt16 { return .int(Int64(u)) }
        if let u = value as? UInt32 { return .int(Int64(u)) }
        if let u = value as? UInt64 { return encodeInteger(u) }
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

    private static func encodeNSNumber(_ num: NSNumber) -> EvalData {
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
            return encodeInteger(num.uint64Value)
        default:
            return encodeInteger(num.int64Value)
        }
    }

    private static func encodeDecimalNumber(_ num: NSDecimalNumber) -> EvalData {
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

    private static func encodeInteger(_ value: some FixedWidthInteger) -> EvalData {
        guard let number = Int64(exactly: value), (minSafeInt64...maxSafeInt64).contains(number) else {
            return .string(String(value))
        }
        return .int(number)
    }

    private static func encodeDouble(_ value: Double) -> EvalData {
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
