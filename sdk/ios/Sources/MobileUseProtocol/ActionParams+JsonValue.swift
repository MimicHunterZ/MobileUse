public extension ActionParams {
    static let extKey = "actionParams"

    var isEmpty: Bool {
        longClick == nil && drag == nil && longPressDrag == nil && swipe == nil
    }

    var jsonValue: JsonValue {
        var fields: [String: JsonValue] = [:]
        if let longClick { fields[NodeActionKind.longClick.rawValue] = longClick.jsonValue }
        if let drag { fields[NodeActionKind.drag.rawValue] = drag.jsonValue }
        if let longPressDrag { fields[NodeActionKind.longPressDrag.rawValue] = longPressDrag.jsonValue }
        if let swipe { fields[NodeActionKind.swipe.rawValue] = swipe.jsonValue }
        return .object(fields)
    }
}

public extension LongClickActionParams {
    var jsonValue: JsonValue {
        var fields: [String: JsonValue] = [:]
        if let minimumDurationMs { fields["minimumDurationMs"] = .double(minimumDurationMs) }
        return .object(fields)
    }
}

public extension DragActionParams {
    var jsonValue: JsonValue {
        var fields: [String: JsonValue] = [:]
        if let axis { fields["axis"] = .string(axis.rawValue) }
        if let minimumDistance { fields["minimumDistance"] = .double(minimumDistance) }
        return .object(fields)
    }
}

public extension LongPressDragActionParams {
    var jsonValue: JsonValue {
        var fields: [String: JsonValue] = [:]
        if let minimumDurationMs { fields["minimumDurationMs"] = .double(minimumDurationMs) }
        if let minimumDistance { fields["minimumDistance"] = .double(minimumDistance) }
        return .object(fields)
    }
}

public extension SwipeActionParams {
    var jsonValue: JsonValue {
        var fields: [String: JsonValue] = [:]
        if let direction { fields["direction"] = .string(direction.rawValue) }
        return .object(fields)
    }
}
