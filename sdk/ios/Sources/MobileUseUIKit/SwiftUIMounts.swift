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
        while let modifier = SwiftUIReflection.field(current, "modifier"),
              let content = SwiftUIReflection.field(current, "content") {
            storage = storage ?? SwiftUIReflection.storageKey(modifier)
            if SwiftUIReflection.field(modifier, "allowsHitTesting") as? Bool == false { allowsHit = false }
            if SwiftUIRuntime.describedName(modifier) == "_TraitWritingModifier<ZIndexTraitKey>" {
                guard zIndex == nil,
                      let z = SwiftUIReflection.field(modifier, "value") as? Double,
                      z.isFinite else { return nil }
                zIndex = z
            }
            current = content
        }
        self.allowsHit = allowsHit
        var content = SwiftUIReflection.field(current, "label") ?? current
        while SwiftUIReflection.field(content, "modifier") != nil,
              let child = SwiftUIReflection.field(content, "content") {
            content = child
        }
        label = SwiftUIRuntime.text(content).flatMap { SwiftUIReflection.resolveText($0)?.text }
        self.storage = storage
        self.zIndex = zIndex ?? 0
    }
}

enum MountKind {
    case platform, scroll

    init?(describedName name: String, parent: MountKind?) {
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
    struct MountMetadata {
        let candidates: Int
        var source: String
    }

    private struct Candidate {
        let root: UIView
        let receiver: UIView?
        let bounds: CGRect
        let kind: MountKind
    }

    private struct PendingMount {
        let node: ParsedSwiftUINode
        let matches: [Candidate]
        let identifierOwner: ParsedSwiftUINode?
    }

    private struct StackGroup {
        let stack: ParsedSwiftUINode
        let range: Range<Int>
    }

    private struct CollectionState {
        let candidates: [Candidate]
        let pixel: CGFloat
        var claims: [ObjectIdentifier: [ParsedSwiftUINode]] = [:]
        var pending: [PendingMount] = []
        var groups: [StackGroup] = []
        var tags: [ObjectIdentifier: [ParsedSwiftUINode]] = [:]
    }

    private var destinations: [ObjectIdentifier: ParsedSwiftUINode] = [:]
    private var identifiers: [ObjectIdentifier: ParsedSwiftUINode] = [:]
    private var attachedNodes: [ObjectIdentifier: RawNode] = [:]
    private var scrollViews: [ObjectIdentifier: UIScrollView] = [:]
    private var consumedIdentifiers: Set<ObjectIdentifier> = []
    private var mountMetadata: [ObjectIdentifier: MountMetadata] = [:]

    var hasUnresolvedAssignments: Bool {
        !destinations.isEmpty
    }

    #if MOBILEUSE_PERFORMANCE
    var associatedCount: Int {
        destinations.count + attachedNodes.count
    }
    #endif

    func nativeNode(for node: ParsedSwiftUINode) -> RawNode? {
        attachedNodes[ObjectIdentifier(node)]
    }

    func scrollView(for node: ParsedSwiftUINode) -> UIScrollView? {
        scrollViews[ObjectIdentifier(node)]
    }

    func testID(for node: ParsedSwiftUINode) -> String? {
        guard !consumedIdentifiers.contains(ObjectIdentifier(node)) else { return nil }
        return node.testID
    }

    func metadata(for node: ParsedSwiftUINode) -> MountMetadata? {
        mountMetadata[ObjectIdentifier(node)]
    }

    func identifier(for view: UIView, control: UIKitControl) -> String? {
        guard let owner = identifiers[ObjectIdentifier(view)],
              control.state.focused != nil || control.state.checked != nil || control.state.scrollable == true
        else { return nil }
        let ownerID = ObjectIdentifier(owner)
        guard !consumedIdentifiers.contains(ownerID), let testID = owner.testID else { return nil }
        consumedIdentifiers.insert(ownerID)
        return testID
    }

    func attach(_ node: RawNode, for view: UIView) -> Bool {
        guard let destination = destinations.removeValue(forKey: ObjectIdentifier(view)) else { return false }
        attachedNodes[ObjectIdentifier(destination)] = node
        return true
    }

    func associate(_ roots: [ParsedSwiftUINode], in space: UIView, pixel: CGFloat) throws {
        var state = CollectionState(candidates: candidates(in: space), pixel: pixel)
        for root in roots {
            try collect(root, identifierOwner: nil, state: &state)
        }
        try assignUniqueMatches(in: state)
        for group in state.groups {
            try assignStackGroup(group, in: state)
        }
    }

    private func collect(
        _ node: ParsedSwiftUINode,
        identifierOwner: ParsedSwiftUINode?,
        state: inout CollectionState
    ) throws {
        try Task.checkCancellation()
        let activeTag = node.testID == nil ? identifierOwner : node
        if let kind = node.mount {
            let matches = matchingCandidates(for: node, kind: kind, in: state)
            for candidate in matches {
                state.claims[ObjectIdentifier(candidate.root), default: []].append(node)
            }
            mountMetadata[ObjectIdentifier(node)] = MountMetadata(
                candidates: matches.count,
                source: matches.isEmpty ? "unmatched" : "ambiguous"
            )
            let owner = activeTag.flatMap { $0.isButton ? nil : $0 }
            if let owner {
                state.tags[ObjectIdentifier(owner), default: []].append(node)
            }
            state.pending.append(PendingMount(node: node, matches: matches, identifierOwner: owner))
            if kind == .scroll { return }
        }
        let start = state.pending.count
        for child in node.children {
            try collect(child, identifierOwner: activeTag, state: &state)
        }
        if !node.slots.isEmpty, state.pending.count - start == node.slots.count {
            state.groups.append(StackGroup(stack: node, range: start..<state.pending.count))
        }
    }

    private func matchingCandidates(
        for node: ParsedSwiftUINode,
        kind: MountKind,
        in state: CollectionState
    ) -> [Candidate] {
        let bounds = node.bounds
        let pixel = state.pixel
        return state.candidates.filter { candidate in
            candidate.kind == kind &&
                abs(candidate.bounds.minX - bounds.minX) <= pixel &&
                abs(candidate.bounds.minY - bounds.minY) <= pixel &&
                abs(candidate.bounds.maxX - bounds.maxX) <= pixel &&
                abs(candidate.bounds.maxY - bounds.maxY) <= pixel
        }
    }

    private func assignUniqueMatches(in state: CollectionState) throws {
        for item in state.pending where item.matches.count == 1 {
            let candidate = item.matches[0]
            guard state.claims[ObjectIdentifier(candidate.root)]?.count == 1 else { continue }
            try assign(item.node, identifierOwner: item.identifierOwner, candidate: candidate, source: "layout", state: state)
        }
    }

    private func assignStackGroup(_ group: StackGroup, in state: CollectionState) throws {
        let items = state.pending[group.range]
        guard items.count > 1, let matches = items.first?.matches, matches.count == items.count else { return }
        guard items.allSatisfy({ $0.matches.elementsEqual(matches, by: { $0.root === $1.root }) }) else { return }
        guard matches.allSatisfy({
            $0.root.superview === matches[0].root.superview &&
                $0.root.layer.zPosition.isFinite &&
                state.claims[ObjectIdentifier($0.root)]?.count == items.count
        }) else { return }
        guard let ordered = orderedMounts(for: group.stack) else { return }
        let owners = Dictionary(uniqueKeysWithValues: items.map { (ObjectIdentifier($0.node), $0.identifierOwner) })
        let layers = matches.sorted { $0.root.layer.zPosition < $1.root.layer.zPosition }
        for (node, candidate) in zip(ordered, layers) {
            try assign(
                node,
                identifierOwner: owners[ObjectIdentifier(node)] ?? nil,
                candidate: candidate,
                source: "stackOrder",
                state: state
            )
        }
    }

    private func assign(
        _ node: ParsedSwiftUINode,
        identifierOwner: ParsedSwiftUINode?,
        candidate: Candidate,
        source: String,
        state: CollectionState
    ) throws {
        guard destinations.updateValue(node, forKey: ObjectIdentifier(candidate.root)) == nil else {
            throw CaptureError(.internal, "SwiftUI snapshot merge failed: duplicate native mount")
        }
        let nodeID = ObjectIdentifier(node)
        if var metadata = mountMetadata[nodeID] {
            metadata.source = source
            mountMetadata[nodeID] = metadata
        }
        if let receiver = candidate.receiver,
           let owner = identifierOwner,
           state.tags[ObjectIdentifier(owner)]?.count == 1 {
            identifiers[ObjectIdentifier(receiver)] = owner
        }
        if candidate.kind == .scroll, let scroll = candidate.receiver as? UIScrollView {
            scrollViews[nodeID] = scroll
            try associate(node.children, in: scroll, pixel: state.pixel)
        }
    }

    private func orderedMounts(for stack: ParsedSwiftUINode) -> [ParsedSwiftUINode]? {
        guard stack.slots.count == stack.children.count else { return nil }
        var ordered: [(Double, ParsedSwiftUINode)] = []
        var seen: Set<ObjectIdentifier> = []
        for slot in stack.slots {
            guard let storage = slot.storage else { return nil }
            let branches = stack.children.compactMap { child in
                matchedMount(in: child, storage: storage)
            }
            guard branches.count == 1, seen.insert(ObjectIdentifier(branches[0])).inserted else { return nil }
            ordered.append((slot.zIndex, branches[0]))
        }
        return ordered.sorted { $0.0 < $1.0 }.map(\.1)
    }

    private func matchedMount(in child: ParsedSwiftUINode, storage: ObjectIdentifier) -> ParsedSwiftUINode? {
        var branch = child
        var matched = false
        while true {
            if branch.storage == storage { matched = true }
            if branch.mount != nil { return matched ? branch : nil }
            guard branch.children.count == 1 else { return nil }
            branch = branch.children[0]
        }
    }

    private func candidates(in space: UIView) -> [Candidate] {
        var result: [Candidate] = []
        var stack: [UIView] = space.subviews.reversed()
        while let view = stack.popLast() {
            let name = SwiftUIRuntime.describedName(view).prefix { $0 != "<" }
            if name == "PlatformViewHost" || name == "UIKitPlatformViewHost" {
                result.append(Candidate(
                    root: view,
                    receiver: view.subviews.count == 1 ? view.subviews[0] : nil,
                    bounds: view.convert(view.bounds, to: space),
                    kind: .platform
                ))
                continue
            }
            let scrolls = name == "PlatformContainer" ? view.subviews.compactMap { $0 as? UIScrollView } : []
            if let scroll = view as? UIScrollView ?? (scrolls.count == 1 ? scrolls[0] : nil) {
                result.append(Candidate(
                    root: view,
                    receiver: scroll,
                    bounds: scroll.convert(scroll.bounds, to: space),
                    kind: .scroll
                ))
                continue
            }
            if view is any SwiftUIDebugHost {
                continue
            }
            stack.append(contentsOf: view.subviews.reversed())
        }
        return result
    }
}
#endif
