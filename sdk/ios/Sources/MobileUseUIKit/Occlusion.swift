#if DEBUG && os(iOS)
import MobileUseProtocol
import UIKit

extension CGRect {
    var json: JsonValue {
        .object(["x": .double(minX), "y": .double(minY), "width": .double(width), "height": .double(height)])
    }

    fileprivate func subtract(_ other: CGRect) -> [CGRect] {
        let overlap = intersection(other)
        guard !overlap.isEmpty else { return [self] }
        return [
            CGRect(x: minX, y: minY, width: width, height: overlap.minY - minY),
            CGRect(x: minX, y: overlap.maxY, width: width, height: maxY - overlap.maxY),
            CGRect(x: minX, y: overlap.minY, width: overlap.minX - minX, height: overlap.height),
            CGRect(x: overlap.maxX, y: overlap.minY, width: maxX - overlap.maxX, height: overlap.height)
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

    private struct Blocker {
        let id: Int
        let name: String
        let source: String
        let rect: CGRect
        let hasPath: Bool
    }

    private var targets: [Int: Target] = [:]
    private var stacks: [Int: [Target]] = [:]
    private var placeholders: Set<Int> = []

    func register(_ node: RawNode, owner: UIView, rect: CGRect) -> Target? {
        guard node.visibility == nil, !rect.isEmpty else { return nil }
        let textOnly = node.actions.isEmpty && node.state.focused == nil && node.state.checked == nil
        guard !textOnly || node.text?.isEmpty == false else { return nil }
        let target = Target(
            id: node.id, name: node.simpleName, owner: owner, rect: rect,
            hasPath: node.ext?["hitPath"] != nil, textOnly: textOnly,
            emptyInput: node.state.focused != nil && node.text?.isEmpty == true
        )
        targets[node.id] = target
        return target
    }

    func mounted(_ node: RawNode) -> [Target] {
        if let target = targets[node.id] { return [target] }
        return node.children?.flatMap { mounted($0) } ?? []
    }

    func stack(_ order: [(branch: Node, conditional: Bool)]) {
        var higher: [Target] = []
        for (branch, conditional) in order.reversed() {
            for target in branch.targets {
                var above = higher
                if conditional, branch.targets.count == 1, target.textOnly, let editor = higher.last,
                   editor.emptyInput, editor.rect.contains(target.rect) {
                    placeholders.insert(target.id)
                    above.removeLast()
                }
                let overlaps = above.filter { !$0.rect.intersection(target.rect).isEmpty }
                if !overlaps.isEmpty { stacks[target.id] = overlaps + (stacks[target.id] ?? []) }
            }
            higher += branch.targets.filter { !$0.textOnly }
        }
    }

    func apply(_ roots: [RawNode], windows: [UIWindow], views: [ObjectIdentifier: Int]) throws -> [RawNode] {
        var evidence: [Int: JsonValue] = [:]
        var blocked: [Int: NodeVisibility] = [:]
        for target in targets.values {
            try Task.checkCancellation()
            var blockers = try hits(target, windows: windows, views: views)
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
            evidence[target.id] = .object([
                "tested": target.rect.json, "remaining": .array(remaining.map(\.json)),
                "coverage": .string(remaining.isEmpty ? "full" : pathDependent ? "path" : "partial"),
                "blockers": .array(contributors.map { .object([
                    "byId": .int(Int64($0.id)), "byName": .string($0.name),
                    "source": .string($0.source), "inferred": .bool(true)
                ]) })
            ])
        }
        guard !evidence.isEmpty || !placeholders.isEmpty else { return roots }

        func annotate(_ node: RawNode) -> RawNode {
            var ext = node.ext ?? [:]
            if let value = evidence[node.id] { ext["occlusion"] = value }
            if placeholders.contains(node.id) { ext["placeholder"] = .bool(true) }
            return RawNode(
                id: node.id, className: node.className, simpleName: node.simpleName, role: node.role,
                text: node.text, label: node.label, hint: node.hint, value: node.value, testId: node.testId,
                bounds: node.bounds, state: node.state, visibility: blocked[node.id] ?? node.visibility,
                actions: node.actions, origin: node.origin, source: node.source, ext: ext.isEmpty ? nil : ext,
                children: node.children?.map(annotate)
            )
        }
        return roots.map(annotate)
    }

    private func hits(
        _ target: Target, windows: [UIWindow], views: [ObjectIdentifier: Int]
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
            cells = cells.flatMap { cell -> [CGRect] in
                let overlap = cell.intersection(rect)
                guard !overlap.isEmpty, overlap != cell else { return [cell] }
                return cell.subtract(rect) + [overlap]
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
            let center = CGPoint(x: cell.midX, y: cell.midY)
            for level in ordered {
                let hits = level.compactMap { window in
                    window.hitTest(window.convert(center, from: screen), with: nil)
                }
                guard let hit = hits.first else { continue }
                guard hits.count == 1, candidates.contains(ObjectIdentifier(hit)),
                      let id = views[ObjectIdentifier(hit)], hit.bounds.contains(hit.convert(cell, from: screen))
                else { break }
                blockers.append(Blocker(id: id, name: String(describing: type(of: hit)), source: "windowHitTest", rect: cell, hasPath: false))
                break
            }
        }
        return blockers
    }
}
#endif
