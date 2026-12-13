#if DEBUG && os(iOS)
import MobileUseProtocol
import SwiftUI
import UIKit

@MainActor
protocol HitShapeModifier {
    func hitPath(in bounds: CGRect, view: UIView, screen: UIScreen, clip: CGRect) -> JsonValue
}

extension _ContentShapeModifier: HitShapeModifier {
    func hitPath(in bounds: CGRect, view: UIView, screen: UIScreen, clip: CGRect) -> JsonValue {
        var elements: [JsonValue] = []
        func append(_ verb: String, _ points: CGPoint...) {
            var coords: [JsonValue] = []
            for point in points {
                let local = CGPoint(x: bounds.minX + point.x, y: bounds.minY + point.y)
                let p = view.convert(local, to: screen.coordinateSpace)
                coords += [.double(p.x), .double(p.y)]
            }
            elements.append(.object(["verb": .string(verb), "coords": .array(coords)]))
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
        return .object([
            "elements": .array(elements), "evenOdd": .bool(eoFill),
            "clip": (clip.isNull ? CGRect.zero : clip).json
        ])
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

private func gestureTree(_ value: Any) -> JsonValue {
    switch value {
    case let tap as TapGesture:
        return .object(["kind": .string("tap"), "count": .int(Int64(tap.count))])
    case let press as LongPressGesture:
        return .object(["kind": .string("longPress"), "seconds": .double(press.minimumDuration),
                        "maximumDistance": .double(press.maximumDistance)])
    case let drag as DragGesture:
        return .object(["kind": .string("drag"), "minimumDistance": .double(drag.minimumDistance)])
    case let group as any Composition:
        return .object(["kind": .string(group.operation), "children": .array(group.components.map(gestureTree))])
    default:
        guard let wrapped = field(value, "_body", "content"), wrapped is any Gesture else {
            return .object(["kind": .string("unknown")])
        }
        return gestureTree(wrapped)
    }
}

func gestureBinding(_ value: Any) -> JsonValue? {
    guard let gesture = field(value, "gesture") as? any Gesture else { return nil }
    let name = String(describing: type(of: value))
    let priority: String
    if name.hasSuffix(", HighPriorityGestureCombiner>") || name.hasPrefix("HighPriorityGestureModifier<") {
        priority = "high"
    } else if name.hasSuffix(", SimultaneousGestureCombiner>") || name.hasPrefix("SimultaneousGestureModifier<") {
        priority = "simultaneous"
    } else if name.hasSuffix(", DefaultGestureCombiner>") ||
                (name.hasPrefix("AddGestureModifier<") && field(value, "name") == nil) {
        priority = "default"
    } else {
        priority = "unknown"
    }
    var result: [String: JsonValue] = ["priority": .string(priority), "tree": gestureTree(gesture)]
    if let mask = field(value, "gestureMask") as? GestureMask { result["mask"] = .int(Int64(mask.rawValue)) }
    return .object(result)
}
#endif
