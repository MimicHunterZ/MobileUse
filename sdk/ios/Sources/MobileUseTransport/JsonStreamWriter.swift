#if !os(iOS) || (DEBUG && targetEnvironment(simulator))
import Foundation

struct JsonStreamWriter {
    private(set) var bytes: [UInt8]

    init(capacity: Int) {
        bytes = []
        bytes.reserveCapacity(capacity)
    }

    mutating func raw(_ s: StaticString) {
        s.withUTF8Buffer { bytes.append(contentsOf: $0) }
    }

    mutating func byte(_ b: UInt8) {
        bytes.append(b)
    }

    // Generated callers are at an object boundary. No complete JSON value ends with an opening brace.
    mutating func key(_ prefix: StaticString) {
        if bytes.last != 0x7B { byte(0x2C) }
        raw(prefix)
    }

    mutating func optional<T>(
        _ prefix: StaticString, _ value: T?, _ write: (T, inout Self) throws -> Void
    ) throws {
        guard let value else { return }
        key(prefix)
        try write(value, &self)
    }

    mutating func array<T>(_ items: [T], _ write: (T, inout Self) throws -> Void) throws {
        byte(0x5B)
        for i in items.indices {
            if i > 0 { byte(0x2C) }
            try write(items[i], &self)
        }
        byte(0x5D)
    }

    mutating func bool(_ value: Bool) {
        if value { raw("true") } else { raw("false") }
    }

    mutating func int(_ value: Int) {
        int64(Int64(value))
    }

    mutating func int64(_ value: Int64) {
        if value == 0 {
            bytes.append(0x30)
            return
        }
        bytes.append(contentsOf: String(value).utf8)
    }

    mutating func double(_ value: Double) throws {
        guard value.isFinite else {
            throw EncodingError.invalidValue(
                value,
                EncodingError.Context(codingPath: [], debugDescription: "Non-finite floating point value")
            )
        }
        if value == 0 {
            bytes.append(0x30)
            return
        }
        if value.rounded(.towardZero) == value, value >= -9_007_199_254_740_992, value <= 9_007_199_254_740_992 {
            int64(Int64(value))
            return
        }
        bytes.append(contentsOf: String(value).utf8)
    }

    mutating func string(_ value: String) {
        bytes.append(0x22)
        let utf8 = value.utf8
        var chunkStart = utf8.startIndex
        var idx = chunkStart
        while idx < utf8.endIndex {
            let b = utf8[idx]
            if b < 0x20 || b == 0x22 || b == 0x5C {
                if chunkStart < idx {
                    bytes.append(contentsOf: utf8[chunkStart..<idx])
                }
                switch b {
                case 0x22: raw(#"\""#)
                case 0x5C: raw(#"\\"#)
                case 0x08: raw(#"\b"#)
                case 0x0C: raw(#"\f"#)
                case 0x0A: raw(#"\n"#)
                case 0x0D: raw(#"\r"#)
                case 0x09: raw(#"\t"#)
                default:
                    raw(#"\u00"#)
                    bytes.append(Self.hexDigit(b >> 4))
                    bytes.append(Self.hexDigit(b & 0x0F))
                }
                idx = utf8.index(after: idx)
                chunkStart = idx
            } else {
                idx = utf8.index(after: idx)
            }
        }
        if chunkStart < utf8.endIndex {
            bytes.append(contentsOf: utf8[chunkStart..<utf8.endIndex])
        }
        bytes.append(0x22)
    }

    private static func hexDigit(_ nibble: UInt8) -> UInt8 {
        nibble < 10 ? 0x30 + nibble : 0x57 + nibble
    }

    enum Container<Value> {
        case array([Value])
        case object([String: Value])
    }

    private enum ValueStep<Value> {
        case value(Value)
        case byte(UInt8)
        case objectKey(String)
    }

    mutating func writeTree<Value>(
        _ root: Value,
        _ write: (Value, inout Self) throws -> Container<Value>?
    ) rethrows {
        var stack = [ValueStep.value(root)]
        while let step = stack.popLast() {
            switch step {
            case .byte(let delimiter):
                byte(delimiter)
            case .objectKey(let key):
                string(key)
                byte(0x3A)
            case .value(let item):
                switch try write(item, &self) {
                case nil:
                    continue
                case .array(let items):
                    byte(0x5B)
                    stack.append(.byte(0x5D))
                    for i in items.indices.reversed() {
                        stack.append(.value(items[i]))
                        if i > 0 { stack.append(.byte(0x2C)) }
                    }
                case .object(let fields):
                    byte(0x7B)
                    stack.append(.byte(0x7D))
                    let pairs = Array(fields)
                    for i in pairs.indices.reversed() {
                        stack.append(.value(pairs[i].value))
                        stack.append(.objectKey(pairs[i].key))
                        if i > 0 { stack.append(.byte(0x2C)) }
                    }
                }
            }
        }
    }

    mutating func jsonValue(_ root: JsonValue) throws {
        try writeTree(root) { value, writer in
            switch value {
            case .null:
                writer.raw("null")
            case .bool(let flag):
                writer.bool(flag)
            case .int(let number):
                writer.int64(number)
            case .double(let number):
                try writer.double(number)
            case .string(let text):
                writer.string(text)
            case .array(let items):
                return .array(items)
            case .object(let fields):
                return .object(fields)
            }
            return nil
        }
    }

    mutating func jsonObject(_ dict: [String: JsonValue]) throws {
        try jsonValue(.object(dict))
    }

    // Iterative traversal avoids exhausting the worker stack on deeply nested trees.
    mutating func writeForest<Node>(
        _ nodes: [Node],
        children: KeyPath<Node, [Node]?>,
        childrenPrefix: StaticString,
        writeHeader: (Node, inout JsonStreamWriter) throws -> Void
    ) throws {
        var stack = [nodes[...]]
        byte(0x5B)
        while var siblings = stack.popLast() {
            try Task.checkCancellation()
            guard let node = siblings.first else {
                byte(0x5D)
                if !stack.isEmpty { byte(0x7D) }
                continue
            }
            if siblings.startIndex > 0 { byte(0x2C) }
            siblings.removeFirst()
            stack.append(siblings)
            try writeHeader(node, &self)
            if let nested = node[keyPath: children] {
                raw(childrenPrefix)
                stack.append(nested[...])
            } else {
                byte(0x7D)
            }
        }
    }
}
#endif
