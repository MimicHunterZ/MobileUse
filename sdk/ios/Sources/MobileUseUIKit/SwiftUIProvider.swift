#if DEBUG && os(iOS) && targetEnvironment(simulator)
#if !MOBILEUSE_SINGLE_MODULE
import MobileUseCore
import MobileUseProtocol
#endif
import SwiftUI
import UIKit

@MainActor
protocol SwiftUIDebugHost {}

extension _UIHostingView: SwiftUIDebugHost {}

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
        let graph = try SwiftUIAttributeGraph.shared.get()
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
        let trees = try trace?.measure(\.swiftuiParseNs) { try SwiftUIParser.parse(records, trace: trace) }
            ?? SwiftUIParser.parse(records, trace: nil)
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
        let trees = try SwiftUIParser.parse(records)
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
final class ParsedSwiftUINode {
    let identity: SwiftUIIdentity?
    let name: String
    let source: SwiftUICallSite?
    let displayName: String?
    let storage: ObjectIdentifier?
    let frame: CGRect?
    let sharedFrame: CGRect?
    let allowsHit: Bool
    let shape: (any HitShapeModifier)?
    let slots: [StackSlot]
    let text: String?
    let label: String?
    let testID: String?
    let enabled: Bool
    let isButton: Bool
    let gesture: GestureBinding?
    let gestureBounds: CGRect?
    let mount: MountKind?
    let hiddenForReuse: Bool
    let textSizes: [CGSize]
    let ios: IosNodeInfo
    let children: [ParsedSwiftUINode]

    var bounds: CGRect {
        if let anchor = frame ?? sharedFrame { return anchor }
        return children.reduce(CGRect.null) { $0.union($1.bounds) }
    }

    init(
        identity: SwiftUIIdentity?,
        name: String,
        source: SwiftUICallSite?,
        displayName: String?,
        storage: ObjectIdentifier?,
        frame: CGRect?,
        sharedFrame: CGRect?,
        allowsHit: Bool,
        shape: (any HitShapeModifier)?,
        slots: [StackSlot],
        text: String?,
        label: String?,
        testID: String?,
        enabled: Bool,
        isButton: Bool,
        gesture: GestureBinding?,
        gestureBounds: CGRect?,
        mount: MountKind?,
        hiddenForReuse: Bool,
        textSizes: [CGSize],
        ios: IosNodeInfo,
        children: [ParsedSwiftUINode]
    ) {
        self.identity = identity
        self.name = name
        self.source = source
        self.displayName = displayName
        self.storage = storage
        self.frame = frame
        self.sharedFrame = sharedFrame
        self.allowsHit = allowsHit
        self.shape = shape
        self.slots = slots
        self.text = text
        self.label = label
        self.testID = testID
        self.enabled = enabled
        self.isButton = isButton
        self.gesture = gesture
        self.gestureBounds = gestureBounds
        self.mount = mount
        self.hiddenForReuse = hiddenForReuse
        self.textSizes = textSizes
        self.ios = ios
        self.children = children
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

private protocol ModifierWrapper {
    static var wrappedModifier: Any.Type { get }
}

extension ModifiedContent: ModifierWrapper {
    fileprivate static var wrappedModifier: Any.Type { Modifier.self }
}

@MainActor
private enum SwiftUIParser {
    private struct TypeMeta {
        let shortName: String
        let isCustomNameCandidate: Bool
        let isContentShapeModifier: Bool
        let mount: MountKind?
        let mountInPlatform: MountKind?
        var isView: Bool?

        func mountKind(parent: MountKind?) -> MountKind? {
            parent == .platform ? mountInPlatform : mount
        }
    }

    private struct NodeFields {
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

    private static func typeMeta(for type: Any.Type) -> TypeMeta {
        let key = ObjectIdentifier(type)
        if let cached = typeCache[key] { return cached }
        let described = _typeName(type, qualified: false)
        let shortName = described.prefix { $0 != "<" }.description
        let isCustomNameCandidate = !shortName.hasPrefix("_") &&
            !_typeName(type, qualified: true).hasPrefix("SwiftUI.")
        let meta = TypeMeta(
            shortName: shortName,
            isCustomNameCandidate: isCustomNameCandidate,
            isContentShapeModifier: shortName == "_ContentShapeModifier",
            mount: MountKind(describedName: described, parent: nil),
            mountInPlatform: MountKind(describedName: described, parent: .platform),
            isView: nil
        )
        typeCache[key] = meta
        return meta
    }

    private static func isCustomView(type: Any.Type, meta: TypeMeta, value: Any) -> Bool {
        guard meta.isCustomNameCandidate else { return false }
        if let cached = meta.isView { return cached }
        let result = value is any View
        var updated = meta
        updated.isView = result
        typeCache[ObjectIdentifier(type)] = updated
        return result
    }

    private static func extractFields(_ value: Any) -> NodeFields {
        if value is Text { return NodeFields() }
        let valueTypeKey = ObjectIdentifier(Swift.type(of: value))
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

    @MainActor
    private final class DraftNode {
        let identity: SwiftUIIdentity?
        let name: String
        var source: SwiftUICallSite?
        var displayName: String?
        let storage: ObjectIdentifier?
        let frame: CGRect?
        let sharedFrame: CGRect?
        let allowsHit: Bool
        let shape: (any HitShapeModifier)?
        let slots: [StackSlot]
        let text: String?
        let label: String?
        let testID: String?
        var enabled: Bool
        var isButton = false
        var gesture: GestureBinding?
        var gestureBounds: CGRect?
        let mount: MountKind?
        let hiddenForReuse: Bool
        var textSizes: [CGSize]
        var ios: IosNodeInfo
        var children: [DraftNode] = []

        init(
            identity: SwiftUIIdentity?,
            meta: TypeMeta,
            value: Any,
            fields: NodeFields,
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
            shape = meta.isContentShapeModifier && !(value is _ContentShapeModifier<Rectangle>)
                ? value as? any HitShapeModifier
                : nil
            mount = meta.mountKind(parent: parentMount)
            hiddenForReuse = fields.isHiddenForReuse as? Bool == true
            testID = fields.storage.flatMap(SwiftUIReflection.identifierFromStorage)

            var parsedSlots: [StackSlot] = []
            if fields.root is _ZStackLayout,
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
            if let textValue = value as? Text {
                if let resolved = SwiftUIReflection.resolveText(textValue) {
                    parsedText = resolved.text
                    if let source = resolved.source {
                        info.textSource = source
                    }
                }
                if let modifiers = SwiftUIReflection.field(textValue, "modifiers") {
                    for modifier in Mirror(reflecting: modifiers).children {
                        if let description = SwiftUIReflection.field(
                            modifier.value, "anyTextModifier", "value", "label"
                        ) as? Text {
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

        func seal() -> ParsedSwiftUINode {
            ParsedSwiftUINode(
                identity: identity,
                name: name,
                source: source,
                displayName: displayName,
                storage: storage,
                frame: frame,
                sharedFrame: sharedFrame,
                allowsHit: allowsHit,
                shape: shape,
                slots: slots,
                text: text,
                label: label,
                testID: testID,
                enabled: enabled,
                isButton: isButton,
                gesture: gesture,
                gestureBounds: gestureBounds,
                mount: mount,
                hiddenForReuse: hiddenForReuse,
                textSizes: textSizes,
                ios: ios,
                children: children.map { $0.seal() }
            )
        }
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
        static let root = TransformState(
            baseHead: nil,
            basePending: .zero,
            lastHead: nil,
            lastPending: .zero,
            awaitingScrollBase: false,
            current: .identity
        )

        let baseHead: ObjectIdentifier?
        let basePending: CGSize
        let lastHead: ObjectIdentifier?
        let lastPending: CGSize
        let awaitingScrollBase: Bool
        let current: SpaceTransform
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
            if element == nil || !SwiftUIReflection.isCoordinateSpaceTagElement(element!) {
                return false
            }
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
        if state.awaitingScrollBase {
            return TransformState(
                baseHead: headID,
                basePending: pending,
                lastHead: headID,
                lastPending: pending,
                awaitingScrollBase: false,
                current: .identity
            )
        }
        if rawOrigin != .zero, isSpaceTagOnlyDelta(head: head, pending: pending, state: state) {
            return TransformState(
                baseHead: state.baseHead,
                basePending: state.basePending,
                lastHead: headID,
                lastPending: pending,
                awaitingScrollBase: false,
                current: state.current
            )
        }
        if headID == state.baseHead {
            let dx = pending.width - state.basePending.width
            let dy = pending.height - state.basePending.height
            let current = (dx == 0 && dy == 0)
                ? SpaceTransform.identity
                : SpaceTransform(projection: ProjectionTransform(CGAffineTransform(translationX: -dx, y: -dy)))
            return TransformState(
                baseHead: state.baseHead,
                basePending: state.basePending,
                lastHead: headID,
                lastPending: pending,
                awaitingScrollBase: false,
                current: current
            )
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
        return TransformState(
            baseHead: state.baseHead,
            basePending: state.basePending,
            lastHead: headID,
            lastPending: pending,
            awaitingScrollBase: false,
            current: SpaceTransform(projection: projection)
        )
    }

    private struct LayoutCoverage {
        var sawPosition = false
        var sawSize = false
        var firstPartialType: Any.Type?
        #if MOBILEUSE_PERFORMANCE
        var recordCount = 0
        #endif
    }

    #if MOBILEUSE_PERFORMANCE
    static func parse(_ records: [SwiftUIRecord], trace: PerformanceTrace?) throws -> [ParsedSwiftUINode] {
        var coverage = LayoutCoverage()
        defer { trace?.swiftuiRecords += coverage.recordCount }
        return try parse(records, coverage: &coverage)
    }
    #else
    static func parse(_ records: [SwiftUIRecord]) throws -> [ParsedSwiftUINode] {
        var coverage = LayoutCoverage()
        return try parse(records, coverage: &coverage)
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
                  guard other.properties[.environment] is EnvironmentValues,
                        other.properties[.position] is CGPoint,
                        let size = other.properties[.size] as? CGSize else { return false }
                  return size.width > 0 && size.height > 0
              }) else { return nil }

        var content = root
        while content.properties[.environment] == nil {
            guard let wrapper = content.type as? any ModifierWrapper.Type,
                  content.children.count == 1, let modifier = content.children.first,
                  modifier.type == wrapper.wrappedModifier, modifier.value is any ViewModifier,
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

    private static func parse(_ records: [SwiftUIRecord], coverage: inout LayoutCoverage) throws -> [ParsedSwiftUINode] {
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
                transformState: .root,
                coverage: &coverage
            ).seal()
        }
        if let partialType = coverage.firstPartialType, !(coverage.sawPosition && coverage.sawSize) {
            throw CaptureError(.unsupported, "Unrecognized SwiftUI debug layout for \(partialType)")
        }
        return nodes
    }

    private static func read(
        _ record: SwiftUIRecord,
        inheritedEnabled: Bool?,
        inheritedSource: SwiftUICallSite?,
        sharedFrame: CGRect?,
        identifierOwner: DraftNode?,
        layoutOwner: DraftNode?,
        parentMount: MountKind?,
        customViewName: String?,
        transformState: TransformState,
        coverage: inout LayoutCoverage
    ) throws -> DraftNode {
        try Task.checkCancellation()
        #if MOBILEUSE_PERFORMANCE
        coverage.recordCount += 1
        #endif
        let data = record.properties
        let children = record.children
        let type = record.type
        let value = record.value
        let environment = data[.environment] as? EnvironmentValues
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
        if origin != nil { coverage.sawPosition = true }
        if size != nil { coverage.sawSize = true }
        let frame: CGRect?
        if let origin, let size {
            frame = nextTransform.current.apply(to: CGRect(origin: origin, size: size))
        } else {
            if origin != nil || size != nil, coverage.firstPartialType == nil {
                coverage.firstPartialType = type
            }
            frame = nil
        }

        let meta = typeMeta(for: type)
        let fields = extractFields(value)
        let draft = DraftNode(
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
        let source = environment == nil ? inheritedSource : environment?.mobileUseSource
        draft.source = source
        let tagged = draft.testID == nil ? identifierOwner : draft
        let measured = frame == nil ? layoutOwner : draft
        let isCustomView = isCustomView(type: type, meta: meta, value: value)
        let currentCustomView = customViewName ?? (isCustomView ? draft.name : nil)
        let gesture = fields.gesture as? any Gesture
        let isButton = gesture != nil && fields.action is () -> Void
        if isButton {
            let owner = tagged ?? measured ?? draft
            owner.source = source
            owner.isButton = true
            owner.displayName = currentCustomView ?? "Button"
            owner.gestureBounds = measured?.frame
            owner.enabled = enabled
            owner.ios.enabledSource = "actionEnvironment"
            owner.ios.actionSource = "gesture+action"
        } else if let gesture {
            draft.gesture = gestureBinding(value, gesture: gesture)
        }

        let unary = children.count == 1
        let entersScroll = draft.mount == .scroll
        let childTransform = entersScroll
            ? TransformState(
                baseHead: nextTransform.baseHead,
                basePending: nextTransform.basePending,
                lastHead: nextTransform.lastHead,
                lastPending: nextTransform.lastPending,
                awaitingScrollBase: true,
                current: .identity
            )
            : nextTransform
        for child in children {
            let branch = try read(
                child,
                inheritedEnabled: enabled,
                inheritedSource: source,
                sharedFrame: entersScroll ? nil : (unary ? frame ?? sharedFrame : nil),
                identifierOwner: unary && !isButton ? tagged : nil,
                layoutOwner: unary && !isButton ? measured : nil,
                parentMount: draft.mount,
                customViewName: unary && !isButton ? currentCustomView : nil,
                transformState: childTransform,
                coverage: &coverage
            )
            draft.children.append(branch)
        }
        if draft.textSizes.isEmpty, draft.children.count == 1 {
            draft.textSizes = draft.children[0].textSizes
        }
        return draft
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

    private struct BranchOverride {
        let stackIndex: Int
        let zIndex: Double
        let allowsHit: Bool
    }

    private struct OrderedBranch {
        let node: ParsedSwiftUINode
        let override: BranchOverride
        let conditional: Bool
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
    private var candidates: [SwiftUIIdentity: Int] = [:]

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
        var pending = roots
        while let node = pending.popLast() {
            if let key = node.identity { candidates[key, default: 0] += 1 }
            pending += node.children
        }
        let frozen = try roots.map { root in
            let state = FreezeState(space: rootSpace, hidden: false, allowsHit: true, inButton: false)
            return try freeze(root, state: state, branchOverride: nil).raw
        }
        guard hasResolvedLayout else {
            throw CaptureError(.internal, "SwiftUI snapshot merge failed: missing layout")
        }
        return frozen
    }

    private func freeze(
        _ node: ParsedSwiftUINode,
        state: FreezeState,
        branchOverride: BranchOverride?
    ) throws -> FrozenNode {
        try Task.checkCancellation()
        let id = registry.idForCandidate(
            provider: SwiftUIProvider.providerId, host: host,
            identity: node.identity,
            ambiguous: node.identity.map { candidates[$0] != 1 } ?? false
        ) { identity in
            SwiftUINodeHandle(host: host, identity: identity, source: node.source)
        }
        let hidden = state.hidden || node.hiddenForReuse || (node.text != nil && node.frame?.isEmpty == true)
        var ios = node.ios
        if let mountMeta = mounts.metadata(for: node) {
            ios.mountCandidates = mountMeta.candidates
            ios.mountSource = mountMeta.source
        }
        if let branchOverride {
            ios.stackIndex = branchOverride.stackIndex
            ios.zIndex = branchOverride.zIndex
        }
        let order = node.slots.isEmpty ? nil : orderedBranches(for: node)
        if !node.slots.isEmpty {
            ios.paintOrder = order == nil ? "ambiguous" : "zIndex+tuple"
        }
        let nodeAllowsHit = node.allowsHit && (branchOverride?.allowsHit ?? true)
        let allowsHit = state.allowsHit && nodeAllowsHit
        if !allowsHit && (node.isButton || !nodeAllowsHit) {
            ios.allowsHitTesting = false
        }

        let childOverrides = Dictionary(
            uniqueKeysWithValues: (order ?? []).map { (ObjectIdentifier($0.node), $0.override) }
        )
        let childSpace: LayoutSpace
        if let scroll = mounts.scrollView(for: node) {
            childSpace = state.space.content(of: scroll)
        } else if node.mount == .scroll, !node.bounds.isNull {
            childSpace = state.space.unmountedScroll(bounds: node.bounds)
        } else {
            childSpace = state.space
        }
        var nested: [RawNode] = []
        var childTargets: [ObjectIdentifier: [Occlusion.StackMember]] = [:]
        var frozenChildren: [FrozenNode] = []
        for child in node.children {
            let childState = FreezeState(
                space: childSpace,
                hidden: hidden,
                allowsHit: allowsHit,
                inButton: state.inButton || node.isButton
            )
            let frozen = try freeze(child, state: childState, branchOverride: childOverrides[ObjectIdentifier(child)])
            nested.append(frozen.raw)
            childTargets[ObjectIdentifier(child)] = frozen.targets
            frozenChildren.append(frozen)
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
        if let order {
            occlusion.stack(id, branches: order.map { branch in
                Occlusion.StackBranch(
                    targets: childTargets[ObjectIdentifier(branch.node)] ?? [],
                    conditional: branch.conditional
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

    private func orderedBranches(for node: ParsedSwiftUINode) -> [OrderedBranch]? {
        guard node.slots.count == node.children.count else { return nil }
        var unmatched = node.children
        var ordered = [Int: ParsedSwiftUINode]()
        for index in node.slots.indices {
            let slot = node.slots[index]
            guard slot.storage != nil || slot.label != nil else { continue }
            let matches = unmatched.filter { $0.matches(slot) }
            guard matches.count == 1 else { return nil }
            ordered[index] = matches[0]
            unmatched.removeAll { $0 === matches[0] }
        }
        if unmatched.count == 1, let index = node.slots.indices.first(where: { ordered[$0] == nil }) {
            ordered[index] = unmatched[0]
        }
        guard ordered.count == node.slots.count else { return nil }
        return node.slots.indices.sorted { node.slots[$0].zIndex < node.slots[$1].zIndex }.compactMap { index in
            guard let branch = ordered[index] else { return nil }
            let slot = node.slots[index]
            return OrderedBranch(
                node: branch,
                override: BranchOverride(stackIndex: index, zIndex: slot.zIndex, allowsHit: slot.allowsHit),
                conditional: slot.conditional
            )
        }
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
            let drawing = layer.delegate.map { String(describing: type(of: $0)) == "CGDrawingView" }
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

    static func resolveText(_ text: Text) -> (text: String, source: String?)? {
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
        let isEscapedPercent: Bool
    }

    private static func parseFormatPlaceholders(in template: String) -> [FormatPlaceholder]? {
        var result: [FormatPlaceholder] = []
        var nextSequential = 0
        var i = template.startIndex
        while i < template.endIndex {
            guard template[i] == "%" else {
                i = template.index(after: i)
                continue
            }
            let start = i
            var cursor = template.index(after: i)
            guard cursor < template.endIndex else { return nil }
            if template[cursor] == "%" {
                let end = template.index(after: cursor)
                result.append(FormatPlaceholder(range: start..<end, argIndex: -1, conversion: "%", isEscapedPercent: true))
                i = end
                continue
            }
            var explicitIndex: Int?
            let digitsStart = cursor
            while cursor < template.endIndex, template[cursor].isASCII, template[cursor].isNumber {
                cursor = template.index(after: cursor)
            }
            if cursor > digitsStart, cursor < template.endIndex, template[cursor] == "$",
               let parsed = Int(template[digitsStart..<cursor]), parsed > 0 {
                explicitIndex = parsed - 1
                cursor = template.index(after: cursor)
            } else {
                cursor = digitsStart
            }
            if cursor < template.endIndex, template[cursor] == "#" {
                let afterHash = template.index(after: cursor)
                if afterHash < template.endIndex, template[afterHash] == "@" {
                    var nameEnd = template.index(after: afterHash)
                    while nameEnd < template.endIndex, template[nameEnd] != "@" {
                        nameEnd = template.index(after: nameEnd)
                    }
                    guard nameEnd < template.endIndex else { return nil }
                    let end = template.index(after: nameEnd)
                    let argIndex = explicitIndex ?? {
                        let idx = nextSequential
                        nextSequential += 1
                        return idx
                    }()
                    result.append(FormatPlaceholder(range: start..<end, argIndex: argIndex, conversion: "#", isEscapedPercent: false))
                    i = end
                    continue
                }
            }
            while cursor < template.endIndex, "-+ #0'".contains(template[cursor]) {
                cursor = template.index(after: cursor)
            }
            while cursor < template.endIndex, template[cursor].isASCII, template[cursor].isNumber {
                cursor = template.index(after: cursor)
            }
            if cursor < template.endIndex, template[cursor] == "." {
                cursor = template.index(after: cursor)
                while cursor < template.endIndex, template[cursor].isASCII, template[cursor].isNumber {
                    cursor = template.index(after: cursor)
                }
            }
            while cursor < template.endIndex, "hlqjzZtL".contains(template[cursor]) {
                cursor = template.index(after: cursor)
            }
            guard cursor < template.endIndex else { return nil }
            let conversion = template[cursor]
            guard "@diouxXfFeEgGaAcC".contains(conversion) else { return nil }
            let end = template.index(after: cursor)
            let argIndex = explicitIndex ?? {
                let idx = nextSequential
                nextSequential += 1
                return idx
            }()
            result.append(FormatPlaceholder(range: start..<end, argIndex: argIndex, conversion: conversion, isEscapedPercent: false))
            i = end
        }
        return result
    }

    private static func isCompatible(conversion: Character, argument: ResolvedFormatArg) -> Bool {
        switch conversion {
        case "#":
            return true
        case "@":
            if case .string = argument { return true }
            return false
        case "d", "i":
            if case .signedInt = argument { return true }
            return false
        case "u", "o", "x", "X":
            if case .unsignedInt = argument { return true }
            if case .signedInt = argument { return true }
            return false
        case "f", "F", "e", "E", "g", "G", "a", "A":
            if case .floating = argument { return true }
            return false
        default:
            return false
        }
    }

    private static func formatLocalized(_ template: String, arguments: [ResolvedFormatArg]) -> String {
        guard let placeholders = parseFormatPlaceholders(in: template) else {
            return template
        }
        let allCompatible = placeholders.allSatisfy { placeholder in
            if placeholder.isEscapedPercent { return true }
            guard placeholder.argIndex >= 0, placeholder.argIndex < arguments.count else { return false }
            return isCompatible(conversion: placeholder.conversion, argument: arguments[placeholder.argIndex])
        }
        if allCompatible {
            return String(format: template, locale: .current, arguments: arguments.map(\.cVarArg))
        }
        var output = ""
        var cursor = template.startIndex
        for placeholder in placeholders {
            output.append(contentsOf: template[cursor..<placeholder.range.lowerBound])
            if placeholder.isEscapedPercent {
                output.append("%")
            } else if placeholder.argIndex >= 0, placeholder.argIndex < arguments.count {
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
        let name = _typeName(Swift.type(of: element), qualified: false)
        return name == "SizedSpaceElement" || name == "CoordinateSpaceElement"
    }

    static func storageKey(_ value: Any) -> ObjectIdentifier? {
        guard let storage = field(value, "storage") else { return nil }
        return storageKeyFromStorage(storage)
    }

    static func storageKeyFromStorage(_ storage: Any) -> ObjectIdentifier? {
        guard Swift.type(of: storage) is AnyClass else { return nil }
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
