#if DEBUG && (os(macOS) || (os(iOS) && targetEnvironment(simulator)))
#if !MOBILEUSE_SINGLE_MODULE
import MobileUseProtocol
#endif

func gesturePriority(_ name: String, beforeIOS26: Bool) -> GesturePriority {
    if name.hasSuffix(", HighPriorityGestureCombiner>") || name.hasPrefix("HighPriorityGestureModifier<") {
        return .high
    } else if name.hasSuffix(", SimultaneousGestureCombiner>") || name.hasPrefix("SimultaneousGestureModifier<") {
        return .simultaneous
    } else if name.hasSuffix(", DefaultGestureCombiner>") {
        return .default
    } else if beforeIOS26, name.hasPrefix("AddGestureModifier<") {
        // Before the combiner type, the modifier itself identifies priority.
        // iOS 18 also stores a gesture name, independent of priority.
        return .default
    } else {
        return .unknown
    }
}

struct GestureActions {
    private(set) var kinds: [NodeActionKind] = []
    private var longClick: LongClickActionParams?
    private var drag: DragActionParams?
    private var longPressDrag: LongPressDragActionParams?
    private var swipe: SwipeActionParams?

    var actionParams: ActionParams? {
        guard longClick != nil || drag != nil || longPressDrag != nil || swipe != nil else { return nil }
        return ActionParams(
            longClick: longClick,
            drag: drag,
            longPressDrag: longPressDrag,
            swipe: swipe
        )
    }

    mutating func add(_ kind: NodeActionKind) {
        switch kind {
        case .longClick: addLongClick(nil)
        case .drag: addDrag(nil)
        case .longPressDrag: addLongPressDrag(nil)
        case .swipe: addSwipe(nil)
        default:
            if !kinds.contains(kind) { kinds.append(kind) }
        }
    }

    mutating func addLongClick(_ params: LongClickActionParams?) {
        Self.merge(.longClick, params, kinds: &kinds, slot: &longClick)
    }

    mutating func addDrag(_ params: DragActionParams?) {
        Self.merge(.drag, params, kinds: &kinds, slot: &drag)
    }

    mutating func addLongPressDrag(_ params: LongPressDragActionParams?) {
        Self.merge(.longPressDrag, params, kinds: &kinds, slot: &longPressDrag)
    }

    mutating func addSwipe(_ params: SwipeActionParams?) {
        Self.merge(.swipe, params, kinds: &kinds, slot: &swipe)
    }

    private static func merge<T: Equatable>(
        _ kind: NodeActionKind,
        _ value: T?,
        kinds: inout [NodeActionKind],
        slot: inout T?
    ) {
        if kinds.contains(kind) {
            if slot != value { slot = nil }
            return
        }
        kinds.append(kind)
        slot = value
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
