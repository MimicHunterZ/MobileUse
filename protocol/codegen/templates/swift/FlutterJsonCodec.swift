private enum FlutterJsonCodec {
    static func parse(_ json: String) throws -> FlutterJsonValue {
        do {
            return try JSONDecoder().decode(FlutterJsonValue.self, from: Data(json.utf8))
        } catch {
            throw FlutterDecodeError("Invalid Flutter bridge JSON")
        }
    }

    static func quote(_ value: String) -> String {
        var out = "\""
        for scalar in value.unicodeScalars {
            switch scalar.value {
            case 0x22:
                out.append("\\\"")
            case 0x5C:
                out.append("\\\\")
            case 0x08:
                out.append("\\b")
            case 0x0C:
                out.append("\\f")
            case 0x0A:
                out.append("\\n")
            case 0x0D:
                out.append("\\r")
            case 0x09:
                out.append("\\t")
            case 0x00..<0x20:
                let hex = String(scalar.value, radix: 16)
                out.append("\\u" + String(repeating: "0", count: max(0, 4 - hex.count)) + hex)
            default:
                out.unicodeScalars.append(scalar)
            }
        }
        out.append("\"")
        return out
    }

    // @generated JSON primitives
}
