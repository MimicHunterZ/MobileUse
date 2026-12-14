#if DEBUG && os(iOS)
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

    func frame(of object: NSObject, screen: UIScreen) -> CGRect {
        guard let element = object as? UIAccessibilityElement else { return object.accessibilityFrame }
        var frame = element.accessibilityFrameInContainerSpace
        var container = element.accessibilityContainer
        var ancestors: Set<ObjectIdentifier> = [ObjectIdentifier(element)]
        while let parent = container as? UIAccessibilityElement {
            guard ancestors.insert(ObjectIdentifier(parent)).inserted else { return element.accessibilityFrame }
            let bounds = parent.accessibilityFrameInContainerSpace
            guard !bounds.isEmpty else { return element.accessibilityFrame }
            frame = frame.offsetBy(dx: bounds.minX, dy: bounds.minY)
            container = parent.accessibilityContainer
        }
        guard !frame.isEmpty, !frame.isInfinite, let host = container as? UIView else {
            return element.accessibilityFrame
        }
        return host.convert(frame, to: screen.coordinateSpace)
    }
}
#endif
