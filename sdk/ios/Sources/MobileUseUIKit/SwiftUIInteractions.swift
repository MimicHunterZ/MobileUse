#if DEBUG && os(iOS) && targetEnvironment(simulator)
#if !MOBILEUSE_SINGLE_MODULE
import MobileUseProtocol
#endif
import SwiftUI
import UIKit

extension GestureTree {
    func collect(into result: inout GestureActions) {
        switch self {
        case .tap(let tap) where tap.count == 1: result.add(.click)
        case .tap(let tap) where tap.count == 2: result.add(.doubleClick)
        case .longPress(let press):
            result.addLongClick(LongClickActionParams(minimumDurationMs: press.seconds * 1000))
        case .drag(let drag):
            result.addDrag(DragActionParams(minimumDistance: drag.minimumDistance))
        case .pinch: result.add(.pinch)
        case .rotate: result.add(.rotate)
        case .sequence(let group):
            guard group.children.count == 2, case .longPress(let press) = group.children[0],
                  case .drag(let drag) = group.children[1] else { return }
            result.addLongPressDrag(LongPressDragActionParams(
                minimumDurationMs: press.seconds * 1000,
                minimumDistance: drag.minimumDistance
            ))
        case .exclusive(let group):
            for child in group.children { child.collect(into: &result) }
        case .tap, .simultaneous, .physicalButtonPress, .unknown: break
        }
    }
}

extension GestureBinding {
    var acceptsTouch: Bool {
        if case .physicalButtonPress = tree { return false }
        return mask.map { GestureMask(rawValue: UInt32(truncatingIfNeeded: $0)).contains(.gesture) } ?? true
    }
}

@MainActor
protocol HitShapeModifier {
    func hitPath(in bounds: CGRect, view: UIView, screen: UIScreen, clip: CGRect) -> HitPath
}

extension _ContentShapeModifier: HitShapeModifier {
    @MainActor
    func hitPath(in bounds: CGRect, view: UIView, screen: UIScreen, clip: CGRect) -> HitPath {
        var elements: [HitPathElement] = []
        func coords(_ points: CGPoint...) -> [Double] {
            var values: [Double] = []
            for point in points {
                let local = CGPoint(x: bounds.minX + point.x, y: bounds.minY + point.y)
                let p = view.convert(local, to: screen.coordinateSpace)
                values += [p.x, p.y]
            }
            return values
        }
        shape.path(in: CGRect(origin: .zero, size: bounds.size)).forEach { element in
            switch element {
            case .move(let p): elements.append(.m(HitPathM(coords: coords(p))))
            case .line(let p): elements.append(.l(HitPathL(coords: coords(p))))
            case .quadCurve(let p, let c): elements.append(.q(HitPathQ(coords: coords(c, p))))
            case .curve(let p, let c1, let c2): elements.append(.c(HitPathC(coords: coords(c1, c2, p))))
            case .closeSubpath: elements.append(.z(HitPathZ(coords: [])))
            }
        }
        return HitPath(
            clip: Rect(clip.isNull ? .zero : clip),
            evenOdd: eoFill,
            elements: elements
        )
    }
}

@MainActor
private protocol Composition {
    var tree: GestureTree { get }
}

extension ExclusiveGesture: Composition {
    @MainActor fileprivate var tree: GestureTree {
        .exclusive(.init(children: [gestureTree(first), gestureTree(second)]))
    }
}

extension SequenceGesture: Composition {
    @MainActor fileprivate var tree: GestureTree {
        .sequence(.init(children: [gestureTree(first), gestureTree(second)]))
    }
}

extension SimultaneousGesture: Composition {
    @MainActor fileprivate var tree: GestureTree {
        .simultaneous(.init(children: [gestureTree(first), gestureTree(second)]))
    }
}

@MainActor
private func gestureTree(_ value: Any) -> GestureTree {
    if #available(iOS 16, *), let tap = value as? SpatialTapGesture { return .tap(.init(count: tap.count)) }
    if #available(iOS 17, *) {
        if let pinch = value as? MagnifyGesture { return .pinch(.init(minimumScaleDelta: pinch.minimumScaleDelta)) }
        if let rotation = value as? RotateGesture { return .rotate(.init(minimumAngleDelta: rotation.minimumAngleDelta.radians)) }
    }
    switch value {
    case let pinch as MagnificationGesture:
        return .pinch(.init(minimumScaleDelta: pinch.minimumScaleDelta))
    case let rotation as RotationGesture:
        return .rotate(.init(minimumAngleDelta: rotation.minimumAngleDelta.radians))
    case let tap as TapGesture:
        return .tap(.init(count: tap.count))
    case let press as LongPressGesture:
        return .longPress(.init(seconds: press.minimumDuration, maximumDistance: press.maximumDistance))
    case let drag as DragGesture:
        return .drag(.init(minimumDistance: drag.minimumDistance))
    case let group as any Composition:
        return group.tree
    default:
        guard let wrapped = SwiftUIReflection.field(value, "_body", "content"), wrapped is any Gesture else {
            if String(reflecting: type(of: value)) == "SwiftUI.PhysicalButtonPressGesture" {
                return .physicalButtonPress(.init())
            }
            return .unknown(.init())
        }
        return gestureTree(wrapped)
    }
}

@MainActor
func gestureBinding(_ value: Any, gesture: any Gesture) -> GestureBinding {
    let name = _typeName(type(of: value), qualified: false)
    let priority: GesturePriority
    if name.hasSuffix(", HighPriorityGestureCombiner>") || name.hasPrefix("HighPriorityGestureModifier<") {
        priority = .high
    } else if name.hasSuffix(", SimultaneousGestureCombiner>") || name.hasPrefix("SimultaneousGestureModifier<") {
        priority = .simultaneous
    } else if name.hasSuffix(", DefaultGestureCombiner>") {
        priority = .default
    } else if #unavailable(iOS 26), name.hasPrefix("AddGestureModifier<") {
        // Before the combiner type, the modifier itself identifies priority.
        // iOS 18 also stores a gesture name, independent of priority.
        priority = .default
    } else {
        priority = .unknown
    }
    let mask = (SwiftUIReflection.field(value, "gestureMask") as? GestureMask)?.rawValue
    return GestureBinding(priority: priority, mask: mask.map(Int64.init), tree: gestureTree(gesture))
}
#endif
