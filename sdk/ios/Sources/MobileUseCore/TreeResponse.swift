#if DEBUG && (os(macOS) || (os(iOS) && targetEnvironment(simulator)))
import Foundation
import MobileUseProtocol

private struct FastJsonWriter {
    var bytes: [UInt8]

    init(capacity: Int = 65536) {
        bytes = []
        bytes.reserveCapacity(capacity)
    }

    mutating func raw(_ s: StaticString) {
        s.withUTF8Buffer { bytes.append(contentsOf: $0) }
    }

    mutating func byte(_ b: UInt8) {
        bytes.append(b)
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

    mutating func jsonValue(_ value: JsonValue) throws {
        switch value {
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
            for (i, item) in items.enumerated() {
                if i > 0 { byte(0x2C) }
                try jsonValue(item)
            }
            byte(0x5D)
        case .object(let dict):
            byte(0x7B)
            var first = true
            for (k, v) in dict {
                if !first { byte(0x2C) }
                first = false
                string(k)
                byte(0x3A)
                try jsonValue(v)
            }
            byte(0x7D)
        }
    }

    mutating func point(_ p: Point) throws {
        raw(#"{"x":"#)
        try double(p.x)
        raw(#","y":"#)
        try double(p.y)
        byte(0x7D)
    }

    mutating func rect(_ r: Rect) throws {
        raw(#"{"x":"#)
        try double(r.x)
        raw(#","y":"#)
        try double(r.y)
        raw(#","width":"#)
        try double(r.width)
        raw(#","height":"#)
        try double(r.height)
        byte(0x7D)
    }

    mutating func screen(_ s: ScreenInfo) throws {
        raw(#"{"width":"#)
        int(s.width)
        raw(#","height":"#)
        int(s.height)
        raw(#","unit":"#)
        string(s.unit.rawValue)
        raw(#","scale":"#)
        try double(s.scale)
        raw(#","rotation":"#)
        int(s.rotation)
        if let origin = s.windowOrigin {
            raw(#","windowOrigin":"#)
            try point(origin)
        }
        if let focus = s.hasWindowFocus {
            raw(#","hasWindowFocus":"#)
            bool(focus)
        }
        byte(0x7D)
    }

    mutating func state(_ s: NodeState) {
        raw(#"{"enabled":"#)
        bool(s.enabled)
        if let v = s.checked { raw(#","checked":"#); bool(v) }
        if let v = s.selected { raw(#","selected":"#); bool(v) }
        if let v = s.focused { raw(#","focused":"#); bool(v) }
        if let v = s.scrollable { raw(#","scrollable":"#); bool(v) }
        byte(0x7D)
    }

    mutating func visibility(_ v: NodeVisibility) {
        switch v {
        case .hidden:
            raw(#"{"kind":"hidden"}"#)
        case .offscreen(let off):
            raw(#"{"kind":"offscreen""#)
            if let dir = off.direction {
                raw(#","direction":"#)
                string(dir.rawValue)
            }
            byte(0x7D)
        case .blocked(let blk):
            raw(#"{"kind":"blocked","byId":"#)
            int(blk.byId)
            raw(#","byName":"#)
            string(blk.byName)
            if let inferred = blk.inferred {
                raw(#","inferred":"#)
                bool(inferred)
            }
            byte(0x7D)
        }
    }

    mutating func nodeOpen(_ node: RawNode) throws {
        raw(#"{"id":"#)
        int(node.id)
        raw(#","className":"#)
        string(node.className)
        raw(#","simpleName":"#)
        string(node.simpleName)
        if let v = node.role { raw(#","role":"#); string(v) }
        if let v = node.text { raw(#","text":"#); string(v) }
        if let v = node.label { raw(#","label":"#); string(v) }
        if let v = node.hint { raw(#","hint":"#); string(v) }
        if let v = node.value { raw(#","value":"#); string(v) }
        if let v = node.testId { raw(#","testId":"#); string(v) }
        raw(#","bounds":"#)
        try rect(node.bounds)
        raw(#","state":"#)
        state(node.state)
        if let vis = node.visibility {
            raw(#","visibility":"#)
            visibility(vis)
        }
        raw(#","actions":["#)
        for (i, action) in node.actions.enumerated() {
            if i > 0 { byte(0x2C) }
            string(action.rawValue)
        }
        raw(#"],"origin":"#)
        string(node.origin)
        if let v = node.source { raw(#","source":"#); string(v) }
        if let ext = node.ext {
            raw(#","ext":{"#)
            var first = true
            for (k, v) in ext {
                if !first { byte(0x2C) }
                first = false
                string(k)
                byte(0x3A)
                try jsonValue(v)
            }
            byte(0x7D)
        }
    }

    mutating func pageOpen(_ page: PageNode) {
        raw(#"{"id":"#)
        int(page.id)
        raw(#","className":"#)
        string(page.className)
        raw(#","simpleName":"#)
        string(page.simpleName)
        if let rootId = page.rootId {
            raw(#","rootId":"#)
            int(rootId)
        }
    }
}

package func encodeTreeResponse(id: String, result: UiGetTreeResult) throws -> Data {
    var writer = FastJsonWriter(capacity: max(65536, (result.maxLocalId ?? 0) * 280))
    writer.raw(#"{"id":"#)
    writer.string(id)
    writer.raw(#","result":{"screen":"#)
    try writer.screen(result.screen)
    if let maxLocalId = result.maxLocalId {
        writer.raw(#","maxLocalId":"#)
        writer.int(maxLocalId)
    }
    if let truncated = result.truncated {
        writer.raw(#","truncated":"#)
        writer.bool(truncated)
    }

    // Iterative traversal avoids exhausting the worker stack on deeply nested SwiftUI pages.
    func appendForest<Node>(
        _ nodes: [Node],
        children: KeyPath<Node, [Node]?>,
        writeOpen: (inout FastJsonWriter, Node) throws -> Void
    ) throws {
        var stack = [nodes[...]]
        writer.byte(0x5B)
        while var siblings = stack.popLast() {
            try Task.checkCancellation()
            guard let node = siblings.first else {
                writer.byte(0x5D)
                if !stack.isEmpty { writer.byte(0x7D) }
                continue
            }
            if siblings.startIndex > 0 { writer.byte(0x2C) }
            siblings.removeFirst()
            stack.append(siblings)
            try writeOpen(&writer, node)
            if let nested = node[keyPath: children] {
                writer.raw(#","children":["#)
                stack.append(nested[...])
            } else {
                writer.byte(0x7D)
            }
        }
    }

    writer.raw(#","roots":"#)
    try appendForest(result.roots, children: \.children) { w, node in
        try w.nodeOpen(node)
    }
    if let pages = result.pages {
        writer.raw(#","pages":"#)
        try appendForest(pages, children: \.children) { w, page in
            w.pageOpen(page)
        }
    }
    writer.raw("}}")
    return Data(writer.bytes)
}
#endif
