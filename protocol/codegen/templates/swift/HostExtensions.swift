public enum ExtValue: Equatable, Sendable {
    case null
    case bool(Bool)
    case int(Int64)
    case double(Double)
    case string(String)
    case array([ExtValue])
    case object([String: ExtValue])
}

public struct HostExtensions: Equatable, Sendable {
    public static let empty = HostExtensions(entries: [:])

    public let entries: [String: ExtValue]

    public var isEmpty: Bool { entries.isEmpty }

    public subscript(key: String) -> ExtValue? { entries[key] }

    private init(entries: [String: ExtValue]) {
        self.entries = entries
    }

    public final class Builder {
        private var map: [String: ExtValue] = [:]

        public init() {}

        @discardableResult
        public func put(_ key: String, _ value: ExtValue) -> Builder {
            map[key] = value
            return self
        }

        @discardableResult
        public func put(_ key: String, _ value: String) -> Builder {
            put(key, .string(value))
        }

        @discardableResult
        public func put(_ key: String, _ value: Bool) -> Builder {
            put(key, .bool(value))
        }

        @discardableResult
        public func put(_ key: String, _ value: Int) -> Builder {
            put(key, .int(Int64(value)))
        }

        @discardableResult
        public func put(_ key: String, _ value: Int64) -> Builder {
            put(key, .int(value))
        }

        @discardableResult
        public func put(_ key: String, _ value: Double) -> Builder {
            put(key, .double(value))
        }

        @discardableResult
        public func putNull(_ key: String) -> Builder {
            put(key, .null)
        }

        @discardableResult
        public func putArray(_ key: String, _ items: [ExtValue]) -> Builder {
            put(key, .array(items))
        }

        @discardableResult
        public func putObject(_ key: String, _ configure: (Builder) -> Void) -> Builder {
            let nested = Builder()
            configure(nested)
            return put(key, .object(nested.map))
        }

        public var isEmpty: Bool { map.isEmpty }

        public func build() -> HostExtensions {
            HostExtensions(entries: map)
        }

        public func buildOrNil() -> HostExtensions? {
            map.isEmpty ? nil : build()
        }
    }

    public static func build(_ configure: (Builder) -> Void) -> HostExtensions {
        let builder = Builder()
        configure(builder)
        return builder.build()
    }

    public static func buildOrNil(_ configure: (Builder) -> Void) -> HostExtensions? {
        let builder = Builder()
        configure(builder)
        return builder.buildOrNil()
    }
}
