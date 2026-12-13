#if DEBUG && os(iOS)
import MobileUseProtocol
import SwiftUI
import UIKit

private struct HitPathElementPayload: Encodable {
    let verb: String
    let coords: [Double]

    var jsonValue: JsonValue {
        .object(["verb": .string(verb), "coords": .array(coords.map(JsonValue.double))])
    }
}

private struct HitPathPayload: Encodable {
    let elements: [HitPathElementPayload]
    let evenOdd: Bool
    let clip: RectPayload

    var jsonValue: JsonValue {
        .object([
            "elements": .array(elements.map(\.jsonValue)),
            "evenOdd": .bool(evenOdd),
            "clip": clip.jsonValue,
        ])
    }
}

private enum GestureNodePayload: Encodable {
    case tap(count: Int)
    case longPress(seconds: Double, maximumDistance: Double)
    case drag(minimumDistance: Double)
    case composite(kind: String, children: [GestureNodePayload])
    case unknown

    private enum CodingKeys: String, CodingKey {
        case kind, count, seconds, maximumDistance, minimumDistance, children
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        switch self {
        case .tap(let count):
            try container.encode("tap", forKey: .kind)
            try container.encode(count, forKey: .count)
        case .longPress(let seconds, let maximumDistance):
            try container.encode("longPress", forKey: .kind)
            try container.encode(seconds, forKey: .seconds)
            try container.encode(maximumDistance, forKey: .maximumDistance)
        case .drag(let minimumDistance):
            try container.encode("drag", forKey: .kind)
            try container.encode(minimumDistance, forKey: .minimumDistance)
        case .composite(let kind, let children):
            try container.encode(kind, forKey: .kind)
            try container.encode(children, forKey: .children)
        case .unknown:
            try container.encode("unknown", forKey: .kind)
        }
    }

    var jsonValue: JsonValue {
        switch self {
        case .tap(let count):
            return .object(["kind": .string("tap"), "count": .int(Int64(count))])
        case .longPress(let seconds, let maximumDistance):
            return .object([
                "kind": .string("longPress"),
                "seconds": .double(seconds),
                "maximumDistance": .double(maximumDistance),
            ])
        case .drag(let minimumDistance):
            return .object(["kind": .string("drag"), "minimumDistance": .double(minimumDistance)])
        case .composite(let kind, let children):
            return .object(["kind": .string(kind), "children": .array(children.map(\.jsonValue))])
        case .unknown:
            return .object(["kind": .string("unknown")])
        }
    }
}

private struct GestureBindingPayload: Encodable {
    let priority: String
    let tree: GestureNodePayload
    let mask: UInt32?

    var jsonValue: JsonValue {
        var fields: [String: JsonValue] = ["priority": .string(priority), "tree": tree.jsonValue]
        if let mask { fields["mask"] = .int(Int64(mask)) }
        return .object(fields)
    }
}

@MainActor
protocol HitShapeModifier {
    func hitPath(in bounds: CGRect, view: UIView, screen: UIScreen, clip: CGRect) -> JsonValue
}

extension _ContentShapeModifier: HitShapeModifier {
    func hitPath(in bounds: CGRect, view: UIView, screen: UIScreen, clip: CGRect) -> JsonValue {
        var elements: [HitPathElementPayload] = []
        func append(_ verb: String, _ points: CGPoint...) {
            var coords: [Double] = []
            for point in points {
                let local = CGPoint(x: bounds.minX + point.x, y: bounds.minY + point.y)
                let p = view.convert(local, to: screen.coordinateSpace)
                coords += [p.x, p.y]
            }
            elements.append(HitPathElementPayload(verb: verb, coords: coords))
        }
        shape.path(in: CGRect(origin: .zero, size: bounds.size)).forEach { element in
            switch element {
            case .move(let p): append("M", p)
            case .line(let p): append("L", p)
            case .quadCurve(let p, let c): append("Q", c, p)
            case .curve(let p, let c1, let c2): append("C", c1, c2, p)
            case .closeSubpath: append("Z")
            }
        }
        return HitPathPayload(
            elements: elements,
            evenOdd: eoFill,
            clip: RectPayload(clip.isNull ? .zero : clip)
        ).jsonValue
    }
}

private protocol Composition {
    var operation: String { get }
    var components: [Any] { get }
}

extension ExclusiveGesture: Composition {
    fileprivate var operation: String { "exclusive" }
    fileprivate var components: [Any] { [first, second] }
}

extension SequenceGesture: Composition {
    fileprivate var operation: String { "sequence" }
    fileprivate var components: [Any] { [first, second] }
}

extension SimultaneousGesture: Composition {
    fileprivate var operation: String { "simultaneous" }
    fileprivate var components: [Any] { [first, second] }
}

private func gestureTree(_ value: Any) -> GestureNodePayload {
    switch value {
    case let tap as TapGesture:
        return .tap(count: tap.count)
    case let press as LongPressGesture:
        return .longPress(seconds: press.minimumDuration, maximumDistance: press.maximumDistance)
    case let drag as DragGesture:
        return .drag(minimumDistance: drag.minimumDistance)
    case let group as any Composition:
        return .composite(kind: group.operation, children: group.components.map(gestureTree))
    default:
        guard let wrapped = SwiftUIReflection.field(value, "_body", "content"), wrapped is any Gesture else {
            return .unknown
        }
        return gestureTree(wrapped)
    }
}

func gestureBinding(_ value: Any) -> JsonValue? {
    guard let gesture = SwiftUIReflection.field(value, "gesture") as? any Gesture else { return nil }
    let name = String(describing: type(of: value))
    let priority: String
    if name.hasSuffix(", HighPriorityGestureCombiner>") || name.hasPrefix("HighPriorityGestureModifier<") {
        priority = "high"
    } else if name.hasSuffix(", SimultaneousGestureCombiner>") || name.hasPrefix("SimultaneousGestureModifier<") {
        priority = "simultaneous"
    } else if name.hasSuffix(", DefaultGestureCombiner>") ||
                (name.hasPrefix("AddGestureModifier<") && SwiftUIReflection.field(value, "name") == nil) {
        priority = "default"
    } else {
        priority = "unknown"
    }
    let mask = (SwiftUIReflection.field(value, "gestureMask") as? GestureMask)?.rawValue
    return GestureBindingPayload(priority: priority, tree: gestureTree(gesture), mask: mask).jsonValue
}
#endif
