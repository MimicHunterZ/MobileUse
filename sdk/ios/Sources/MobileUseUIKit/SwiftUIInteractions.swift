#if DEBUG && os(iOS)
#if !MOBILEUSE_SINGLE_MODULE
import MobileUseProtocol
#endif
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

enum GestureNodePayload {
    case tap(count: Int)
    case longPress(seconds: Double, maximumDistance: Double)
    case drag(minimumDistance: Double)
    case pinch(Double)
    case rotate(Double)
    case physicalButtonPress
    case composite(kind: String, children: [GestureNodePayload])
    case unknown

    func collect(into result: inout GestureActions) {
        switch self {
        case .tap(1): result.add(.click)
        case .tap(2): result.add(.doubleClick)
        case .longPress(let seconds, _):
            result.addLongClick(LongClickActionParams(minimumDurationMs: seconds * 1000))
        case .drag(let distance):
            result.addDrag(DragActionParams(minimumDistance: distance))
        case .pinch: result.add(.pinch)
        case .rotate: result.add(.rotate)
        case .composite("sequence", let children):
            guard children.count == 2, case .longPress(let seconds, _) = children[0],
                  case .drag(let distance) = children[1] else { return }
            result.addLongPressDrag(LongPressDragActionParams(
                minimumDurationMs: seconds * 1000,
                minimumDistance: distance
            ))
        case .composite("exclusive", let children):
            for child in children { child.collect(into: &result) }
        case .tap, .composite, .physicalButtonPress, .unknown: break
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
        case .pinch(let delta):
            return .object(["kind": .string("pinch"), "minimumScaleDelta": .double(delta)])
        case .rotate(let delta):
            return .object(["kind": .string("rotate"), "minimumAngleDelta": .double(delta)])
        case .physicalButtonPress:
            return .object(["kind": .string("physicalButtonPress")])
        case .composite(let kind, let children):
            return .object(["kind": .string(kind), "children": .array(children.map(\.jsonValue))])
        case .unknown:
            return .object(["kind": .string("unknown")])
        }
    }
}

struct GestureBindingPayload {
    let priority: String
    let tree: GestureNodePayload
    let mask: UInt32?

    var acceptsTouch: Bool {
        if case .physicalButtonPress = tree { return false }
        return mask.map { GestureMask(rawValue: $0).contains(.gesture) } ?? true
    }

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

@MainActor
private func gestureTree(_ value: Any) -> GestureNodePayload {
    if #available(iOS 16, *), let tap = value as? SpatialTapGesture { return .tap(count: tap.count) }
    if #available(iOS 17, *) {
        if let pinch = value as? MagnifyGesture { return .pinch(pinch.minimumScaleDelta) }
        if let rotation = value as? RotateGesture { return .rotate(rotation.minimumAngleDelta.radians) }
    }
    switch value {
    case let pinch as MagnificationGesture:
        return .pinch(pinch.minimumScaleDelta)
    case let rotation as RotationGesture:
        return .rotate(rotation.minimumAngleDelta.radians)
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
            if String(reflecting: type(of: value)) == "SwiftUI.PhysicalButtonPressGesture" {
                return .physicalButtonPress
            }
            return .unknown
        }
        return gestureTree(wrapped)
    }
}

@MainActor
func gestureBinding(_ value: Any, gesture: any Gesture) -> GestureBindingPayload {
    let name = _typeName(type(of: value), qualified: false)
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
    return GestureBindingPayload(priority: priority, tree: gestureTree(gesture), mask: mask)
}
#endif
