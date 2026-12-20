public extension EvalHandle {
    var jsonValue: JsonValue {
        .object([
            "handle": .string(handle),
            "type": .string(type),
        ])
    }
}

public extension EvalValueSummary {
    var jsonValue: JsonValue {
        .object([
            "type": .string(type),
            "description": .string(description),
        ])
    }
}
