import Foundation

public struct JsonStreamWriter {
    public private(set) var bytes: [UInt8]

    public init(capacity: Int = 65536) {
        bytes = []
        bytes.reserveCapacity(capacity)
    }

    public mutating func raw(_ s: StaticString) {
        s.withUTF8Buffer { bytes.append(contentsOf: $0) }
    }

    public mutating func byte(_ b: UInt8) {
        bytes.append(b)
    }

    public mutating func bool(_ value: Bool) {
        if value { raw("true") } else { raw("false") }
    }

    public mutating func int(_ value: Int) {
        int64(Int64(value))
    }

    public mutating func int64(_ value: Int64) {
        if value == 0 {
            bytes.append(0x30)
            return
        }
        var magnitude: UInt64
        if value < 0 {
            bytes.append(0x2D)
            magnitude = value == Int64.min ? UInt64(Int64.max) + 1 : UInt64(-value)
        } else {
            magnitude = UInt64(value)
        }
        var digits = (
            UInt8(0), UInt8(0), UInt8(0), UInt8(0), UInt8(0),
            UInt8(0), UInt8(0), UInt8(0), UInt8(0), UInt8(0),
            UInt8(0), UInt8(0), UInt8(0), UInt8(0), UInt8(0),
            UInt8(0), UInt8(0), UInt8(0), UInt8(0), UInt8(0)
        )
        withUnsafeMutableBytes(of: &digits) { buf in
            var idx = 20
            while magnitude > 0 {
                idx -= 1
                buf[idx] = UInt8(0x30 + (magnitude % 10))
                magnitude /= 10
            }
            bytes.append(contentsOf: buf[idx..<20])
        }
    }

    public mutating func double(_ value: Double) throws {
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

    public mutating func string(_ value: String) {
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

    private enum ValueStep {
        case value(JsonValue)
        case closeArray
        case closeObject
        case comma
        case objectKey(String)
    }

    public mutating func jsonValue(_ root: JsonValue) throws {
        var stack: [ValueStep] = [.value(root)]
        while let step = stack.popLast() {
            switch step {
            case .comma:
                byte(0x2C)
            case .closeArray:
                byte(0x5D)
            case .closeObject:
                byte(0x7D)
            case .objectKey(let key):
                string(key)
                byte(0x3A)
            case .value(let current):
                switch current {
                case .null:
                    raw("null")
                case .bool(let b):
                    bool(b)
                case .int(let n):
                    int64(n)
                case .double(let d):
                    try double(d)
                case .string(let s):
                    string(s)
                case .array(let items):
                    byte(0x5B)
                    if items.isEmpty {
                        byte(0x5D)
                        continue
                    }
                    stack.append(.closeArray)
                    for i in stride(from: items.count - 1, through: 0, by: -1) {
                        stack.append(.value(items[i]))
                        if i > 0 { stack.append(.comma) }
                    }
                case .object(let dict):
                    byte(0x7B)
                    if dict.isEmpty {
                        byte(0x7D)
                        continue
                    }
                    stack.append(.closeObject)
                    let pairs = Array(dict)
                    for i in stride(from: pairs.count - 1, through: 0, by: -1) {
                        stack.append(.value(pairs[i].value))
                        stack.append(.objectKey(pairs[i].key))
                        if i > 0 { stack.append(.comma) }
                    }
                }
            }
        }
    }

    public mutating func jsonObject(_ dict: [String: JsonValue]) throws {
        try jsonValue(.object(dict))
    }

    // Iterative traversal avoids exhausting the worker stack on deeply nested trees.
    public mutating func writeForest<Node>(
        _ nodes: [Node],
        children: KeyPath<Node, [Node]?>,
        childrenPrefix: StaticString,
        writeHeader: (inout JsonStreamWriter, Node) throws -> Void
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
            try writeHeader(&self, node)
            if let nested = node[keyPath: children] {
                raw(childrenPrefix)
                stack.append(nested[...])
            } else {
                byte(0x7D)
            }
        }
    }
}

public func encodeRpcSuccessResponse(
    id: String,
    capacity: Int = 65536,
    writeResult: (inout JsonStreamWriter) throws -> Void
) throws -> Data {
    var writer = JsonStreamWriter(capacity: capacity)
    writer.raw(#"{"id":"#)
    writer.string(id)
    writer.raw(#","result":"#)
    try writeResult(&writer)
    writer.byte(0x7D)
    return Data(writer.bytes)
}
