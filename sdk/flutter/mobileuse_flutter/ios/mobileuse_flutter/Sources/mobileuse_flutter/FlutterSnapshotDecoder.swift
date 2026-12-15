#if DEBUG && (os(macOS) || (os(iOS) && targetEnvironment(simulator)))
import Foundation
#if !MOBILEUSE_SINGLE_MODULE
import MobileUse
#endif

enum FlutterSnapshotDecoder {
    static func decode(from data: Data, includeHidden: Bool) throws -> [RawNode] {
        guard let rows = try JSONSerialization.jsonObject(with: data) as? [[String: Any]] else {
            throw CaptureError(.internal, "Invalid Flutter snapshot array")
        }
        var children: [Int: [RawNode]] = [:]
        var seenIds: Set<Int> = []
        for row in rows.reversed() {
            try Task.checkCancellation()
            guard let id = intValue(row["id"]), id > 0, row["children"] == nil else {
                throw CaptureError(.internal, "Invalid Flutter snapshot row")
            }
            guard seenIds.insert(id).inserted else {
                throw CaptureError(.internal, "Duplicate Flutter node id: \(id)")
            }
            let parent: Int
            if let rawParent = row["parentId"], !(rawParent is NSNull) {
                guard let parsedParent = intValue(rawParent) else {
                    throw CaptureError(.internal, "Invalid Flutter parent id")
                }
                parent = parsedParent
            } else if row["parentId"] != nil {
                throw CaptureError(.internal, "Invalid Flutter parent id")
            } else {
                parent = 0
            }
            guard parent >= 0, parent < id else {
                throw CaptureError(.internal, "Invalid Flutter parent id")
            }
            let nested = children.removeValue(forKey: id)
            let node = try decodeSingleNode(row, children: nested.map { Array($0.reversed()) })
            if !includeHidden, case .hidden = node.visibility { continue }
            children[parent, default: []].append(node)
        }
        let roots = children.removeValue(forKey: 0) ?? []
        guard children.isEmpty else {
            throw CaptureError(.internal, "Missing Flutter snapshot parent")
        }
        return Array(roots.reversed())
    }

    private static func decodeSingleNode(_ dict: [String: Any], children: [RawNode]?) throws -> RawNode {
        guard let id = intValue(dict["id"]),
              let className = dict["className"] as? String,
              let simpleName = dict["simpleName"] as? String,
              let origin = dict["origin"] as? String,
              let boundsDict = dict["bounds"] as? [String: Any],
              let bx = doubleFromAny(boundsDict["x"]),
              let by = doubleFromAny(boundsDict["y"]),
              let bw = doubleFromAny(boundsDict["width"]),
              let bh = doubleFromAny(boundsDict["height"]),
              let stateDict = dict["state"] as? [String: Any],
              let enabled = boolValue(stateDict["enabled"]),
              let actionStrings = dict["actions"] as? [String] else {
            throw CaptureError(.internal, "Malformed Flutter snapshot node")
        }

        let actions = try actionStrings.map { name -> NodeActionKind in
            guard let kind = NodeActionKind(rawValue: name) else {
                throw CaptureError(.internal, "Unknown Flutter action kind: \(name)")
            }
            return kind
        }

        let state = NodeState(
            enabled: enabled,
            checked: boolValue(stateDict["checked"]),
            selected: boolValue(stateDict["selected"]),
            focused: boolValue(stateDict["focused"]),
            scrollable: boolValue(stateDict["scrollable"])
        )

        let visibility: NodeVisibility?
        if let rawVisibility = dict["visibility"], !(rawVisibility is NSNull) {
            guard let visDict = rawVisibility as? [String: Any],
                  let kind = visDict["kind"] as? String else {
                throw CaptureError(.internal, "Malformed Flutter visibility")
            }
            switch kind {
            case "hidden":
                visibility = .hidden(.init())
            case "offscreen":
                let dir = (visDict["direction"] as? String).flatMap(OffscreenDirection.init(rawValue:))
                visibility = .offscreen(.init(direction: dir))
            case "blocked":
                guard let byId = intValue(visDict["byId"]),
                      let byName = visDict["byName"] as? String else {
                    throw CaptureError(.internal, "Malformed Flutter blocked visibility")
                }
                let inferred: Bool?
                if let rawInferred = visDict["inferred"], !(rawInferred is NSNull) {
                    guard let parsed = boolValue(rawInferred) else {
                        throw CaptureError(.internal, "Malformed Flutter blocked visibility")
                    }
                    inferred = parsed
                } else {
                    inferred = nil
                }
                visibility = .blocked(.init(byId: byId, byName: byName, inferred: inferred))
            default:
                throw CaptureError(.internal, "Unknown Flutter visibility kind: \(kind)")
            }
        } else {
            visibility = nil
        }

        let ext: [String: JsonValue]?
        if let extDict = dict["ext"] as? [String: Any], !extDict.isEmpty {
            var converted: [String: JsonValue] = [:]
            converted.reserveCapacity(extDict.count)
            for (k, v) in extDict {
                converted[k] = jsonValue(from: v)
            }
            ext = converted
        } else {
            ext = nil
        }

        return RawNode(
            id: id,
            className: className,
            simpleName: simpleName,
            role: dict["role"] as? String,
            text: dict["text"] as? String,
            label: dict["label"] as? String,
            hint: dict["hint"] as? String,
            value: dict["value"] as? String,
            testId: dict["testId"] as? String,
            bounds: Rect(x: bx, y: by, width: bw, height: bh),
            state: state,
            visibility: visibility,
            actions: actions,
            origin: origin,
            source: dict["source"] as? String,
            ext: ext,
            children: children
        )
    }

    private static func jsonValue(from any: Any) -> JsonValue {
        if any is NSNull { return .null }
        if let str = any as? String { return .string(str) }
        if let num = any as? NSNumber {
            if CFGetTypeID(num) == CFBooleanGetTypeID() {
                return .bool(num.boolValue)
            }
            let doubleVal = num.doubleValue
            if doubleVal.rounded(.towardZero) == doubleVal,
               doubleVal >= Double(Int64.min),
               doubleVal <= Double(Int64.max),
               String(cString: num.objCType) != "d",
               String(cString: num.objCType) != "f" {
                return .int(num.int64Value)
            }
            return .double(doubleVal)
        }
        if let array = any as? [Any] {
            return .array(array.map(jsonValue(from:)))
        }
        if let dict = any as? [String: Any] {
            var out: [String: JsonValue] = [:]
            out.reserveCapacity(dict.count)
            for (k, v) in dict {
                out[k] = jsonValue(from: v)
            }
            return .object(out)
        }
        return .null
    }

    private static func boolValue(_ any: Any?) -> Bool? {
        guard let num = any as? NSNumber, CFGetTypeID(num) == CFBooleanGetTypeID() else { return nil }
        return num.boolValue
    }

    private static func intValue(_ any: Any?) -> Int? {
        guard let num = any as? NSNumber, CFGetTypeID(num) != CFBooleanGetTypeID() else { return nil }
        return num.intValue
    }

    private static func doubleFromAny(_ any: Any?) -> Double? {
        guard let num = any as? NSNumber, CFGetTypeID(num) != CFBooleanGetTypeID() else { return nil }
        return num.doubleValue
    }
}
#endif
