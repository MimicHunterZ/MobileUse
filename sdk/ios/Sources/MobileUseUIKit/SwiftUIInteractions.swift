#if DEBUG && ((os(iOS) && targetEnvironment(simulator)) || MOBILEUSE_REPLAY)
#if !MOBILEUSE_SINGLE_MODULE
import MobileUseProtocol
#endif
import SwiftUI
#if canImport(UIKit)
import UIKit
#else
import Foundation
#endif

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

enum GesturePair {
    case exclusive(Any, Any)
    case sequence(Any, Any)
    case simultaneous(Any, Any)
}

@MainActor
private func gestureTree(_ value: Any, iosMajor: Int) -> GestureTree {
    let native = SwiftUIRuntime.gestureValue(value)
    if #available(iOS 16, macOS 13, *), iosMajor >= 16, let tap = native as? SpatialTapGesture {
        return .tap(.init(count: tap.count))
    }
    if #available(iOS 17, macOS 14, *), iosMajor >= 17 {
        if let pinch = native as? MagnifyGesture { return .pinch(.init(minimumScaleDelta: pinch.minimumScaleDelta)) }
        if let rotation = native as? RotateGesture { return .rotate(.init(minimumAngleDelta: rotation.minimumAngleDelta.radians)) }
    }
    switch native {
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
    case let group as GesturePair:
        func children(_ first: Any, _ second: Any) -> [GestureTree] {
            [gestureTree(first, iosMajor: iosMajor), gestureTree(second, iosMajor: iosMajor)]
        }
        switch group {
        case .exclusive(let a, let b): return .exclusive(.init(children: children(a, b)))
        case .sequence(let a, let b): return .sequence(.init(children: children(a, b)))
        case .simultaneous(let a, let b): return .simultaneous(.init(children: children(a, b)))
        }
    default:
        guard let wrapped = SwiftUIReflection.field(value, "_body", "content"), SwiftUIRuntime.gesture(wrapped) != nil else {
            if SwiftUIRuntime.name(value, qualified: true) == "SwiftUI.PhysicalButtonPressGesture" {
                return .physicalButtonPress(.init())
            }
            return .unknown(.init())
        }
        return gestureTree(wrapped, iosMajor: iosMajor)
    }
}

@MainActor
func gestureBinding(_ value: Any, gesture: Any, iosMajor: Int) -> GestureBinding {
    let name = SwiftUIRuntime.name(value, qualified: false)
    let priority = gesturePriority(modifier: name, iosMajor: iosMajor)
    let mask = (SwiftUIReflection.field(value, "gestureMask") as? GestureMask)?.rawValue
    return GestureBinding(priority: priority, mask: mask.map(Int64.init), tree: gestureTree(gesture, iosMajor: iosMajor))
}
#endif
