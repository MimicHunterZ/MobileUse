#if DEBUG && os(iOS)
import MobileUseCore
import MobileUseProtocol
import SwiftUI
import UIKit

@MainActor
private protocol SwiftUIDebugHost {
    func _viewDebugData() -> [_ViewDebug.Data]
}

extension _UIHostingView: SwiftUIDebugHost {}

@MainActor
struct SwiftUIProvider {
    let mounts = SwiftUIMounts()
    private let trees: [Node]

    init?(_ view: UIView, screen: UIScreen) throws {
        guard let host = view as? any SwiftUIDebugHost else { return nil }
        try Task.checkCancellation()
        let roots = host._viewDebugData()
        guard !roots.isEmpty else {
            throw CaptureError(.unsupported, "SwiftUI debug records unavailable for mounted host")
        }
        trees = try roots.map {
            try Self.read($0, inherited: nil, shared: nil, identifier: nil, layout: nil, parentMount: nil)
        }
        try mounts.associate(trees, in: view, pixel: 1 / screen.scale)
    }

    func freeze(
        host: UIView, screen: UIScreen, clip: CGRect, occlusion: Occlusion,
        issueID: () -> Int, visibility: (CGRect, CGRect) -> NodeVisibility?
    ) throws -> [RawNode] {
        let space = LayoutSpace(view: host, screen: screen, clip: clip)
        return try trees.map {
            try $0.freeze(
                in: space, hidden: false, allowsHit: true, inButton: false,
                occlusion: occlusion, issueID: issueID, visibility: visibility
            )
        }
    }

    private static func read(
        _ record: _ViewDebug.Data, inherited: Bool?, shared: CGRect?, identifier: Node?, layout: Node?,
        parentMount: MountKind?
    ) throws -> Node {
        try Task.checkCancellation()
        let mirror = Mirror(reflecting: record)
        guard let data = mirror.descendant("data") as? [_ViewDebug.Property: Any],
              let children = mirror.descendant("childData") as? [_ViewDebug.Data],
              let type = data[.type] as? Any.Type else {
            throw CaptureError(.unsupported, "Unrecognized SwiftUI debug record structure")
        }
        guard let value = data[.value] else {
            throw CaptureError(.unsupported, "SwiftUI debug value unavailable for \(type)")
        }
        let environment = data[.environment] as? EnvironmentValues
        guard environment != nil || data[.environment] == nil else {
            throw CaptureError(.unsupported, "Unrecognized SwiftUI debug environment for \(type)")
        }
        guard let enabled = environment?.isEnabled ?? inherited else {
            throw CaptureError(.unsupported, "SwiftUI debug environment unavailable for \(type)")
        }
        let frame: CGRect?
        if let origin = data[.position] as? CGPoint, let size = data[.size] as? CGSize {
            frame = CGRect(origin: origin, size: size)
        } else if data[.position] == nil && data[.size] == nil {
            frame = nil
        } else {
            throw CaptureError(.unsupported, "Unrecognized SwiftUI debug layout for \(type)")
        }
        let node = Node(
            type: type, value: value, enabled: enabled, inherited: environment == nil, frame: frame, shared: shared
        )
        node.mount = MountKind(type, parent: parentMount)
        let tagged = node.testID == nil ? identifier : node
        let measured = frame == nil ? layout : node
        let button = field(value, "gesture") is any Gesture && field(value, "action") is () -> Void
        if !button { node.ext["gesture"] = gestureBinding(value) }
        if button {
            let owner = tagged ?? measured ?? node
            owner.isButton = true
            owner.gestureBounds = measured?.frame
            owner.enabled = enabled
            owner.ext["enabledSource"] = .string("actionEnvironment")
            owner.ext["actionSource"] = .string("gesture+action")
        }

        let unary = children.count == 1
        for child in children {
            let branch = try read(
                child, inherited: enabled, shared: unary ? frame ?? shared : nil,
                identifier: unary && !button ? tagged : nil, layout: unary && !button ? measured : nil,
                parentMount: node.mount
            )
            node.children.append(branch)
        }
        if node.textSizes.isEmpty, node.children.count == 1 { node.textSizes = node.children[0].textSizes }
        return node
    }
}

@MainActor
final class Node {
    var mount: MountKind?
    var native: RawNode?
    var scroll: UIScrollView?
    weak var identifierOwner: Node?
    var slots: [StackSlot] = []
    var targets: [Occlusion.Target] = []
    var allowsHit: Bool
    private let shape: (any HitShapeModifier)?
    private var hitPath: JsonValue?
    var gestureBounds: CGRect?
    let storage: ObjectIdentifier?
    let name: String
    var testID: String?
    var text: String?
    var label: String?
    var enabled: Bool
    var isButton = false
    var ext: [String: JsonValue] = [:]
    var children: [Node] = []
    let frame: CGRect?
    let shared: CGRect?
    var bounds: CGRect {
        if let anchor = frame ?? shared { return anchor }
        return children.reduce(CGRect.null) { $0.union($1.bounds) }
    }
    let hiddenForReuse: Bool
    var textSizes: [CGSize] = []

    init(type: Any.Type, value: Any, enabled: Bool, inherited: Bool, frame: CGRect?, shared: CGRect?) {
        self.frame = frame
        self.shared = shared
        name = String(describing: type).prefix { $0 != "<" }.description
        storage = storageKey(value)
        allowsHit = field(value, "allowsHitTesting") as? Bool != false
        shape = value is _ContentShapeModifier<Rectangle> ? nil : value as? any HitShapeModifier
        hiddenForReuse = field(value, "isHiddenForReuse") as? Bool == true
        if field(value, "root") is _ZStackLayout, let tuple = field(value, "content", "value") {
            let items = Mirror(reflecting: tuple)
            if items.displayStyle == .tuple {
                let declarations = items.children.compactMap { StackSlot($0.value) }
                if declarations.count == items.children.count { slots = declarations }
            }
        }
        testID = identifier(value)
        self.enabled = enabled
        ext["enabledSource"] = .string(inherited ? "inherited" : "environment")
        if let text = value as? Text {
            self.text = string(text)
            if field(text, "storage", "anyTextStorage", "key", "key") is String {
                ext["textSource"] = .string("localizationKey")
            }
            if let modifiers = field(text, "modifiers") {
                for modifier in Mirror(reflecting: modifiers).children {
                    if let description = field(modifier.value, "anyTextModifier", "value", "label") as? Text {
                        label = string(description)
                    }
                }
            }
        }
        if let entries = field(value, "text", "cache", "entries") {
            textSizes = metricSizes(entries)
        }
    }

    private func resolve(in space: LayoutSpace, nested: [RawNode]) throws -> (CGRect, String) {
        if let frame { return (space.convert(frame), "layout") }
        if let native {
            let rect = native.bounds
            return (CGRect(x: rect.x, y: rect.y, width: rect.width, height: rect.height), "mount")
        }
        if let shared {
            if text != nil, let drawing = space.drawing(in: shared, sizes: textSizes) {
                return (space.convert(drawing), "drawing")
            }
            if isButton || mount != nil { return (space.convert(shared), "shared") }
        }
        var union = CGRect.null
        for child in nested where child.ext?["geometry"] != .string("shared") {
            let rect = child.bounds
            union = union.union(CGRect(x: rect.x, y: rect.y, width: rect.width, height: rect.height))
        }
        if !union.isNull { return (union, "children") }
        if let shared { return (space.convert(shared), "shared") }
        throw CaptureError(.internal, "SwiftUI snapshot merge failed: missing layout for \(name)")
    }

    private func orderedBranches() -> [(branch: Node, conditional: Bool)]? {
        guard slots.count == children.count else { return nil }
        var unmatched = children
        var ordered = [Int: Node]()
        for index in slots.indices {
            let slot = slots[index]
            guard slot.storage != nil || slot.label != nil else { continue }
            let matches = unmatched.filter { $0.matches(slot) }
            guard matches.count == 1 else { return nil }
            ordered[index] = matches[0]
            unmatched.removeAll { $0 === matches[0] }
        }
        if unmatched.count == 1, let index = slots.indices.first(where: { ordered[$0] == nil }) {
            ordered[index] = unmatched[0]
        }
        guard ordered.count == slots.count else { return nil }
        return slots.indices.sorted { slots[$0].zIndex < slots[$1].zIndex }.compactMap { index in
            guard let branch = ordered[index] else { return nil }
            let slot = slots[index]
            branch.ext["stackIndex"] = .int(Int64(index))
            branch.ext["zIndex"] = .double(slot.zIndex)
            branch.allowsHit = branch.allowsHit && slot.allowsHit
            return (branch, slot.conditional)
        }
    }

    private func matches(_ slot: StackSlot) -> Bool {
        if let key = slot.storage {
            if storage == key { return true }
        } else if let label = slot.label, label == text {
            return true
        }
        return children.contains { $0.matches(slot) }
    }

    fileprivate func freeze(
        in space: LayoutSpace, hidden: Bool, allowsHit: Bool, inButton: Bool,
        occlusion: Occlusion, issueID: () -> Int, visibility: (CGRect, CGRect) -> NodeVisibility?
    ) throws -> RawNode {
        try Task.checkCancellation()
        let id = issueID()
        let hidden = hidden || hiddenForReuse || (text != nil && frame?.isEmpty == true)
        let order = slots.isEmpty ? nil : orderedBranches()
        if !slots.isEmpty { ext["paintOrder"] = .string(order == nil ? "ambiguous" : "zIndex+tuple") }
        let allowsHit = allowsHit && self.allowsHit
        if !allowsHit && (isButton || !self.allowsHit) { ext["allowsHitTesting"] = .bool(false) }
        let childSpace = scroll.map { space.content(of: $0) } ?? space
        var nested = try children.map {
            try $0.freeze(
                in: childSpace, hidden: hidden, allowsHit: allowsHit, inButton: inButton || isButton,
                occlusion: occlusion, issueID: issueID, visibility: visibility
            )
        }
        if let native { nested.append(native) }
        let (rect, source) = try resolve(in: space, nested: nested)
        ext["geometry"] = .string(source)
        guard !rect.isNull, !rect.isInfinite else {
            throw CaptureError(.internal, "SwiftUI snapshot merge failed: invalid layout for \(name)")
        }
        if let shape {
            let layout = bounds
            guard !layout.isNull else {
                throw CaptureError(.internal, "SwiftUI snapshot merge failed: missing content shape layout")
            }
            hitPath = shape.hitPath(in: layout, view: space.view, screen: space.screen,
                                    clip: space.convert(layout).intersection(space.clip))
        } else if children.count == 1, !children[0].isButton {
            hitPath = children[0].hitPath
        }
        if isButton || ext["gesture"] != nil || (shape != nil && !inButton) {
            ext["hitPath"] = hitPath
        }
        let nodeVisibility = hidden ? NodeVisibility.hidden(.init()) : visibility(rect, space.clip)
        let raw = RawNode(
            id: id, className: name, simpleName: name, role: isButton ? "button" : nil,
            text: text, label: label, testId: testID,
            bounds: Rect(x: rect.minX, y: rect.minY, width: rect.width, height: rect.height),
            state: NodeState(enabled: enabled), visibility: nodeVisibility, actions: isButton ? [.click] : [],
            origin: "swiftui", ext: ext, children: nested.isEmpty ? nil : nested
        )
        guard allowsHit, !hidden else { return raw }
        if let order { occlusion.stack(order) }
        if let native { targets = occlusion.mounted(native) }
        for child in children {
            targets += child.targets
            child.targets = []
        }
        guard isButton || (!inButton && text != nil && source != "shared") else { return raw }
        let region = isButton ? gestureBounds.map(space.convert) : rect
        if let region, let target = occlusion.register(raw, owner: space.view, rect: region.intersection(space.clip)) {
            targets.append(target)
        }
        return raw
    }
}

@MainActor
private final class LayoutSpace {
    let view: UIView
    let screen: UIScreen
    let clip: CGRect
    private lazy var drawings = collectDrawings()

    init(view: UIView, screen: UIScreen, clip: CGRect) {
        self.view = view
        self.screen = screen
        self.clip = clip
    }

    func convert(_ rect: CGRect) -> CGRect {
        view.convert(rect, to: screen.coordinateSpace)
    }

    func content(of scroll: UIScrollView) -> LayoutSpace {
        let viewport = scroll.convert(scroll.bounds, to: screen.coordinateSpace)
        return LayoutSpace(view: scroll, screen: screen, clip: scroll.clipsToBounds ? clip.intersection(viewport) : clip)
    }

    private func collectDrawings() -> [CGRect] {
        var frames: [CGRect] = []
        var layers = [view.layer]
        while let layer = layers.popLast() {
            guard !layer.isHidden, layer.opacity > 0 else { continue }
            if let child = layer.delegate as? UIView, child !== view,
               child is any SwiftUIDebugHost || child is UIScrollView { continue }
            let drawing = layer.delegate.map { String(describing: type(of: $0)) == "CGDrawingView" }
            if drawing == true || field(layer, "content") != nil {
                frames.append(layer.convert(layer.bounds, to: view.layer))
            }
            layers.append(contentsOf: layer.sublayers ?? [])
        }
        return frames
    }

    func drawing(in shared: CGRect, sizes: [CGSize]) -> CGRect? {
        guard !sizes.isEmpty else { return nil }
        let pixel = 1 / screen.scale
        let area = shared.insetBy(dx: -pixel, dy: -pixel)
        var match: CGRect?
        for frame in drawings where area.contains(frame) {
            guard sizes.contains(where: {
                abs($0.width - frame.width) <= pixel && abs($0.height - frame.height) <= pixel
            }) else { continue }
            if let match, match != frame { return nil }
            match = frame
        }
        return match
    }
}

func field(_ value: Any, _ path: String...) -> Any? {
    var current = value
    for name in path {
        var mirror = Mirror(reflecting: current)
        if mirror.displayStyle == .optional {
            guard let wrapped = mirror.children.first else { return nil }
            mirror = Mirror(reflecting: wrapped.value)
        }
        guard let child = mirror.descendant(name) else { return nil }
        current = child
    }
    return current
}

func string(_ text: Text) -> String? {
    field(text, "storage", "verbatim") as? String
        ?? field(text, "storage", "anyTextStorage", "key", "key") as? String
}

private func identifier(_ value: Any) -> String? {
    guard let properties = field(value, "storage", "value", "properties") else { return nil }
    if let id = field(properties, "identifier", "rawValue") as? String { return id }
    guard let storage = field(properties, "storage") else { return nil }
    for entry in Mirror(reflecting: storage).children {
        guard let typed = field(entry.value, "value", "typedValue"),
              field(typed, "placement") != nil,
              let id = field(typed, "rawValue") as? String else { continue }
        return id
    }
    return nil
}

private func metricSizes(_ entries: Any) -> [CGSize] {
    if let size = field(entries, ".1", "size") as? CGSize { return [size] }
    let mirror = Mirror(reflecting: entries)
    switch mirror.displayStyle {
    case .collection, .tuple, .enum:
        return mirror.children.flatMap { metricSizes($0.value) }
    default:
        guard let storage = mirror.descendant("storage") else { return [] }
        return metricSizes(storage)
    }
}
#endif
