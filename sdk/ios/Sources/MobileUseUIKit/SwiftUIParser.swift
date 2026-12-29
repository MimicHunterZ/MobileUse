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
final class ParsedSwiftUINode {
    let identity: SwiftUIIdentity?
    fileprivate(set) var ambiguousIdentity = false
    let name: String
    fileprivate(set) var source: SwiftUICallSite?
    fileprivate(set) var displayName: String?
    let storage: ObjectIdentifier?
    let frame: CGRect?
    let sharedFrame: CGRect?
    let allowsHit: Bool
    let shape: (any HitShapeModifier)?
    let slots: [StackSlot]
    let text: String?
    let label: String?
    let testID: String?
    fileprivate(set) var enabled: Bool
    fileprivate(set) var isButton = false
    fileprivate(set) var gesture: GestureBinding?
    fileprivate(set) var gestureBounds: CGRect?
    let mount: MountKind?
    let hiddenForReuse: Bool
    fileprivate(set) var textSizes: [CGSize]
    fileprivate(set) var ios: IosNodeInfo
    fileprivate(set) var children: [ParsedSwiftUINode] = []

    var bounds: CGRect {
        if let anchor = frame ?? sharedFrame { return anchor }
        return children.reduce(CGRect.null) { $0.union($1.bounds) }
    }

    fileprivate init(
        identity: SwiftUIIdentity?,
        meta: SwiftUIParser.TypeMeta,
        value: Any,
        fields: SwiftUIParser.NodeFields,
        enabled: Bool,
        inheritedEnvironment: Bool,
        frame: CGRect?,
        sharedFrame: CGRect?,
        parentMount: MountKind?
    ) {
        self.identity = identity
        self.frame = frame
        self.sharedFrame = sharedFrame
        self.enabled = enabled
        name = meta.shortName
        storage = fields.storage.flatMap(SwiftUIReflection.storageKeyFromStorage)
        allowsHit = fields.allowsHitTesting as? Bool != false
        shape = meta.isContentShapeModifier && !SwiftUIRuntime.isRectangle(value)
            ? value as? any HitShapeModifier
            : nil
        mount = meta.mountKind(parent: parentMount)
        hiddenForReuse = fields.isHiddenForReuse as? Bool == true
        testID = fields.storage.flatMap(SwiftUIReflection.identifierFromStorage)

        var parsedSlots: [StackSlot] = []
        if SwiftUIRuntime.isZStack(fields.root),
           let content = fields.content,
           let tuple = SwiftUIReflection.field(content, "value") {
            let items = Mirror(reflecting: tuple)
            if items.displayStyle == .tuple {
                let declarations = items.children.compactMap { StackSlot($0.value) }
                if declarations.count == items.children.count { parsedSlots = declarations }
            }
        }
        slots = parsedSlots

        var info = IosNodeInfo(enabledSource: inheritedEnvironment ? "inherited" : "environment")
        var parsedText: String?
        var parsedLabel: String?
        if let textValue = SwiftUIRuntime.text(value) {
            if let resolved = SwiftUIReflection.resolveText(textValue) {
                parsedText = resolved.text
                if let source = resolved.source {
                    info.textSource = source
                }
            }
            if let modifiers = SwiftUIReflection.field(textValue, "modifiers") {
                for modifier in Mirror(reflecting: modifiers).children {
                    if let label = SwiftUIReflection.field(
                        modifier.value, "anyTextModifier", "value", "label"
                    ), let description = SwiftUIRuntime.text(label) {
                        parsedLabel = SwiftUIReflection.resolveText(description)?.text
                    }
                }
            }
        }
        text = parsedText
        label = parsedLabel
        ios = info
        if let textField = fields.text,
           let entries = SwiftUIReflection.field(textField, "cache", "entries") {
            textSizes = SwiftUIReflection.metricSizes(entries)
        } else {
            textSizes = []
        }
    }

    func matches(_ slot: StackSlot) -> Bool {
        if let key = slot.storage {
            if storage == key { return true }
        } else if let label = slot.label, label == text {
            return true
        }
        return children.contains { $0.matches(slot) }
    }
}

@MainActor
enum SwiftUIParser {
    fileprivate struct TypeMeta {
        let shortName: String
        let isCustomView: Bool
        let isContentShapeModifier: Bool
        let mount: MountKind?
        let mountInPlatform: MountKind?

        func mountKind(parent: MountKind?) -> MountKind? {
            parent == .platform ? mountInPlatform : mount
        }
    }

    fileprivate struct NodeFields {
        var storage: Any?
        var allowsHitTesting: Any?
        var isHiddenForReuse: Any?
        var root: Any?
        var content: Any?
        var text: Any?
        var gesture: Any?
        var action: Any?

        var hasAny: Bool {
            storage != nil || allowsHitTesting != nil || isHiddenForReuse != nil ||
                root != nil || content != nil || text != nil || gesture != nil || action != nil
        }
    }

    private static var typeCache: [ObjectIdentifier: TypeMeta] = [:]
    private static var skippableStructTypes: Set<ObjectIdentifier> = []

    private static func typeMeta(for type: SwiftUIRuntime.Metadata, value: Any) -> TypeMeta {
        let key = ObjectIdentifier(type)
        if let cached = typeCache[key] { return cached }
        let described = SwiftUIRuntime.typeName(type, qualified: false)
        let shortName = described.prefix { $0 != "<" }.description
        let isCustomNameCandidate = !shortName.hasPrefix("_") &&
            !SwiftUIRuntime.typeName(type, qualified: true).hasPrefix("SwiftUI.")
        let meta = TypeMeta(
            shortName: shortName,
            isCustomView: isCustomNameCandidate && SwiftUIRuntime.isView(value),
            isContentShapeModifier: shortName == "_ContentShapeModifier",
            mount: MountKind(describedName: described, parent: nil),
            mountInPlatform: MountKind(describedName: described, parent: .platform)
        )
        typeCache[key] = meta
        return meta
    }

    private static func extractFields(_ value: Any) -> NodeFields {
        if SwiftUIRuntime.text(value) != nil { return NodeFields() }
        let valueTypeKey = SwiftUIRuntime.typeKey(value)
        if skippableStructTypes.contains(valueTypeKey) {
            return NodeFields()
        }
        var mirror = Mirror(reflecting: value)
        let originalStyle = mirror.displayStyle
        if originalStyle == .optional {
            guard let wrapped = mirror.children.first else { return NodeFields() }
            mirror = Mirror(reflecting: wrapped.value)
        }
        var fields = NodeFields()
        for child in mirror.children {
            guard let label = child.label else { continue }
            switch label {
            case "storage": fields.storage = child.value
            case "allowsHitTesting": fields.allowsHitTesting = child.value
            case "isHiddenForReuse": fields.isHiddenForReuse = child.value
            case "root": fields.root = child.value
            case "content": fields.content = child.value
            case "text": fields.text = child.value
            case "gesture": fields.gesture = child.value
            case "action": fields.action = child.value
            default: break
            }
        }
        if originalStyle == .struct, !fields.hasAny {
            skippableStructTypes.insert(valueTypeKey)
        }
        return fields
    }

    private struct SpaceTransform {
        static let identity = SpaceTransform(projection: ProjectionTransform(.identity))

        let projection: ProjectionTransform

        func apply(to rect: CGRect) -> CGRect {
            if projection.isIdentity { return rect }
            if projection.isAffine {
                return rect.applying(CGAffineTransform(
                    a: projection.m11, b: projection.m12,
                    c: projection.m21, d: projection.m22,
                    tx: projection.m31, ty: projection.m32
                ))
            }
            let corners = [
                CGPoint(x: rect.minX, y: rect.minY),
                CGPoint(x: rect.maxX, y: rect.minY),
                CGPoint(x: rect.minX, y: rect.maxY),
                CGPoint(x: rect.maxX, y: rect.maxY),
            ].compactMap { point -> CGPoint? in
                let w = point.x * projection.m13 + point.y * projection.m23 + projection.m33
                guard w.isFinite, abs(w) > 1e-6 else { return nil }
                let x = (point.x * projection.m11 + point.y * projection.m21 + projection.m31) / w
                let y = (point.x * projection.m12 + point.y * projection.m22 + projection.m32) / w
                guard x.isFinite, y.isFinite else { return nil }
                return CGPoint(x: x, y: y)
            }
            guard let first = corners.first else { return rect }
            var minX = first.x
            var maxX = first.x
            var minY = first.y
            var maxY = first.y
            for point in corners.dropFirst() {
                minX = min(minX, point.x)
                maxX = max(maxX, point.x)
                minY = min(minY, point.y)
                maxY = max(maxY, point.y)
            }
            return CGRect(x: minX, y: minY, width: maxX - minX, height: maxY - minY)
        }
    }

    private struct TransformState {
        var baseHead: ObjectIdentifier?
        var basePending = CGSize.zero
        var lastHead: ObjectIdentifier?
        var lastPending = CGSize.zero
        var awaitingScrollBase = false
        var current = SpaceTransform.identity
    }

    private static func isSpaceTagOnlyDelta(
        head: AnyObject?,
        pending: CGSize,
        state: TransformState
    ) -> Bool {
        guard pending == .zero || (pending == state.lastPending && head.map(ObjectIdentifier.init) != state.lastHead) else {
            return false
        }
        var cursor = head
        var sawDelta = false
        while let node = cursor {
            let nodeID = ObjectIdentifier(node)
            if nodeID == state.lastHead || nodeID == state.baseHead {
                return sawDelta
            }
            sawDelta = true
            let (element, _, next) = SwiftUIReflection.viewTransformNode(node)
            guard let element, SwiftUIReflection.isCoordinateSpaceTagElement(element) else { return false }
            cursor = next
        }
        return sawDelta && state.lastHead == nil && state.baseHead == nil
    }

    private static func resolveTransform(
        _ rawTransform: Any?,
        rawOrigin: CGPoint?,
        state: TransformState
    ) -> TransformState {
        guard let rawTransform else { return state }
        let (head, pending) = SwiftUIReflection.viewTransformParts(rawTransform)
        let headID = head.map(ObjectIdentifier.init)
        var result = state
        result.lastHead = headID
        result.lastPending = pending
        if state.awaitingScrollBase {
            result.baseHead = headID
            result.basePending = pending
            result.awaitingScrollBase = false
            result.current = .identity
            return result
        }
        if rawOrigin != .zero, isSpaceTagOnlyDelta(head: head, pending: pending, state: state) {
            return result
        }
        if headID == state.baseHead {
            let dx = pending.width - state.basePending.width
            let dy = pending.height - state.basePending.height
            result.current = (dx == 0 && dy == 0)
                ? .identity
                : SpaceTransform(projection: ProjectionTransform(CGAffineTransform(translationX: -dx, y: -dy)))
            return result
        }
        var projection = ProjectionTransform(.identity)
        if pending.width != 0 || pending.height != 0 {
            projection = projection.concatenating(
                ProjectionTransform(CGAffineTransform(translationX: -pending.width, y: -pending.height))
            )
        }
        var cursor = head
        while let node = cursor {
            if let baseHead = state.baseHead, ObjectIdentifier(node) == baseHead {
                if state.basePending.width != 0 || state.basePending.height != 0 {
                    projection = projection.concatenating(
                        ProjectionTransform(
                            CGAffineTransform(translationX: state.basePending.width, y: state.basePending.height)
                        )
                    )
                }
                break
            }
            let (element, translation, next) = SwiftUIReflection.viewTransformNode(node)
            if let element, let step = SwiftUIReflection.transformMatrix(for: element) {
                projection = projection.concatenating(step)
            }
            if translation.width != 0 || translation.height != 0 {
                projection = projection.concatenating(
                    ProjectionTransform(CGAffineTransform(translationX: -translation.width, y: -translation.height))
                )
            }
            cursor = next
        }
        result.current = SpaceTransform(projection: projection)
        return result
    }

    private struct ParseState {
        let iosMajor: Int
        var candidates: [SwiftUIIdentity: ParsedSwiftUINode] = [:]
        var sawPosition = false
        var sawSize = false
        var firstPartialType: SwiftUIRuntime.Metadata?
        #if MOBILEUSE_PERFORMANCE
        var recordCount = 0
        #endif
    }

    #if MOBILEUSE_PERFORMANCE
    static func parse(_ records: [SwiftUIRecord], iosMajor: Int, trace: PerformanceTrace?) throws -> [ParsedSwiftUINode] {
        var state = ParseState(iosMajor: iosMajor)
        defer { trace?.swiftuiRecords += state.recordCount }
        return try parse(records, state: &state)
    }
    #else
    static func parse(_ records: [SwiftUIRecord], iosMajor: Int) throws -> [ParsedSwiftUINode] {
        var state = ParseState(iosMajor: iosMajor)
        return try parse(records, state: &state)
    }
    #endif

    // Reading accessibilityElements can add a separate zero-size root to a live host.
    // Only peel inert modifier pairs. Never infer enabled from an unrelated root.
    private static func auxiliaryContent(_ root: SwiftUIRecord, among roots: [SwiftUIRecord]) -> SwiftUIRecord? {
        guard root.properties[.environment] == nil,
              root.properties[.size] as? CGSize == .zero,
              root.properties[.position] is CGPoint,
              root.properties.keys.allSatisfy({ $0 == .position || $0 == .size || $0 == .transform }),
              roots.contains(where: { other in
                  guard other.properties[.environment] is SwiftUIRuntime.Environment,
                        other.properties[.position] is CGPoint,
                        let size = other.properties[.size] as? CGSize else { return false }
                  return size.width > 0 && size.height > 0
              }) else { return nil }

        var content = root
        while content.properties[.environment] == nil {
            guard content.children.count == 1, let modifier = content.children.first,
                  SwiftUIRuntime.wraps(content.type, modifier.type), SwiftUIRuntime.isViewModifier(modifier.value),
                  modifier.properties.isEmpty, !(modifier.value is any HitShapeModifier),
                  !extractFields(modifier.value).hasAny,
                  modifier.children.count == 1, let next = modifier.children.first,
                  next.properties.keys.allSatisfy({ $0 == .environment }) else { return nil }
            content = next
        }
        var pending = content.children
        while let child = pending.popLast() {
            guard child.properties.keys.allSatisfy({ $0 == .environment }) else { return nil }
            pending.append(contentsOf: child.children)
        }
        return content
    }

    private static func parse(_ records: [SwiftUIRecord], state: inout ParseState) throws -> [ParsedSwiftUINode] {
        let nodes = try records.map { record in
            try read(
                auxiliaryContent(record, among: records) ?? record,
                inheritedEnabled: nil,
                inheritedSource: nil,
                sharedFrame: nil,
                identifierOwner: nil,
                layoutOwner: nil,
                parentMount: nil,
                customViewName: nil,
                transformState: TransformState(),
                state: &state
            )
        }
        if let partialType = state.firstPartialType, !(state.sawPosition && state.sawSize) {
            throw CaptureError(.unsupported, "Unrecognized SwiftUI debug layout for \(partialType)")
        }
        return nodes
    }

    private static func read(
        _ record: SwiftUIRecord,
        inheritedEnabled: Bool?,
        inheritedSource: SwiftUICallSite?,
        sharedFrame: CGRect?,
        identifierOwner: ParsedSwiftUINode?,
        layoutOwner: ParsedSwiftUINode?,
        parentMount: MountKind?,
        customViewName: String?,
        transformState: TransformState,
        state: inout ParseState
    ) throws -> ParsedSwiftUINode {
        try Task.checkCancellation()
        #if MOBILEUSE_PERFORMANCE
        state.recordCount += 1
        #endif
        let data = record.properties
        let children = record.children
        let type = record.type
        let value = record.value
        let environment = data[.environment] as? SwiftUIRuntime.Environment
        guard environment != nil || data[.environment] == nil else {
            throw CaptureError(.unsupported, "Unrecognized SwiftUI debug environment for \(type)")
        }
        guard let enabled = environment?.isEnabled ?? inheritedEnabled else {
            throw CaptureError(.unsupported, "SwiftUI debug environment unavailable for \(type)")
        }
        let rawPosition = data[.position]
        let rawSize = data[.size]
        let origin = rawPosition as? CGPoint
        let size = rawSize as? CGSize
        guard (rawPosition == nil || origin != nil), (rawSize == nil || size != nil) else {
            throw CaptureError(.unsupported, "Unrecognized SwiftUI debug layout for \(type)")
        }
        let nextTransform = resolveTransform(data[.transform], rawOrigin: origin, state: transformState)
        if origin != nil { state.sawPosition = true }
        if size != nil { state.sawSize = true }
        let frame: CGRect?
        if let origin, let size {
            frame = nextTransform.current.apply(to: CGRect(origin: origin, size: size))
        } else {
            if origin != nil || size != nil, state.firstPartialType == nil {
                state.firstPartialType = type
            }
            frame = nil
        }

        let meta = typeMeta(for: type, value: value)
        let fields = extractFields(value)
        let node = ParsedSwiftUINode(
            identity: record.identity,
            meta: meta,
            value: value,
            fields: fields,
            enabled: enabled,
            inheritedEnvironment: environment == nil,
            frame: frame,
            sharedFrame: sharedFrame,
            parentMount: parentMount
        )
        if let key = record.identity, let previous = state.candidates.updateValue(node, forKey: key) {
            previous.ambiguousIdentity = true
            node.ambiguousIdentity = true
        }
        let source = environment == nil ? inheritedSource : environment?.mobileUseSource
        node.source = source
        let tagged = node.testID == nil ? identifierOwner : node
        let measured = frame == nil ? layoutOwner : node
        let currentCustomView = customViewName ?? (meta.isCustomView ? node.name : nil)
        let gesture = fields.gesture.flatMap(SwiftUIRuntime.gesture)
        let isButton = gesture != nil && SwiftUIRuntime.isAction(fields.action)
        if isButton {
            let owner = tagged ?? measured ?? node
            owner.source = source
            owner.isButton = true
            owner.displayName = currentCustomView ?? "Button"
            owner.gestureBounds = measured?.frame
            owner.enabled = enabled
            owner.ios.enabledSource = "actionEnvironment"
            owner.ios.actionSource = "gesture+action"
        } else if let gesture {
            node.gesture = gestureBinding(value, gesture: gesture, iosMajor: state.iosMajor)
        }

        let unary = children.count == 1
        let entersScroll = node.mount == .scroll
        var childTransform = nextTransform
        if entersScroll {
            childTransform.awaitingScrollBase = true
            childTransform.current = .identity
        }
        node.children.reserveCapacity(children.count)
        for child in children {
            let branch = try read(
                child,
                inheritedEnabled: enabled,
                inheritedSource: source,
                sharedFrame: entersScroll ? nil : (unary ? frame ?? sharedFrame : nil),
                identifierOwner: unary && !isButton ? tagged : nil,
                layoutOwner: unary && !isButton ? measured : nil,
                parentMount: node.mount,
                customViewName: unary && !isButton ? currentCustomView : nil,
                transformState: childTransform,
                state: &state
            )
            node.children.append(branch)
        }
        if node.textSizes.isEmpty, node.children.count == 1 {
            node.textSizes = node.children[0].textSizes
        }
        return node
    }
}
#endif
