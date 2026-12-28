#if DEBUG && ((os(iOS) && targetEnvironment(simulator)) || MOBILEUSE_REPLAY)
#if !MOBILEUSE_SINGLE_MODULE
import MobileUseCore
import MobileUseProtocol
#endif
import SwiftUI
#if canImport(UIKit)
import UIKit
#else
import Foundation
#endif

@MainActor
protocol SwiftUIDebugHost {}

#if canImport(UIKit)
extension _UIHostingView: SwiftUIDebugHost {}
#endif

@MainActor
public final class SwiftUIProvider: NodeProvider {
    public static let providerId = "swiftui"

    public let id = SwiftUIProvider.providerId
    public let priority = 100

    public init() {}

    public func claims(_ host: AnyObject) -> Bool {
        host is any SwiftUIDebugHost
    }

    public func snapshot(mount: AnyObject, ctx: SnapshotContext, traversal: TraversalContext) throws -> RawNode? {
        guard let view = mount as? UIView, view is any SwiftUIDebugHost else { return nil }
        guard let reader = ctx.attachment(for: SnapshotReader.self) else { return nil }
        try Task.checkCancellation()
        let graph = try SwiftUIRuntime.graph(for: view)
        #if MOBILEUSE_PERFORMANCE
        let trace = reader.trace
        trace?.swiftuiHosts += 1
        let records = try trace?.measure(\.swiftuiDebugNs) { try graph.capture(view) } ?? graph.capture(view)
        #else
        let records = try graph.capture(view)
        #endif
        guard !records.isEmpty else {
            throw CaptureError(.unsupported, "SwiftUI debug records unavailable for mounted host")
        }
        #if MOBILEUSE_PERFORMANCE
        let trees = try trace?.measure(\.swiftuiParseNs) { try SwiftUIParser.parse(records, iosMajor: graph.iosMajor, trace: trace) }
            ?? SwiftUIParser.parse(records, iosMajor: graph.iosMajor, trace: nil)
        let mounts = SwiftUIMounts()
        if let trace {
            try trace.measure(\.swiftuiMountsNs) {
                try mounts.associate(trees, in: view, pixel: 1 / reader.screen.scale)
            }
            trace.swiftuiMountCount += mounts.associatedCount
        } else {
            try mounts.associate(trees, in: view, pixel: 1 / reader.screen.scale)
        }
        #else
        let trees = try SwiftUIParser.parse(records, iosMajor: graph.iosMajor)
        let mounts = SwiftUIMounts()
        try mounts.associate(trees, in: view, pixel: 1 / reader.screen.scale)
        #endif
        return try reader.snapshotHostView(view, traversal: traversal, childMounts: mounts) { childClip, hostHidden in
            if ctx.includeHidden, mounts.hasUnresolvedAssignments {
                throw CaptureError(.internal, "SwiftUI snapshot merge failed: native mount disappeared")
            }
            let freezer = SwiftUIFreezer(
                host: view,
                screen: reader.screen,
                clip: childClip,
                mounts: mounts,
                occlusion: reader.occlusion,
                registry: ctx.registry
            ) { bounds, clip in
                hostHidden ? .hidden(.init()) : MobileUseUIKit.offscreen(bounds, clip: clip)
            }
            #if MOBILEUSE_PERFORMANCE
            return try trace?.measure(\.swiftuiFreezeNs) { try freezer.freeze(trees) } ?? freezer.freeze(trees)
            #else
            return try freezer.freeze(trees)
            #endif
        }
    }
}

@MainActor
final class SwiftUINodeHandle: SourceLocatedHandle {
    let source: SwiftUICallSite?
    private weak var host: UIView?

    private let identity: SwiftUIIdentity

    init(host: UIView, identity: SwiftUIIdentity, source: SwiftUICallSite?) {
        self.identity = identity
        self.source = source
        self.host = host
    }

    func locate() -> UiLocateResult {
        guard let source else { return .unavailable(.init(reason: "No SwiftUI source marker")) }
        return .swiftUI(.init(calls: [source]))
    }

    var isAlive: Bool {
        host?.window != nil && identity.isAlive
    }

    var target: AnyObject? {
        host
    }
}

@MainActor
private final class SwiftUIFreezer {
    private struct FreezeState {
        let space: LayoutSpace
        let hidden: Bool
        let allowsHit: Bool
        let inButton: Bool
    }

    private struct Branch {
        let index: Int
        let slot: StackSlot
        var paintOrder: (Double, Int) { (slot.zIndex, index) }
    }

    private struct FrozenNode {
        let raw: RawNode
        let hitPath: HitPath?
        let targets: [Occlusion.StackMember]
    }

    private let host: UIView
    private let rootSpace: LayoutSpace
    private let mounts: SwiftUIMounts
    private let occlusion: Occlusion
    private let registry: NodeRegistry
    private let visibility: (CGRect, CGRect) -> NodeVisibility?
    private var hasResolvedLayout = false

    init(
        host: UIView,
        screen: UIScreen,
        clip: CGRect,
        mounts: SwiftUIMounts,
        occlusion: Occlusion,
        registry: NodeRegistry,
        visibility: @escaping (CGRect, CGRect) -> NodeVisibility?
    ) {
        self.host = host
        self.rootSpace = LayoutSpace(view: host, screen: screen, clip: clip)
        self.mounts = mounts
        self.occlusion = occlusion
        self.registry = registry
        self.visibility = visibility
    }

    func freeze(_ roots: [ParsedSwiftUINode]) throws -> [RawNode] {
        hasResolvedLayout = false
        let frozen = try roots.map { root in
            let state = FreezeState(space: rootSpace, hidden: false, allowsHit: true, inButton: false)
            return try freeze(root, state: state, branch: nil).raw
        }
        guard hasResolvedLayout else {
            throw CaptureError(.internal, "SwiftUI snapshot merge failed: missing layout")
        }
        return frozen
    }

    private func freeze(
        _ node: ParsedSwiftUINode,
        state: FreezeState,
        branch: Branch?
    ) throws -> FrozenNode {
        try Task.checkCancellation()
        let id = registry.idForCandidate(
            provider: SwiftUIProvider.providerId, host: host,
            identity: node.identity,
            ambiguous: node.ambiguousIdentity
        ) { identity in
            SwiftUINodeHandle(host: host, identity: identity, source: node.source)
        }
        let hidden = state.hidden || node.hiddenForReuse || (node.text != nil && node.frame?.isEmpty == true)
        var ios = node.ios
        if let mountMeta = mounts.metadata(for: node) {
            ios.mountCandidates = mountMeta.candidates
            ios.mountSource = mountMeta.source
        }
        if let branch {
            ios.stackIndex = branch.index
            ios.zIndex = branch.slot.zIndex
        }
        let branches = node.slots.isEmpty ? nil : branchesByChild(node)
        if !node.slots.isEmpty {
            ios.paintOrder = branches == nil ? "ambiguous" : "zIndex+tuple"
        }
        let nodeAllowsHit = node.allowsHit && (branch?.slot.allowsHit ?? true)
        let allowsHit = state.allowsHit && nodeAllowsHit
        if !allowsHit && (node.isButton || !nodeAllowsHit) {
            ios.allowsHitTesting = false
        }

        let childSpace: LayoutSpace
        if let scroll = mounts.scrollView(for: node) {
            childSpace = state.space.content(of: scroll)
        } else if node.mount == .scroll, !node.bounds.isNull {
            childSpace = state.space.unmountedScroll(bounds: node.bounds)
        } else {
            childSpace = state.space
        }
        let childState = FreezeState(
            space: childSpace,
            hidden: hidden,
            allowsHit: allowsHit,
            inButton: state.inButton || node.isButton
        )
        var frozenChildren: [FrozenNode] = []
        var nested: [RawNode] = []
        for (index, child) in node.children.enumerated() {
            let frozen = try freeze(child, state: childState, branch: branches?[index])
            frozenChildren.append(frozen)
            nested.append(frozen.raw)
        }
        let native = mounts.nativeNode(for: node)
        if let native { nested.append(native) }

        let (rect, source) = resolve(node: node, native: native, in: state.space, nested: nested)
        if source == "layout" || source == "mount" {
            hasResolvedLayout = true
        }
        ios.geometry = source
        guard !rect.isNull, !rect.isInfinite else {
            throw CaptureError(.internal, "SwiftUI snapshot merge failed: invalid layout for \(node.name)")
        }

        let hitPath: HitPath?
        if let shape = node.shape {
            let layout = node.bounds
            guard !layout.isNull else {
                throw CaptureError(.internal, "SwiftUI snapshot merge failed: missing content shape layout")
            }
            hitPath = shape.hitPath(
                in: layout,
                view: state.space.view,
                screen: state.space.screen,
                clip: state.space.convert(layout).intersection(state.space.clip)
            )
        } else if node.children.count == 1, !node.children[0].isButton {
            hitPath = frozenChildren[0].hitPath
        } else {
            hitPath = nil
        }

        var actions = GestureActions()
        if node.isButton { actions.add(.click) }
        let hasGesture = node.gesture?.acceptsTouch == true
        if hasGesture { node.gesture?.tree.collect(into: &actions) }
        let includePath = node.isButton || hasGesture || (node.shape != nil && !state.inButton)

        let gestureRect = node.gestureBounds.map(state.space.convert)
        let region = gestureRect ?? rect
        let clipped = region.intersection(state.space.clip)
        var touch: TouchGeometry?
        if !clipped.isEmpty, gestureRect != nil || (source != "shared" && clipped != rect) {
            touch = MobileUseUIKit.touchGeometry(clip: clipped)
        }
        // Accessibility labels can inherit a zero-size frame without a frame of their own.
        let resolvedHidden = hidden || source == "none" || (node.text != nil && source == "shared" && rect.isEmpty)
        let nodeVisibility = resolvedHidden ? NodeVisibility.hidden(.init()) : visibility(region, state.space.clip)
        let raw = RawNode(
            id: id,
            className: node.name,
            simpleName: node.displayName ?? node.name,
            role: node.isButton ? "button" : nil,
            text: node.text,
            label: node.label,
            testId: mounts.testID(for: node),
            bounds: Rect(x: rect.minX, y: rect.minY, width: rect.width, height: rect.height),
            state: NodeState(enabled: node.enabled),
            visibility: nodeVisibility,
            actions: actions.kinds,
            origin: SwiftUIProvider.providerId,
            ios: ios,
            touch: touch,
            hitPath: includePath ? hitPath : nil,
            gesture: node.gesture,
            actionParams: hasGesture ? actions.actionParams : nil,
            children: nested.isEmpty ? nil : nested
        )

        guard allowsHit, !resolvedHidden else {
            return FrozenNode(raw: raw, hitPath: hitPath, targets: [])
        }
        if let branches {
            let order = branches.indices.sorted { branches[$0].paintOrder < branches[$1].paintOrder }
            occlusion.stack(id, branches: order.map { index in
                Occlusion.StackBranch(
                    targets: frozenChildren[index].targets,
                    conditional: branches[index].slot.conditional
                )
            })
        }
        var targets: [Occlusion.StackMember] = native.map { [.mount($0.id)] } ?? []
        for child in frozenChildren {
            targets += child.targets
        }
        guard node.isButton || (!state.inButton && (hasGesture || (node.text != nil && source != "shared"))) else {
            return FrozenNode(raw: raw, hitPath: hitPath, targets: targets)
        }
        if let target = occlusion.register(raw, owner: state.space.view, rect: clipped) {
            targets.append(.target(target.id))
        }
        return FrozenNode(raw: raw, hitPath: hitPath, targets: targets)
    }

    private func resolve(
        node: ParsedSwiftUINode,
        native: RawNode?,
        in space: LayoutSpace,
        nested: [RawNode]
    ) -> (CGRect, String) {
        if let frame = node.frame { return (space.convert(frame), "layout") }
        if let native {
            let rect = native.bounds
            return (CGRect(x: rect.x, y: rect.y, width: rect.width, height: rect.height), "mount")
        }
        if let shared = node.sharedFrame {
            if node.text != nil, let drawing = space.drawing(in: shared, sizes: node.textSizes) {
                return (space.convert(drawing), "drawing")
            }
            if node.isButton || node.mount != nil { return (space.convert(shared), "shared") }
        }
        var union = CGRect.null
        for child in nested where child.ios?.geometry != "shared" && child.ios?.geometry != "none" {
            let rect = child.bounds
            union = union.union(CGRect(x: rect.x, y: rect.y, width: rect.width, height: rect.height))
        }
        if !union.isNull { return (union, "children") }
        if let shared = node.sharedFrame { return (space.convert(shared), "shared") }
        return (.zero, "none")
    }

    private func branchesByChild(_ node: ParsedSwiftUINode) -> [Branch]? {
        guard node.slots.count == node.children.count else { return nil }
        var assigned = [Branch?](repeating: nil, count: node.children.count)
        var unnamed: Branch?
        for (index, slot) in node.slots.enumerated() {
            let branch = Branch(index: index, slot: slot)
            guard slot.storage != nil || slot.label != nil else {
                guard unnamed == nil else { return nil }
                unnamed = branch
                continue
            }
            let matches = node.children.indices.filter {
                assigned[$0] == nil && node.children[$0].matches(slot)
            }
            guard matches.count == 1 else { return nil }
            assigned[matches[0]] = branch
        }
        return assigned.compactMap { $0 ?? unnamed }
    }
}

@MainActor
private final class LayoutSpace {
    let view: UIView
    let screen: UIScreen
    let clip: CGRect
    let originOffset: CGPoint
    private lazy var drawings = collectDrawings()

    init(view: UIView, screen: UIScreen, clip: CGRect, originOffset: CGPoint = .zero) {
        self.view = view
        self.screen = screen
        self.clip = clip
        self.originOffset = originOffset
    }

    func convert(_ rect: CGRect) -> CGRect {
        let shifted = originOffset == .zero ? rect : rect.offsetBy(dx: originOffset.x, dy: originOffset.y)
        return view.convert(shifted, to: screen.coordinateSpace)
    }

    func content(of scroll: UIScrollView) -> LayoutSpace {
        let viewport = scroll.convert(scroll.bounds, to: screen.coordinateSpace)
        return LayoutSpace(view: scroll, screen: screen, clip: scroll.clipsToBounds ? clip.intersection(viewport) : clip)
    }

    func unmountedScroll(bounds: CGRect) -> LayoutSpace {
        let viewport = convert(bounds)
        return LayoutSpace(
            view: view,
            screen: screen,
            clip: clip.intersection(viewport),
            originOffset: CGPoint(x: originOffset.x + bounds.minX, y: originOffset.y + bounds.minY)
        )
    }

    private func collectDrawings() -> [CGRect] {
        var frames: [CGRect] = []
        var layers = [view.layer]
        while let layer = layers.popLast() {
            guard !layer.isHidden, layer.opacity > 0 else { continue }
            if let child = layer.delegate as? UIView, child !== view,
               child is any SwiftUIDebugHost || child is UIScrollView { continue }
            let drawing = layer.delegate.map { SwiftUIRuntime.describedName($0) == "CGDrawingView" }
            if drawing == true || SwiftUIReflection.field(layer, "content") != nil {
                frames.append(layer.convert(layer.bounds, to: view.layer))
            }
            layers.append(contentsOf: layer.sublayers ?? [])
        }
        return frames
    }

    func drawing(in sharedFrame: CGRect, sizes: [CGSize]) -> CGRect? {
        guard !sizes.isEmpty else { return nil }
        let pixel = 1 / screen.scale
        let area = sharedFrame.insetBy(dx: -pixel, dy: -pixel)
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

enum SwiftUIReflection {
    static func field(_ value: Any, _ path: String...) -> Any? {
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

    static func string(_ text: Text) -> String? {
        resolveText(text)?.text
    }

    static func resolveText(_ text: Any) -> (text: String, source: String?)? {
        guard let storage = field(text, "storage") else { return nil }
        for child in Mirror(reflecting: storage).children {
            switch child.label {
            case "verbatim":
                if let verbatim = child.value as? String {
                    return (verbatim, nil)
                }
            case "anyTextStorage":
                return resolveAnyTextStorage(child.value)
            default:
                break
            }
        }
        return nil
    }

    private enum ResolvedFormatArg {
        case string(String)
        case signedInt(Int64)
        case unsignedInt(UInt64)
        case floating(Double)

        var textValue: String {
            switch self {
            case .string(let value): return value
            case .signedInt(let value): return String(value)
            case .unsignedInt(let value): return String(value)
            case .floating(let value): return String(value)
            }
        }

        var cVarArg: CVarArg {
            switch self {
            case .string(let value): return value as NSString
            case .signedInt(let value): return value
            case .unsignedInt(let value): return value
            case .floating(let value): return value
            }
        }
    }

    private static func resolveAnyTextStorage(_ storage: Any) -> (text: String, source: String?)? {
        var localizedKey: Any?
        var table: String?
        var bundle: Bundle?
        var firstText: Text?
        var secondText: Text?
        var attributed: AttributedString?
        var resource: Any?
        for child in Mirror(reflecting: storage).children {
            switch child.label {
            case "key": localizedKey = child.value
            case "table": table = unwrapOptional(child.value) as? String
            case "bundle": bundle = unwrapOptional(child.value) as? Bundle
            case "first": firstText = child.value as? Text
            case "second": secondText = child.value as? Text
            case "str": attributed = child.value as? AttributedString
            case "resource": resource = child.value
            default: break
            }
        }
        if let localizedKey {
            return resolveLocalizedStorage(localizedKey, table: table, bundle: bundle)
        }
        if let firstText, let secondText {
            let lhs = resolveText(firstText)?.text ?? ""
            let rhs = resolveText(secondText)?.text ?? ""
            let combined = lhs + rhs
            return combined.isEmpty ? nil : (combined, nil)
        }
        if let attributed {
            return (String(attributed.characters), nil)
        }
        if #available(iOS 16.0, *), let localizedResource = resource as? LocalizedStringResource {
            return (String(localized: localizedResource), "localized")
        }
        return nil
    }

    private static func resolveLocalizedStorage(
        _ localizedKey: Any,
        table: String?,
        bundle: Bundle?
    ) -> (text: String, source: String?)? {
        var keyString: String?
        var hasFormatting = false
        var rawArguments: Any?
        for child in Mirror(reflecting: localizedKey).children {
            switch child.label {
            case "key": keyString = child.value as? String
            case "hasFormatting": hasFormatting = child.value as? Bool ?? false
            case "arguments": rawArguments = child.value
            default: break
            }
        }
        guard let keyString else { return nil }
        let template = (bundle ?? .main).localizedString(forKey: keyString, value: nil, table: table)
        guard hasFormatting, let rawArguments else {
            return (template, "localizationKey")
        }
        let arguments = Mirror(reflecting: rawArguments).children.compactMap { resolveFormatArgument($0.value) }
        guard !arguments.isEmpty else {
            return (template, "localizationKey")
        }
        let formatted = formatLocalized(template, arguments: arguments)
        return (formatted, "localizationKey")
    }

    private static func resolveFormatArgument(_ argument: Any) -> ResolvedFormatArg? {
        guard let storage = field(argument, "storage") else { return nil }
        for child in Mirror(reflecting: storage).children {
            switch child.label {
            case "value":
                let tuple = Mirror(reflecting: child.value)
                var rawValue: Any?
                var rawFormatter: Any?
                for item in tuple.children {
                    if item.label == ".0" { rawValue = item.value }
                    if item.label == ".1" { rawFormatter = unwrapOptional(item.value) }
                }
                guard let value = rawValue else { return nil }
                if let formatter = rawFormatter as? Formatter, let formatted = formatter.string(for: value) {
                    return .string(formatted)
                }
                return classifyFormatValue(value)
            case "text":
                for item in Mirror(reflecting: child.value).children {
                    if let nested = item.value as? Text {
                        return .string(resolveText(nested)?.text ?? "")
                    }
                }
            default:
                break
            }
        }
        return nil
    }

    private static func classifyFormatValue(_ value: Any) -> ResolvedFormatArg {
        switch value {
        case let str as String: return .string(str)
        case let str as NSString: return .string(str as String)
        case let int as Int: return .signedInt(Int64(int))
        case let int as Int64: return .signedInt(int)
        case let int as Int32: return .signedInt(Int64(int))
        case let int as Int16: return .signedInt(Int64(int))
        case let int as Int8: return .signedInt(Int64(int))
        case let uint as UInt: return .unsignedInt(UInt64(uint))
        case let uint as UInt64: return .unsignedInt(uint)
        case let uint as UInt32: return .unsignedInt(UInt64(uint))
        case let uint as UInt16: return .unsignedInt(UInt64(uint))
        case let uint as UInt8: return .unsignedInt(UInt64(uint))
        case let double as Double: return .floating(double)
        case let float as Float: return .floating(Double(float))
        case let cgFloat as CGFloat: return .floating(Double(cgFloat))
        default: return .string(String(describing: value))
        }
    }

    private struct FormatPlaceholder {
        let range: Range<String.Index>
        let argIndex: Int
        let conversion: Character
    }

    private static func parseFormatPlaceholders(in template: String) -> [FormatPlaceholder]? {
        func digit(_ c: Character) -> Bool { c.isASCII && c.isNumber }
        var result: [FormatPlaceholder] = []
        var nextSequential = 0
        var rest = template[...]
        while let start = rest.firstIndex(of: "%") {
            rest = rest[start...].dropFirst()
            if rest.first == "%" {
                rest.removeFirst()
                result.append(FormatPlaceholder(range: start..<rest.startIndex, argIndex: -1, conversion: "%"))
                continue
            }

            let digits = rest.prefix(while: digit)
            let index: Int
            if rest[digits.endIndex...].first == "$", let position = Int(digits), position > 0 {
                index = position - 1
                rest = rest[digits.endIndex...].dropFirst()
            } else {
                index = nextSequential
                nextSequential += 1
            }

            let conversion: Character
            if rest.starts(with: "#@") {
                guard let end = rest.dropFirst(2).firstIndex(of: "@") else { return nil }
                rest = rest[end...].dropFirst()
                conversion = "#"
            } else {
                rest = rest.drop(while: { "-+ #0'".contains($0) }).drop(while: digit)
                if rest.first == "." { rest = rest.dropFirst().drop(while: digit) }
                rest = rest.drop(while: { "hlqjzZtL".contains($0) })
                guard let verb = rest.popFirst(), "@diouxXfFeEgGaAcC".contains(verb) else { return nil }
                conversion = verb
            }
            result.append(FormatPlaceholder(range: start..<rest.startIndex, argIndex: index, conversion: conversion))
        }
        return result
    }

    private static func isCompatible(conversion: Character, argument: ResolvedFormatArg) -> Bool {
        if conversion == "#" { return true }
        switch argument {
        case .string: return conversion == "@"
        case .signedInt: return "diuoxX".contains(conversion)
        case .unsignedInt: return "uoxX".contains(conversion)
        case .floating: return "fFeEgGaA".contains(conversion)
        }
    }

    private static func formatLocalized(_ template: String, arguments: [ResolvedFormatArg]) -> String {
        guard let placeholders = parseFormatPlaceholders(in: template) else {
            return template
        }
        let allCompatible = placeholders.allSatisfy { placeholder in
            if placeholder.conversion == "%" { return true }
            guard arguments.indices.contains(placeholder.argIndex) else { return false }
            return isCompatible(conversion: placeholder.conversion, argument: arguments[placeholder.argIndex])
        }
        if allCompatible {
            return String(format: template, locale: .current, arguments: arguments.map(\.cVarArg))
        }
        var output = ""
        var cursor = template.startIndex
        for placeholder in placeholders {
            output.append(contentsOf: template[cursor..<placeholder.range.lowerBound])
            if placeholder.conversion == "%" {
                output.append("%")
            } else if arguments.indices.contains(placeholder.argIndex) {
                output.append(arguments[placeholder.argIndex].textValue)
            } else {
                output.append(contentsOf: template[placeholder.range])
            }
            cursor = placeholder.range.upperBound
        }
        output.append(contentsOf: template[cursor..<template.endIndex])
        return output
    }

    static func isCoordinateSpaceTagElement(_ element: Any) -> Bool {
        let name = SwiftUIRuntime.name(element, qualified: false)
        return name == "SizedSpaceElement" || name == "CoordinateSpaceElement"
    }

    static func storageKey(_ value: Any) -> ObjectIdentifier? {
        guard let storage = field(value, "storage") else { return nil }
        return storageKeyFromStorage(storage)
    }

    static func storageKeyFromStorage(_ storage: Any) -> ObjectIdentifier? {
        guard SwiftUIRuntime.isClass(storage) else { return nil }
        return ObjectIdentifier(storage as AnyObject)
    }

    static func identifierFromStorage(_ storage: Any) -> String? {
        guard let properties = field(storage, "value", "properties") else { return nil }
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

    static func metricSizes(_ entries: Any) -> [CGSize] {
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

    static func viewTransformParts(_ transform: Any) -> (head: AnyObject?, pendingTranslation: CGSize) {
        var head: AnyObject?
        var pending = CGSize.zero
        for child in Mirror(reflecting: transform).children {
            switch child.label {
            case "head":
                head = unwrapOptional(child.value) as AnyObject?
            case "pendingTranslation":
                if let size = child.value as? CGSize { pending = size }
            default:
                break
            }
        }
        return (head, pending)
    }

    static func viewTransformNode(_ node: AnyObject) -> (element: Any?, translation: CGSize, next: AnyObject?) {
        var element: Any?
        var translation = CGSize.zero
        var next: AnyObject?
        var mirror: Mirror? = Mirror(reflecting: node)
        while let current = mirror {
            for child in current.children {
                switch child.label {
                case "element":
                    if element == nil { element = child.value }
                case "translation":
                    if let size = child.value as? CGSize { translation = size }
                case "next":
                    if next == nil { next = unwrapOptional(child.value) as AnyObject? }
                default:
                    break
                }
            }
            mirror = current.superclassMirror
        }
        return (element, translation, next)
    }

    static func transformMatrix(for element: Any) -> ProjectionTransform? {
        var matrix: Any?
        var inverse: Bool?
        for child in Mirror(reflecting: element).children {
            switch child.label {
            case "matrix": matrix = child.value
            case "inverse": inverse = child.value as? Bool
            default: break
            }
        }
        guard let matrix, let inverse else { return nil }
        if let affine = matrix as? CGAffineTransform {
            if inverse { return ProjectionTransform(affine) }
            guard abs(affine.a * affine.d - affine.b * affine.c) > 1e-12 else { return nil }
            return ProjectionTransform(affine.inverted())
        }
        if let projection = matrix as? ProjectionTransform {
            let step = inverse ? projection : projection.inverted()
            guard step.m11.isFinite, step.m12.isFinite, step.m13.isFinite,
                  step.m21.isFinite, step.m22.isFinite, step.m23.isFinite,
                  step.m31.isFinite, step.m32.isFinite, step.m33.isFinite else {
                return nil
            }
            return step
        }
        return nil
    }

    private static func unwrapOptional(_ value: Any) -> Any? {
        let mirror = Mirror(reflecting: value)
        guard mirror.displayStyle == .optional else { return value }
        return mirror.children.first?.value
    }
}
#endif
