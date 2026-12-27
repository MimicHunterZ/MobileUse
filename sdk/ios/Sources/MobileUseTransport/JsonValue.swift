#if !os(iOS) || (DEBUG && targetEnvironment(simulator))
import Foundation

internal enum JsonValue: Equatable, Sendable, Codable {
    case null
    case bool(Bool)
    case int(Int64)
    case double(Double)
    case string(String)
    case array([JsonValue])
    case object([String: JsonValue])

    internal init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        if container.decodeNil() {
            self = .null
        } else if let value = try? container.decode(Bool.self) {
            self = .bool(value)
        } else if let value = try? container.decode(Int64.self) {
            self = .int(value)
        } else if let value = try? container.decode(Double.self) {
            self = .double(value)
        } else if let value = try? container.decode(String.self) {
            self = .string(value)
        } else if let value = try? container.decode([JsonValue].self) {
            self = .array(value)
        } else if let value = try? container.decode([String: JsonValue].self) {
            self = .object(value)
        } else {
            throw DecodingError.dataCorruptedError(
                in: container,
                debugDescription: "Unsupported JSON value"
            )
        }
    }

    internal func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        switch self {
        case .null:
            try container.encodeNil()
        case .bool(let value):
            try container.encode(value)
        case .int(let value):
            try container.encode(value)
        case .double(let value):
            try container.encode(value)
        case .string(let value):
            try container.encode(value)
        case .array(let value):
            try container.encode(value)
        case .object(let value):
            try container.encode(value)
        }
    }
}

enum JsonTree<Input, Output> {
    case scalar(Output)
    case array([Input])
    case object([String: Input])

    private enum Step {
        case enter(Input)
        case finishArray(Int)
        case finishObject([String])
    }

    static func map(
        _ root: Input,
        array: ([Output]) -> Output,
        object: ([String: Output]) -> Output,
        _ convert: (Input) throws -> Self
    ) rethrows -> Output {
        var stack = [Step.enter(root)]
        var results: [Output] = []
        while let step = stack.popLast() {
            switch step {
            case .finishArray(let count):
                let items = Array(results.suffix(count))
                results.removeLast(count)
                results.append(array(items))
            case .finishObject(let keys):
                let dict = Dictionary(uniqueKeysWithValues: zip(keys, results.suffix(keys.count)))
                results.removeLast(keys.count)
                results.append(object(dict))
            case .enter(let node):
                switch try convert(node) {
                case .scalar(let result):
                    results.append(result)
                case .array(let items):
                    stack.append(.finishArray(items.count))
                    for item in items.reversed() {
                        stack.append(.enter(item))
                    }
                case .object(let fields):
                    stack.append(.finishObject(Array(fields.keys)))
                    for value in fields.values.reversed() {
                        stack.append(.enter(value))
                    }
                }
            }
        }
        return results[0]
    }
}
#endif
