#if DEBUG && os(iOS)
import MobileUseCore
import MobileUseProtocol
import SwiftUI
import UIKit

struct StackSlot {
    let storage: ObjectIdentifier?
    let conditional: Bool
    let label: String?
    let allowsHit: Bool
    let zIndex: Double

    init?(_ value: Any) {
        let mirror = Mirror(reflecting: value)
        conditional = mirror.displayStyle == .optional
        var current = conditional ? mirror.children.first?.value ?? value : value
        var allowsHit = true
        var storage: ObjectIdentifier?
        var zIndex: Double?
        while let modifier = field(current, "modifier"), let content = field(current, "content") {
            storage = storage ?? storageKey(modifier)
            if field(modifier, "allowsHitTesting") as? Bool == false { allowsHit = false }
            if String(describing: type(of: modifier)) == "_TraitWritingModifier<ZIndexTraitKey>" {
                guard zIndex == nil, let z = field(modifier, "value") as? Double, z.isFinite else { return nil }
                zIndex = z
            }
            current = content
        }
        self.allowsHit = allowsHit
        var content = field(current, "label") ?? current
        while field(content, "modifier") != nil, let child = field(content, "content") { content = child }
        label = (content as? Text).flatMap(string)
        self.storage = storage
        self.zIndex = zIndex ?? 0
    }
}

func storageKey(_ value: Any) -> ObjectIdentifier? {
    guard let storage = field(value, "storage"), Mirror(reflecting: storage).displayStyle == .class else {
        return nil
    }
    return ObjectIdentifier(storage as AnyObject)
}

enum MountKind {
    case platform, scroll

    init?(_ type: Any.Type, parent: MountKind?) {
        let name = String(describing: type)
        if name.hasPrefix("SystemScrollView<") || name == "SystemScrollView" {
            self = .scroll
            return
        }
        for adaptor in ["PlatformViewRepresentableAdaptor", "PlatformViewControllerRepresentableAdaptor"] {
            if name.hasPrefix(adaptor + "<") ||
                (parent != .platform && name.hasPrefix("ViewLeafView<" + adaptor + "<")) {
                self = .platform
                return
            }
        }
        return nil
    }
}

@MainActor
final class SwiftUIMounts {
    private struct Candidate {
        let root: UIView
        let receiver: UIView?
        let bounds: CGRect
        let kind: MountKind
    }

    private var destinations: [ObjectIdentifier: Node] = [:]
    private var identifiers: [ObjectIdentifier: Node] = [:]

    var hasUnresolvedAssignments: Bool { !destinations.isEmpty }

    func identifier(for view: UIView, control: UIKitControl) -> String? {
        guard let owner = identifiers[ObjectIdentifier(view)],
              control.state.focused != nil || control.state.checked != nil || control.state.scrollable == true
        else { return nil }
        defer { owner.testID = nil }
        return owner.testID
    }

    func attach(_ node: RawNode, for view: UIView) -> Bool {
        guard let destination = destinations.removeValue(forKey: ObjectIdentifier(view)) else { return false }
        destination.native = node
        return true
    }

    func associate(_ roots: [Node], in space: UIView, pixel: CGFloat) throws {
        let candidates = candidates(in: space)
        var claims: [ObjectIdentifier: [Node]] = [:]
        var pending: [(Node, [Candidate])] = []
        var groups: [(Node, Range<Int>)] = []
        var tags: [ObjectIdentifier: [Node]] = [:]

        func collect(_ node: Node, owner: Node?) throws {
            try Task.checkCancellation()
            let tag = node.testID == nil ? owner : node
            if let kind = node.mount {
                let bounds = node.bounds
                let matches = candidates.filter {
                    $0.kind == kind && abs($0.bounds.minX - bounds.minX) <= pixel &&
                        abs($0.bounds.minY - bounds.minY) <= pixel &&
                        abs($0.bounds.maxX - bounds.maxX) <= pixel && abs($0.bounds.maxY - bounds.maxY) <= pixel
                }
                for candidate in matches {
                    claims[ObjectIdentifier(candidate.root), default: []].append(node)
                }
                node.ext["mountCandidates"] = .int(Int64(matches.count))
                node.ext["mountSource"] = .string(matches.isEmpty ? "unmatched" : "ambiguous")
                pending.append((node, matches))
                if let tag, !tag.isButton {
                    tags[ObjectIdentifier(tag), default: []].append(node)
                    node.identifierOwner = tag
                }
                if kind == .scroll { return }
            }
            let start = pending.count
            for child in node.children { try collect(child, owner: tag) }
            if !node.slots.isEmpty, pending.count - start == node.slots.count {
                groups.append((node, start..<pending.count))
            }
        }
        for root in roots { try collect(root, owner: nil) }

        func assign(_ node: Node, _ candidate: Candidate, source: String) throws {
            guard destinations.updateValue(node, forKey: ObjectIdentifier(candidate.root)) == nil else {
                throw CaptureError(.internal, "SwiftUI snapshot merge failed: duplicate native mount")
            }
            node.ext["mountSource"] = .string(source)
            if let receiver = candidate.receiver, let tag = node.identifierOwner,
               tags[ObjectIdentifier(tag)]?.count == 1 {
                identifiers[ObjectIdentifier(receiver)] = tag
            }
            if candidate.kind == .scroll, let scroll = candidate.receiver as? UIScrollView {
                node.scroll = scroll
                try associate(node.children, in: scroll, pixel: pixel)
            }
        }
        for (node, matches) in pending where matches.count == 1 {
            let candidate = matches[0]
            if claims[ObjectIdentifier(candidate.root)]?.count == 1 {
                try assign(node, candidate, source: "layout")
            }
        }
        for (stack, range) in groups {
            let group = pending[range]
            guard group.count > 1, let matches = group.first?.1, matches.count == group.count,
                  group.allSatisfy({ $0.1.elementsEqual(matches, by: { $0.root === $1.root }) }),
                  matches.allSatisfy({
                      $0.root.superview === matches[0].root.superview && $0.root.layer.zPosition.isFinite &&
                          claims[ObjectIdentifier($0.root)]?.count == group.count
                  }), let ordered = stack.orderedMounts() else { continue }
            let layers = matches.sorted { $0.root.layer.zPosition < $1.root.layer.zPosition }
            for (node, candidate) in zip(ordered, layers) {
                try assign(node, candidate, source: "stackOrder")
            }
        }
    }

    private func candidates(in space: UIView) -> [Candidate] {
        let children = space is UIScrollView ? space.subviews.flatMap(\.subviews) : space.subviews
        return children.compactMap { view in
            let name = String(describing: type(of: view)).prefix { $0 != "<" }
            if name == "PlatformViewHost" || name == "UIKitPlatformViewHost" {
                return Candidate(
                    root: view, receiver: view.subviews.count == 1 ? view.subviews[0] : nil,
                    bounds: view.convert(view.bounds, to: space), kind: .platform
                )
            }
            let scrolls = name == "PlatformContainer" ? view.subviews.compactMap { $0 as? UIScrollView } : []
            guard let scroll = view as? UIScrollView ?? (scrolls.count == 1 ? scrolls[0] : nil) else { return nil }
            return Candidate(root: view, receiver: scroll, bounds: scroll.convert(scroll.bounds, to: space), kind: .scroll)
        }
    }
}

extension Node {
    func orderedMounts() -> [Node]? {
        guard slots.count == children.count else { return nil }
        var ordered: [(Double, Node)] = []
        var seen: Set<ObjectIdentifier> = []
        for slot in slots {
            guard let storage = slot.storage else { return nil }
            let branches = children.compactMap { child -> Node? in
                var branch = child
                var matched = false
                while true {
                    if branch.storage == storage { matched = true }
                    if branch.mount != nil { return matched ? branch : nil }
                    guard branch.children.count == 1 else { return nil }
                    branch = branch.children[0]
                }
            }
            guard branches.count == 1, seen.insert(ObjectIdentifier(branches[0])).inserted else { return nil }
            ordered.append((slot.zIndex, branches[0]))
        }
        return ordered.sorted { $0.0 < $1.0 }.map(\.1)
    }
}
#endif
