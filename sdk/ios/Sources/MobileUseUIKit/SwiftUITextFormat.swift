#if DEBUG && (os(macOS) || (os(iOS) && targetEnvironment(simulator)))
import Foundation

enum SwiftUIReflection {
    enum ResolvedFormatArg {
        case string(String)
        case signedInt(Int64)
        case unsignedInt(UInt64)
        case floating(Double)

        var textValue: String {
            switch self {
            case .string(let value): return value
            case .signedInt(let value): return String(value)
            case .unsignedInt(let value): return String(value)
            case .floating(let value): return String(value)
            }
        }

        var cVarArg: CVarArg {
            switch self {
            case .string(let value): return value as NSString
            case .signedInt(let value): return value
            case .unsignedInt(let value): return value
            case .floating(let value): return value
            }
        }
    }

    static func classifyFormatValue(_ value: Any) -> ResolvedFormatArg {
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

    private struct FormatPlaceholder {
        let range: Range<String.Index>
        let argIndex: Int
        let conversion: Character
    }

    private static func parseFormatPlaceholders(in template: String) -> [FormatPlaceholder]? {
        func digit(_ c: Character) -> Bool { c.isASCII && c.isNumber }
        var result: [FormatPlaceholder] = []
        var nextSequential = 0
        var rest = template[...]
        while let start = rest.firstIndex(of: "%") {
            rest = rest[start...].dropFirst()
            if rest.first == "%" {
                rest.removeFirst()
                result.append(FormatPlaceholder(range: start..<rest.startIndex, argIndex: -1, conversion: "%"))
                continue
            }

            let digits = rest.prefix(while: digit)
            let index: Int
            if rest[digits.endIndex...].first == "$", let position = Int(digits), position > 0 {
                index = position - 1
                rest = rest[digits.endIndex...].dropFirst()
            } else {
                index = nextSequential
                nextSequential += 1
            }

            let conversion: Character
            if rest.starts(with: "#@") {
                guard let end = rest.dropFirst(2).firstIndex(of: "@") else { return nil }
                rest = rest[end...].dropFirst()
                conversion = "#"
            } else {
                rest = rest.drop(while: { "-+ #0'".contains($0) }).drop(while: digit)
                if rest.first == "." { rest = rest.dropFirst().drop(while: digit) }
                rest = rest.drop(while: { "hlqjzZtL".contains($0) })
                guard let verb = rest.popFirst(), "@diouxXfFeEgGaAcC".contains(verb) else { return nil }
                conversion = verb
            }
            result.append(FormatPlaceholder(range: start..<rest.startIndex, argIndex: index, conversion: conversion))
        }
        return result
    }

    private static func isCompatible(conversion: Character, argument: ResolvedFormatArg) -> Bool {
        if conversion == "#" { return true }
        switch argument {
        case .string: return conversion == "@"
        case .signedInt: return "diuoxX".contains(conversion)
        case .unsignedInt: return "uoxX".contains(conversion)
        case .floating: return "fFeEgGaA".contains(conversion)
        }
    }

    static func formatLocalized(_ template: String, arguments: [ResolvedFormatArg]) -> String {
        guard let placeholders = parseFormatPlaceholders(in: template) else {
            return template
        }
        let allCompatible = placeholders.allSatisfy { placeholder in
            if placeholder.conversion == "%" { return true }
            guard arguments.indices.contains(placeholder.argIndex) else { return false }
            return isCompatible(conversion: placeholder.conversion, argument: arguments[placeholder.argIndex])
        }
        if allCompatible {
            return String(format: template, locale: .current, arguments: arguments.map(\.cVarArg))
        }
        var output = ""
        var cursor = template.startIndex
        for placeholder in placeholders {
            output.append(contentsOf: template[cursor..<placeholder.range.lowerBound])
            if placeholder.conversion == "%" {
                output.append("%")
            } else if arguments.indices.contains(placeholder.argIndex) {
                output.append(arguments[placeholder.argIndex].textValue)
            } else {
                output.append(contentsOf: template[placeholder.range])
            }
            cursor = placeholder.range.upperBound
        }
        output.append(contentsOf: template[cursor..<template.endIndex])
        return output
    }
}
#endif
