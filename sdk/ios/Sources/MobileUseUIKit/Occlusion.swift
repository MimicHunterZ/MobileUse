#if DEBUG && os(iOS)
#if !MOBILEUSE_SINGLE_MODULE
import MobileUseCore
import MobileUseProtocol
#endif
import UIKit

struct RectPayload: Encodable {
    let x: Double
    let y: Double
    let width: Double
    let height: Double

    init(_ rect: CGRect) {
        x = rect.minX
        y = rect.minY
        width = rect.width
        height = rect.height
    }

    var jsonValue: JsonValue {
        .object(["x": .double(x), "y": .double(y), "width": .double(width), "height": .double(height)])
    }
}

private struct OcclusionBlockerPayload: Encodable {
    let byId: Int
    let byName: String
    let source: String
    let inferred: Bool
    let cells: [CGRect]?

    var jsonValue: JsonValue {
        var fields: [String: JsonValue] = [
            "byId": .int(Int64(byId)),
            "byName": .string(byName),
            "source": .string(source),
            "inferred": .bool(inferred),
        ]
        if let cells { fields["cells"] = .array(cells.map(\.json)) }
        return .object(fields)
    }
}

private struct OcclusionEvidencePayload: Encodable {
    let tested: RectPayload
    let remaining: [RectPayload]
    let coverage: String
    let blockers: [OcclusionBlockerPayload]

    var jsonValue: JsonValue {
        .object([
            "tested": tested.jsonValue,
            "remaining": .array(remaining.map(\.jsonValue)),
            "coverage": .string(coverage),
            "blockers": .array(blockers.map(\.jsonValue)),
        ])
    }
}

extension CGRect {
    var json: JsonValue {
        RectPayload(self).jsonValue
    }

    fileprivate func subtract(_ other: CGRect) -> [CGRect] {
        let overlap = intersection(other)
        guard !overlap.isEmpty else { return [self] }
        return [
            CGRect(x: minX, y: minY, width: width, height: overlap.minY - minY),
            CGRect(x: minX, y: overlap.maxY, width: width, height: maxY - overlap.maxY),
            CGRect(x: minX, y: overlap.minY, width: overlap.minX - minX, height: overlap.height),
            CGRect(x: overlap.maxX, y: overlap.minY, width: maxX - overlap.maxX, height: overlap.height),
        ].filter { !$0.isEmpty }
    }
}

@MainActor
final class Occlusion {
    struct Target {
        let id: Int
        let name: String
        let owner: UIView
        let rect: CGRect
        let hasPath: Bool
        let textOnly: Bool
        let emptyInput: Bool
    }

    enum StackMember {
        case target(Int)
        case mount(Int)
    }

    struct StackBranch {
        let targets: [StackMember]
        let conditional: Bool
    }

    private struct Blocker {
        let id: Int
        let name: String
        let source: String
        let rect: CGRect
        let hasPath: Bool
    }

    private var transformed: Set<Int> = []
    private var targets: [Int: Target] = [:]
    private var orders: [(id: Int, branches: [StackBranch])] = []
    private var stacks: [Int: [Target]] = [:]
    private var placeholders: Set<Int> = []

    func register(_ node: RawNode, owner: UIView, rect: CGRect) -> Target? {
        guard node.visibility == nil, !rect.isEmpty else { return nil }
        if node.ext?["hitPath"] != nil { transformed.insert(node.id) }
        let hasGesture = node.ext?["gesture"] != nil
        let textOnly = node.actions.isEmpty && node.state.focused == nil && node.state.checked == nil && !hasGesture
        guard !textOnly || node.text?.isEmpty == false else { return nil }
        let target = Target(
            id: node.id,
            name: node.simpleName,
            owner: owner,
            rect: rect,
            hasPath: node.ext?["hitPath"] != nil,
            textOnly: textOnly,
            emptyInput: node.state.focused != nil && (node.text?.isEmpty ?? true)
        )
        targets[node.id] = target
        return target
    }

    func unregister(_ root: RawNode) {
        var stack = [root]
        while let node = stack.popLast() {
            transformed.remove(node.id)
            targets.removeValue(forKey: node.id)
            if let children = node.children, !children.isEmpty {
                stack.append(contentsOf: children)
            }
        }
    }

    func stack(_ id: Int, branches: [StackBranch]) {
        orders.append((id, branches))
    }

    private func resolveStacks(_ roots: [RawNode]) throws {
        guard !orders.isEmpty else { return }
        var mounts = Set<Int>()
        for order in orders {
            for branch in order.branches {
                for case .mount(let id) in branch.targets { mounts.insert(id) }
            }
        }

        var mountedTargets: [Int: [Target]] = [:]
        if !mounts.isEmpty {
            let byID = Dictionary(uniqueKeysWithValues: orders.map { ($0.id, $0.branches) })
            orders.removeAll(keepingCapacity: true)
            var stack = roots
            while let node = stack.popLast() {
                try Task.checkCancellation()
                if let branches = byID[node.id] { orders.append((node.id, branches)) }
                if mounts.contains(node.id) {
                    var pending = [node]
                    while let child = pending.popLast() {
                        try Task.checkCancellation()
                        if let target = targets[child.id] { mountedTargets[node.id, default: []].append(target) }
                        if let children = child.children { pending.append(contentsOf: children.reversed()) }
                    }
                }
                if let children = node.children { stack.append(contentsOf: children) }
            }
            // A nested stack can arrive after its parent. Apply outer blockers last.
            orders.reverse()
        }
        for order in orders {
            try Task.checkCancellation()
            var higher: [Target] = []
            for branch in order.branches.reversed() {
                var members: [Target] = []
                for member in branch.targets {
                    switch member {
                    case .target(let id):
                        if let target = targets[id] { members.append(target) }
                    case .mount(let id):
                        if let nested = mountedTargets[id] { members.append(contentsOf: nested) }
                    }
                }
                for target in members {
                    var above = higher
                    if branch.conditional, members.count == 1, target.textOnly, let editor = higher.last,
                       editor.emptyInput, editor.rect.contains(target.rect) {
                        placeholders.insert(target.id)
                        above.removeLast()
                    }
                    let overlaps = above.filter { !$0.rect.intersection(target.rect).isEmpty }
                    if !overlaps.isEmpty { stacks[target.id] = overlaps + (stacks[target.id] ?? []) }
                }
                higher += members.filter { !$0.textOnly }
            }
        }
    }

    func apply(_ roots: [RawNode], windows: [UIWindow], registry: NodeRegistry) throws -> [RawNode] {
        try resolveStacks(roots)
        var evidence: [Int: JsonValue] = [:]
        var blocked: [Int: NodeVisibility] = [:]
        for target in targets.values {
            try Task.checkCancellation()
            var blockers = try hits(target, windows: windows, registry: registry)
            blockers += (stacks[target.id] ?? []).map {
                Blocker(id: $0.id, name: $0.name, source: "swiftuiStack", rect: $0.rect, hasPath: $0.hasPath)
            }
            var remaining = [target.rect]
            var contributors: [Blocker] = []
            for blocker in blockers {
                guard remaining.contains(where: { !$0.intersection(blocker.rect).isEmpty }) else { continue }
                if !blocker.hasPath { remaining = remaining.flatMap { $0.subtract(blocker.rect) } }
                if !contributors.contains(where: { $0.id == blocker.id }) { contributors.append(blocker) }
                if remaining.isEmpty { break }
            }
            contributors.removeAll { blocker in
                blocker.hasPath && !remaining.contains { !$0.intersection(blocker.rect).isEmpty }
            }
            guard let first = contributors.first else { continue }
            let pathDependent = target.hasPath || contributors.contains(where: \.hasPath)
            if remaining.isEmpty {
                blocked[target.id] = .blocked(.init(byId: first.id, byName: first.name, inferred: true))
            }
            let cells = Dictionary(grouping: blockers.filter { $0.source == "windowHitTest" }, by: \.id)
            let payload = OcclusionEvidencePayload(
                tested: RectPayload(target.rect),
                remaining: remaining.map(RectPayload.init),
                coverage: remaining.isEmpty ? "full" : pathDependent ? "path" : "partial",
                blockers: contributors.map {
                    OcclusionBlockerPayload(
                        byId: $0.id, byName: $0.name, source: $0.source, inferred: true,
                        cells: cells[$0.id]?.map(\.rect)
                    )
                }
            )
            evidence[target.id] = payload.jsonValue
        }
        guard !evidence.isEmpty || !placeholders.isEmpty else { return roots }

        func buildAnnotated(_ node: RawNode, children: [RawNode]?) -> RawNode {
            var ext = node.ext ?? [:]
            if let value = evidence[node.id] { ext["occlusion"] = value }
            if placeholders.contains(node.id) { ext["placeholder"] = .bool(true) }
            return node.replacing(
                visibility: .some(blocked[node.id] ?? node.visibility),
                ext: .some(ext.isEmpty ? nil : ext),
                children: .some(children)
            )
        }

        return roots.map { $0.mapSubtree(buildAnnotated) }
    }

    private func hasCustomHitTesting(_ view: UIView) -> Bool {
        let type: AnyClass = type(of: view)
        let framework = Bundle(for: UIView.self)
        var base: AnyClass = type
        while Bundle(for: base) != framework, let parent = class_getSuperclass(base) {
            base = parent
        }
        guard type !== base else { return false }
        return [#selector(UIView.point(inside:with:)), #selector(UIView.hitTest(_:with:))].contains {
            class_getMethodImplementation(type, $0) != class_getMethodImplementation(base, $0)
        }
    }

    private func pixelCenter(_ cell: CGRect, scale: CGFloat) -> CGPoint {
        func middle(_ low: CGFloat, _ high: CGFloat) -> CGFloat {
            let start = ceil(low * scale)
            let end = ceil(high * scale)
            guard start < end else { return (low + high) / 2 }
            return floor((start + end) / 2) / scale
        }
        return CGPoint(x: middle(cell.minX, cell.maxX), y: middle(cell.minY, cell.maxY))
    }

    // Custom hit testing can change inside a single view with no subview boundaries.
    private func refine(_ cell: CGRect, view: UIView, screen: UIScreen) -> [CGRect] {
        let scale = screen.scale
        func receives(_ x: CGFloat, _ y: CGFloat) -> Bool {
            let point = view.convert(CGPoint(x: x, y: y), from: screen.coordinateSpace)
            return view.hitTest(point, with: nil) != nil
        }
        let point = pixelCenter(cell, scale: scale)
        let center = receives(point.x, point.y)
        func intervals(_ low: CGFloat, _ high: CGFloat, hit: (CGFloat) -> Bool) -> [Range<CGFloat>] {
            let first = ceil(low * scale)
            let last = ceil(high * scale) - 1
            guard first < last else { return [low..<high] }
            var cuts = [low]
            for edge in [first, last] where hit(edge / scale) != center {
                var outer = edge
                var inner = floor((first + last + 1) / 2)
                while abs(inner - outer) > 1 {
                    let mid = floor((outer + inner) / 2)
                    if hit(mid / scale) == center { inner = mid } else { outer = mid }
                }
                let cut = max(outer, inner) / scale
                if cut > low && cut < high { cuts.append(cut) }
            }
            cuts.append(high)
            return zip(cuts, cuts.dropFirst()).map { $0..<$1 }
        }
        let xs = intervals(cell.minX, cell.maxX) { receives($0, point.y) }
        let ys = intervals(cell.minY, cell.maxY) { receives(point.x, $0) }
        return xs.flatMap { x in ys.map { y in
            CGRect(x: x.lowerBound, y: y.lowerBound, width: x.upperBound - x.lowerBound, height: y.upperBound - y.lowerBound)
        } }
    }

    private func hits(
        _ target: Target, windows: [UIWindow], registry: NodeRegistry
    ) throws -> [Blocker] {
        let owner = target.owner
        guard let base = owner.window else { return [] }
        let higher = windows.filter { $0.windowLevel > base.windowLevel }
        let screen = base.screen.coordinateSpace
        var cells = [target.rect]
        var candidates: Set<ObjectIdentifier> = []

        // Partition at every overlapping view boundary before asking UIKit which view receives each cell.
        func partition(_ view: UIView) {
            guard !view.isHidden, view.alpha > 0, view.isUserInteractionEnabled else { return }
            let rect = view.convert(view.bounds, to: screen)
            guard !rect.intersection(target.rect).isEmpty else { return }
            candidates.insert(ObjectIdentifier(view))
            let custom = hasCustomHitTesting(view)
            cells = cells.flatMap { cell -> [CGRect] in
                let overlap = cell.intersection(rect)
                guard !overlap.isEmpty else { return [cell] }
                let parts = custom ? refine(overlap, view: view, screen: base.screen) : [overlap]
                return overlap == cell ? parts : cell.subtract(rect) + parts
            }
            for child in view.subviews { partition(child) }
        }

        var branch = owner
        while let parent = branch.superview {
            for sibling in parent.subviews.reversed() {
                if sibling === branch { break }
                partition(sibling)
            }
            branch = parent
        }
        for window in higher { partition(window) }
        guard !candidates.isEmpty else { return [] }
        var blockers: [Blocker] = []
        let levels = Dictionary(grouping: higher, by: \.windowLevel)
        let ordered = levels.keys.sorted(by: >).compactMap { levels[$0] } + [[base]]
        for cell in cells {
            try Task.checkCancellation()
            let center = pixelCenter(cell, scale: base.screen.scale)
            for level in ordered {
                let hits = level.compactMap { window in
                    window.hitTest(window.convert(center, from: screen), with: nil)
                }
                guard let hit = hits.first else { continue }
                guard hits.count == 1, candidates.contains(ObjectIdentifier(hit)),
                      let id = registry.existingIdFor(hit),
                      transformed.contains(id) || hit.bounds.contains(hit.convert(cell, from: screen))
                else { break }
                blockers.append(
                    Blocker(
                        id: id,
                        name: simpleTypeName(type(of: hit)),
                        source: "windowHitTest",
                        rect: cell,
                        hasPath: transformed.contains(id)
                    )
                )
                break
            }
        }
        return blockers
    }
}
#endif
