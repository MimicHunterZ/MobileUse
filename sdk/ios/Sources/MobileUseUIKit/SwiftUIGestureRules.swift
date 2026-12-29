#if DEBUG && ((os(iOS) && targetEnvironment(simulator)) || MOBILEUSE_REPLAY)
#if !MOBILEUSE_SINGLE_MODULE
import MobileUseProtocol
#endif

func gesturePriority(modifier name: String, iosMajor: Int) -> GesturePriority {
    if name.hasSuffix(", HighPriorityGestureCombiner>") || name.hasPrefix("HighPriorityGestureModifier<") {
        return .high
    } else if name.hasSuffix(", SimultaneousGestureCombiner>") || name.hasPrefix("SimultaneousGestureModifier<") {
        return .simultaneous
    } else if name.hasSuffix(", DefaultGestureCombiner>") {
        return .default
    } else if iosMajor < 26, name.hasPrefix("AddGestureModifier<") {
        // Before the combiner type, the modifier itself identifies priority.
        // iOS 18 also stores a gesture name, independent of priority.
        return .default
    } else {
        return .unknown
    }
}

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
#endif
