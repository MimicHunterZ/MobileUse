#if DEBUG && os(iOS) && targetEnvironment(simulator)
#if !MOBILEUSE_SINGLE_MODULE
import MobileUseProtocol
#endif
import UIKit

@MainActor
final class AccessibilityElements {
    // Dynamic containers can vend transient objects. Keep them alive for the identity check.
    private var visited: [ObjectIdentifier: NSObject] = [:]

    func children(
        of container: NSObject, visit: (NSObject, String) throws -> RawNode?
    ) throws -> [RawNode] {
        var nodes: [RawNode] = []
        func append(_ child: Any?, source: String) throws {
            try Task.checkCancellation()
            guard let object = child as? NSObject, !(object is UIView) else { return }
            let key = ObjectIdentifier(object)
            guard visited[key] == nil else { return }
            visited[key] = object
            if let node = try visit(object, source) { nodes.append(node) }
        }

        if let elements = container.accessibilityElements, !elements.isEmpty {
            for element in elements {
                try append(element, source: "accessibilityElements")
            }
        } else {
            let count = container.accessibilityElementCount()
            guard count > 0, count != NSNotFound else { return [] }
            for index in 0..<count {
                try Task.checkCancellation()
                try append(container.accessibilityElement(at: index), source: "accessibilityElementAtIndex")
            }
        }
        return nodes
    }

    struct Geometry {
        let frame: CGRect
        let owner: UIView?
        let local: CGRect?
    }

    func geometry(of object: NSObject, screen: UIScreen) -> Geometry? {
        let element = object as? UIAccessibilityElement
        var local = element?.accessibilityFrameInContainerSpace
        var container = element?.accessibilityContainer
        var ancestors: Set<ObjectIdentifier> = [ObjectIdentifier(object)]
        while let parent = container as? UIAccessibilityElement {
            guard ancestors.insert(ObjectIdentifier(parent)).inserted else {
                container = nil
                break
            }
            let bounds = parent.accessibilityFrameInContainerSpace
            local = bounds.isUsable ? local?.offsetBy(dx: bounds.minX, dy: bounds.minY) : nil
            container = parent.accessibilityContainer
        }
        let host = container as? UIView
        if let local, local.isUsable, let host {
            let converted = host.convert(local, to: screen.coordinateSpace)
            if converted.isUsable { return Geometry(frame: converted, owner: host, local: local) }
        }
        let frame = object.accessibilityFrame
        return frame.isUsable ? Geometry(frame: frame, owner: host, local: nil) : nil
    }
}

private extension CGRect {
    var isUsable: Bool {
        !isEmpty && !isInfinite && minX.isFinite && minY.isFinite && maxX.isFinite && maxY.isFinite
    }
}
#endif
