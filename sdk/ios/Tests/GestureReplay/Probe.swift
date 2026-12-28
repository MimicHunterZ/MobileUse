// Compiled into a temporary copy of the Demo's SDK only.
import SwiftUI
import UIKit

// Observe the live reader before shared filtering and layout unwrapping.
// Some property keys have no safely loadable value. Never force another load.
@MainActor
struct ObservedGraph: SwiftUIGraphReading {
    typealias Key = SwiftUIAttributeGraph.Key
    typealias Property = SwiftUIAttributeGraph.Property
    let base: SwiftUIAttributeGraph
    var mask: UInt32 { base.mask }
    var iosMajor: Int { base.iosMajor }

    private func observe(_ element: Element, _ visit: (Element) throws -> Void) throws {
        Probe.shared.push(element.flags, element.hasAttribute, element.hasMetadata)
        defer { Probe.shared.pop() }
        try visit(element)
    }

    func forEachRoot(in host: UIView, _ visit: (Element) throws -> Void) throws {
        Probe.shared.begin(host)
        try base.forEachRoot(in: host) { try observe($0, visit) }
    }

    func forEachChild(of key: Key, _ visit: (Element) throws -> Void) throws {
        try base.forEachChild(of: key) { try observe($0, visit) }
    }

    func primary(_ key: Key) throws -> SwiftUIPrimary {
        let raw = try base.primary(key)
        Probe.shared.primary(raw.value, raw.type, raw.weakAttribute)
        return raw
    }

    func forEachProperty(of key: Key, _ visit: (String, Property) throws -> Void) throws {
        try base.forEachProperty(of: key) { name, property in
            Probe.shared.key(name)
            try visit(name, property)
        }
    }

    func loadProperty(_ property: Property) throws -> Any {
        let value = try base.loadProperty(property)
        Probe.shared.property(value)
        return value
    }

    func resolves(_ weakAttribute: UInt64, to key: Key) -> Bool {
        let result = base.resolves(weakAttribute, to: key)
        Probe.shared.resolved(result)
        return result
    }
}

@MainActor
package final class Probe {
    package static let shared = Probe()
    private var sample: Observation
    private var references: [ObjectIdentifier: (index: Int, depth: Int)] = [:]
    private var retained: [AnyObject] = []
    private var attributes: [UInt64: Int] = [:]
    private var views: [ObjectIdentifier: Int] = [:]
    private var parents: [Int] = []
    private var host: Int?

    init() {
        let screen = UIScreen.main
        let scene = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first!
        let env = ProcessInfo.processInfo.environment
        sample = Observation(
            bundle: Bundle.main.bundleIdentifier!, version: UIDevice.current.systemVersion, build: ProcessInfo.processInfo.operatingSystemVersionString,
            framework: Bundle(for: UIHostingController<EmptyView>.self).infoDictionary!["CFBundleVersion"] as! String,
            model: env["SIMULATOR_MODEL_IDENTIFIER"]!, scale: screen.scale, screen: screen.bounds,
            orientation: scene.interfaceOrientation.rawValue, mask: UInt32(String(cString: getenv("SWIFTUI_VIEW_DEBUG")))!
        )
    }

    private func record(_ value: Any, depth: Int = 0) -> Int {
        let type = Swift.type(of: value)
        var index = sample.values.count
        if type is AnyClass {
            let key = ObjectIdentifier(value as AnyObject)
            if let original = references[key] {
                if depth >= original.depth { return original.index }
                index = original.index
            } else {
                retained.append(value as AnyObject)
            }
            references[key] = (index, depth)
        }
        var entry = Observation.Value(type: _typeName(type, qualified: false), qualified: _typeName(type, qualified: true))
        if index == sample.values.count { sample.values.append(entry) }
        defer { sample.values[index] = entry }
        if let wrapper = type as? any ModifierWrapper.Type {
            entry.wrappedModifier = _typeName(wrapper.wrappedModifier, qualified: true)
        }
        if value is any Gesture { entry.conforms.append("Gesture") }
        if value is () -> Void { entry.conforms.append("() -> Void") }
        if value is any View { entry.conforms.append("View") }
        if value is any ViewModifier { entry.conforms.append("ViewModifier") }
        if value is Text { entry.conforms.append("Text") }
        if value is _ContentShapeModifier<Rectangle> { entry.conforms.append("_ContentShapeModifier<Rectangle>") }
        if value is _ZStackLayout { entry.conforms.append("_ZStackLayout") }
        if type is AnyClass { entry.conforms.append("AnyClass") }
        let mirror = Mirror(reflecting: value)
        entry.style = mirror.displayStyle.map { String(describing: $0) }
        if mirror.displayStyle == .enum {
            entry.enumCase = mirror.children.first?.label ?? String(describing: value)
        }
        if mirror.displayStyle != .optional {
            if type == String.self { entry.scalar = value as? String; return index }
            if type == Bool.self || type == Int.self || type == Double.self || type == CGFloat.self ||
               type == UInt.self || type == Int32.self || type == UInt32.self || type == Float.self ||
               type == UInt8.self || type == Int64.self || type == UInt64.self || type == UInt16.self ||
               type == Int16.self || type == Int8.self {
                entry.scalar = String(describing: value)
                return index
            }
            if let point = value as? CGPoint { entry.point = point; return index }
            if let size = value as? CGSize { entry.size = size; return index }
            if let mask = value as? GestureMask { entry.mask = mask.rawValue }
            if let environment = value as? EnvironmentValues {
                precondition(environment.mobileUseSource == nil)
                entry.enabled = environment.isEnabled
                entry.incomplete = "environment storage"
                return index
            }
        }
        if depth >= 32 || sample.values.count > 300000 {
            entry.incomplete = "reflection limit"
        } else if type is NSObject.Type || entry.type.contains("Unsafe") || entry.type.hasPrefix("Unowned") ||
                  entry.type.hasPrefix("Unmanaged<") || entry.type.contains("Pointer") {
            entry.incomplete = "opaque runtime storage"
        } else if entry.type.contains(" -> ") && mirror.displayStyle == nil {
            entry.incomplete = "closure"
        } else {
            var current: Mirror? = mirror
            while let level = current {
                for child in level.children {
                    entry.fields.append(.init(label: child.label, value: record(child.value, depth: depth + 1)))
                }
                current = level.superclassMirror
            }
        }
        return index
    }

    func begin(_ view: UIView) {
        host = views[ObjectIdentifier(view)]!
        sample.graphs[host!] = []
        func observe(_ layer: CALayer) -> Observation.Layer {
            .init(name: layer.delegate.map { String(describing: type(of: $0)) }, hidden: layer.isHidden,
                  opacity: layer.opacity, frame: layer.convert(layer.bounds, to: view.layer),
                  content: Mirror(reflecting: layer).descendant("content") != nil,
                  delegate: (layer.delegate as? UIView).flatMap { views[ObjectIdentifier($0)] },
                  children: (layer.sublayers ?? []).map { observe($0) })
        }
        sample.layers[host!] = observe(view.layer)
    }

    func push(_ flags: UInt32, _ attribute: Bool, _ metadata: Bool) {
        let id = sample.elements.count
        if let parent = parents.last { sample.elements[parent].children.append(id) }
        else { sample.graphs[host!]!.append(id) }
        sample.elements.append(.init(flags: flags, hasAttribute: attribute, hasMetadata: metadata))
        parents.append(id)
    }

    func pop() { parents.removeLast() }

    func primary(_ value: Any, _ type: Any.Type, _ weakID: UInt64) {
        precondition(type == Swift.type(of: value))
        let index = record(value)
        if attributes[weakID] == nil { attributes[weakID] = attributes.count + 1 }
        sample.elements[parents.last!].value = index
        sample.elements[parents.last!].weakID = attributes[weakID]
    }

    func resolved(_ matches: Bool) { sample.elements[parents.last!].resolved = matches }

    func key(_ name: String) {
        sample.elements[parents.last!].properties.append(.init(
            name: name, read: .unrecorded("not loaded by AttributeGraph reader")
        ))
    }

    func property(_ value: Any) {
        let index = record(value)
        let name = sample.elements[parents.last!].properties.removeLast().name
        sample.elements[parents.last!].properties.append(.init(name: name, read: .value(index)))
    }

    func rejectVirtualElement() {
        preconditionFailure("Unexpected virtual accessibility element in gestures")
    }

    func windows(_ windows: [UIWindow]) {
        func visit(_ view: UIView) -> Int {
            let children = view.subviews.map { visit($0) }
            let id = sample.views.count
            views[ObjectIdentifier(view)] = id
            precondition(!(view is UIControl || view is UIKeyInput || view is UILabel))
            let scroll = view as? UIScrollView
            let window = view as? UIWindow
            sample.views.append(.init(
                type: NSStringFromClass(type(of: view)), name: String(describing: type(of: view)),
                bounds: view.bounds, screenRect: view.convert(view.bounds, to: UIScreen.main.coordinateSpace),
                z: view.layer.zPosition, hidden: view.isHidden, alpha: view.alpha, clips: view.clipsToBounds,
                interactive: view.isUserInteractionEnabled, identifier: view.accessibilityIdentifier,
                recognizers: (view.gestureRecognizers ?? []).map { gesture in
                    .init(type: NSStringFromClass(type(of: gesture)), enabled: gesture.isEnabled,
                          touchTypes: gesture.allowedTouchTypes.map { $0.intValue },
                          scrollPan: gesture === scroll?.panGestureRecognizer,
                          scrollPinch: gesture === scroll?.pinchGestureRecognizer)
                },
                traits: view.accessibilityTraits.rawValue, label: view.accessibilityLabel,
                hint: view.accessibilityHint, value: view.accessibilityValue,
                windowLevel: window?.windowLevel.rawValue, scene: window?.windowScene?.session.persistentIdentifier,
                contentSize: scroll?.contentSize, insets: scroll.map {
                    let inset = $0.adjustedContentInset
                    return [inset.left, inset.top, inset.right, inset.bottom]
                }, scrollEnabled: scroll?.isScrollEnabled, host: view is any SwiftUIDebugHost, children: children
            ))
            return id
        }
        func inspect(_ controller: UIViewController) -> Observation.Controller {
            precondition(controller.presentedViewController == nil)
            let bundle = Bundle(for: type(of: controller))
            return .init(type: NSStringFromClass(type(of: controller)), name: String(describing: type(of: controller)),
                         view: controller.viewIfLoaded.flatMap { views[ObjectIdentifier($0)] },
                         framework: bundle == Bundle(for: UIHostingController<EmptyView>.self) || bundle == Bundle(for: UIViewController.self),
                         children: controller.children.map { inspect($0) })
        }
        let ids = windows.map { visit($0) }
        sample.windows = ids
        sample.controllers = windows.compactMap { $0.rootViewController }.map { inspect($0) }
    }

    package func write() throws {
        let encoder = JSONEncoder()
        encoder.nonConformingFloatEncodingStrategy = .convertToString(positiveInfinity: "inf", negativeInfinity: "-inf", nan: "nan")
        let url = URL(fileURLWithPath: NSTemporaryDirectory()).appendingPathComponent("input.json")
        try encoder.encode(sample).write(to: url, options: .atomic)
    }
}
