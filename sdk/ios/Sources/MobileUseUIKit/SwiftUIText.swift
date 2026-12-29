#if DEBUG && ((os(iOS) && targetEnvironment(simulator)) || MOBILEUSE_REPLAY)
import Foundation

extension SwiftUIReflection {
    static func resolveText(_ text: Any) -> (text: String, source: String?)? {
        guard let storage = field(text, "storage") else { return nil }
        for child in Mirror(reflecting: storage).children {
            switch child.label {
            case "verbatim":
                if let verbatim = child.value as? String {
                    return (verbatim, nil)
                }
            case "anyTextStorage":
                return resolveAnyTextStorage(child.value)
            default:
                break
            }
        }
        return nil
    }

    private static func resolveAnyTextStorage(_ storage: Any) -> (text: String, source: String?)? {
        var localizedKey: Any?
        var table: String?
        var bundle: Any?
        var firstText: Any?
        var secondText: Any?
        var attributed: Any?
        var resource: Any?
        for child in Mirror(reflecting: storage).children {
            switch child.label {
            case "key": localizedKey = child.value
            case "table": table = unwrapOptional(child.value) as? String
            case "bundle": bundle = unwrapOptional(child.value)
            case "first": firstText = SwiftUIRuntime.text(child.value)
            case "second": secondText = SwiftUIRuntime.text(child.value)
            case "str": attributed = child.value
            case "resource": resource = child.value
            default: break
            }
        }
        if let localizedKey {
            return resolveLocalizedStorage(localizedKey, table: table, bundle: bundle)
        }
        if let firstText, let secondText {
            let lhs = resolveText(firstText)?.text ?? ""
            let rhs = resolveText(secondText)?.text ?? ""
            let combined = lhs + rhs
            return combined.isEmpty ? nil : (combined, nil)
        }
        if let attributed, let string = SwiftUIRuntime.attributedCharacters(attributed) {
            return (string, nil)
        }
        if let resource, let string = SwiftUIRuntime.localizedResource(resource) {
            return (string, "localized")
        }
        return nil
    }

    private static func resolveLocalizedStorage(
        _ localizedKey: Any,
        table: String?,
        bundle: Any?
    ) -> (text: String, source: String?)? {
        var keyString: String?
        var hasFormatting = false
        var rawArguments: Any?
        for child in Mirror(reflecting: localizedKey).children {
            switch child.label {
            case "key": keyString = child.value as? String
            case "hasFormatting": hasFormatting = child.value as? Bool ?? false
            case "arguments": rawArguments = child.value
            default: break
            }
        }
        guard let keyString else { return nil }
        let (template, locale) = SwiftUIRuntime.localization(keyString, table: table, bundle: bundle, storage: localizedKey)
        guard hasFormatting, let rawArguments else {
            return (template, "localizationKey")
        }
        let arguments = Mirror(reflecting: rawArguments).children.compactMap { resolveFormatArgument($0.value) }
        guard !arguments.isEmpty else {
            return (template, "localizationKey")
        }
        let formatted = formatLocalized(template, arguments: arguments, locale: locale)
        return (formatted, "localizationKey")
    }

    private static func resolveFormatArgument(_ argument: Any) -> ResolvedFormatArg? {
        guard let storage = field(argument, "storage") else { return nil }
        for child in Mirror(reflecting: storage).children {
            switch child.label {
            case "value":
                let tuple = Mirror(reflecting: child.value)
                var rawValue: Any?
                var rawFormatter: Any?
                for item in tuple.children {
                    if item.label == ".0" { rawValue = item.value }
                    if item.label == ".1" { rawFormatter = unwrapOptional(item.value) }
                }
                guard let value = rawValue else { return nil }
                if let rawFormatter, let formatted = SwiftUIRuntime.formatted(value, using: rawFormatter) {
                    return .string(formatted)
                }
                return classifyFormatValue(value)
            case "text":
                for item in Mirror(reflecting: child.value).children {
                    if let nested = SwiftUIRuntime.text(item.value) {
                        return .string(resolveText(nested)?.text ?? "")
                    }
                }
            default:
                break
            }
        }
        return nil
    }

    private static func classifyFormatValue(_ value: Any) -> ResolvedFormatArg {
        switch value {
        case let str as String: return .string(str)
        case let str as NSString: return .string(str as String)
        case let int as Int: return .signedInt(Int64(int))
        case let int as Int64: return .signedInt(int)
        case let int as Int32: return .signedInt(Int64(int))
        case let int as Int16: return .signedInt(Int64(int))
        case let int as Int8: return .signedInt(Int64(int))
        case let uint as UInt: return .unsignedInt(UInt64(uint))
        case let uint as UInt64: return .unsignedInt(uint)
        case let uint as UInt32: return .unsignedInt(UInt64(uint))
        case let uint as UInt16: return .unsignedInt(UInt64(uint))
        case let uint as UInt8: return .unsignedInt(UInt64(uint))
        case let double as Double: return .floating(double)
        case let float as Float: return .floating(Double(float))
        case let cgFloat as CGFloat: return .floating(Double(cgFloat))
        default: return .string(String(describing: value))
        }
    }
}
#endif
