#if DEBUG && os(iOS)
import MobileUseCore
import MobileUseProtocol
import SwiftUI
import UIKit

@MainActor
private protocol SwiftUIDebugHost {
    func _viewDebugData() -> [_ViewDebug.Data]
}

extension _UIHostingView: SwiftUIDebugHost {}

@MainActor
enum SwiftUIProvider {
    static func capture(
        _ view: UIView, screen: UIScreen, issueID: () -> Int, visibility: (CGRect) -> NodeVisibility?
    ) throws -> [RawNode] {
        guard let host = view as? any SwiftUIDebugHost else { return [] }
        try Task.checkCancellation()
        let roots = host._viewDebugData()
        guard !roots.isEmpty else {
            throw CaptureError(.unsupported, "SwiftUI debug records unavailable for mounted host")
        }
        return try roots.map { root in
            let tree = try read(root, inherited: nil, shared: nil, identifier: nil, layout: nil)
            return try tree.freeze(host: view, screen: screen, issueID: issueID, visibility: visibility)
        }
    }

    private static func read(
        _ record: _ViewDebug.Data, inherited: Bool?, shared: CGRect?, identifier: Node?, layout: Node?
    ) throws -> Node {
        try Task.checkCancellation()
        let mirror = Mirror(reflecting: record)
        guard let data = mirror.descendant("data") as? [_ViewDebug.Property: Any],
              let children = mirror.descendant("childData") as? [_ViewDebug.Data],
              let type = data[.type] as? Any.Type else {
            throw CaptureError(.unsupported, "Unrecognized SwiftUI debug record structure")
        }
        guard let value = data[.value] else {
            throw CaptureError(.unsupported, "SwiftUI debug value unavailable for \(type)")
        }
        let environment = data[.environment] as? EnvironmentValues
        guard environment != nil || data[.environment] == nil else {
            throw CaptureError(.unsupported, "Unrecognized SwiftUI debug environment for \(type)")
        }
        guard let enabled = environment?.isEnabled ?? inherited else {
            throw CaptureError(.unsupported, "SwiftUI debug environment unavailable for \(type)")
        }
        let frame: CGRect?
        if let origin = data[.position] as? CGPoint, let size = data[.size] as? CGSize {
            frame = CGRect(origin: origin, size: size)
        } else if data[.position] == nil && data[.size] == nil {
            frame = nil
        } else {
            throw CaptureError(.unsupported, "Unrecognized SwiftUI debug layout for \(type)")
        }
        let node = Node(type: type, value: value, enabled: enabled, inherited: environment == nil)
        let tagged = node.testID == nil ? identifier : node
        let measured = frame == nil ? layout : node
        let button = field(value, "gesture") is any Gesture && field(value, "action") is () -> Void
        if button {
            let owner = tagged ?? measured ?? node
            owner.isButton = true
            owner.enabled = enabled
            owner.ext["enabledSource"] = .string("actionEnvironment")
            owner.ext["actionSource"] = .string("gesture+action")
        }

        let unary = children.count == 1
        for child in children {
            let branch = try read(
                child, inherited: enabled, shared: unary ? frame ?? shared : nil,
                identifier: unary && !button ? tagged : nil, layout: unary && !button ? measured : nil
            )
            node.children.append(branch)
        }
        try node.resolve(frame: frame, shared: shared)
        return node
    }
}

@MainActor
private final class Node {
    let name: String
    let testID: String?
    var text: String?
    var label: String?
    var enabled: Bool
    var isButton = false
    var ext: [String: JsonValue] = [:]
    var children: [Node] = []
    var bounds = CGRect.null
    var textSizes: [CGSize] = []

    init(type: Any.Type, value: Any, enabled: Bool, inherited: Bool) {
        name = String(describing: type).prefix { $0 != "<" }.description
        testID = identifier(value)
        self.enabled = enabled
        ext["enabledSource"] = .string(inherited ? "inherited" : "environment")
        if let text = value as? Text {
            self.text = string(text)
            if field(text, "storage", "anyTextStorage", "key", "key") is String {
                ext["textSource"] = .string("localizationKey")
            }
            if let modifiers = field(text, "modifiers") {
                for modifier in Mirror(reflecting: modifiers).children {
                    if let description = field(modifier.value, "anyTextModifier", "value", "label") as? Text {
                        label = string(description)
                    }
                }
            }
        }
        if let entries = field(value, "text", "cache", "entries") {
            textSizes = metricSizes(entries)
        }
    }

    func resolve(frame: CGRect?, shared: CGRect?) throws {
        if textSizes.isEmpty, children.count == 1 { textSizes = children[0].textSizes }
        if let frame {
            bounds = frame
            ext["geometry"] = .string("layout")
        } else if let shared, isButton || (text != nil && textSizes.contains(shared.size)) {
            bounds = shared
            ext["geometry"] = .string("shared")
        } else {
            for child in children where child.ext["geometry"] != .string("shared") {
                bounds = bounds.union(child.bounds)
            }
            if !bounds.isNull {
                ext["geometry"] = .string("children")
            } else if let shared {
                bounds = shared
                ext["geometry"] = .string("shared")
            }
        }
        guard !bounds.isNull, !bounds.isInfinite else {
            throw CaptureError(.internal, "SwiftUI snapshot merge failed: missing layout for \(name)")
        }
    }

    func freeze(
        host: UIView, screen: UIScreen, issueID: () -> Int, visibility: (CGRect) -> NodeVisibility?
    ) throws -> RawNode {
        try Task.checkCancellation()
        let id = issueID()
        let rect = host.convert(bounds, to: screen.coordinateSpace)
        let nested = try children.map {
            try $0.freeze(host: host, screen: screen, issueID: issueID, visibility: visibility)
        }
        return RawNode(
            id: id, className: name, simpleName: name, role: isButton ? "button" : nil,
            text: text, label: label, testId: testID,
            bounds: Rect(x: rect.minX, y: rect.minY, width: rect.width, height: rect.height),
            state: NodeState(enabled: enabled), visibility: visibility(rect), actions: isButton ? [.click] : [],
            origin: "swiftui", ext: ext, children: nested.isEmpty ? nil : nested
        )
    }
}

private func field(_ value: Any, _ path: String...) -> Any? {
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

private func string(_ text: Text) -> String? {
    field(text, "storage", "verbatim") as? String
        ?? field(text, "storage", "anyTextStorage", "key", "key") as? String
}

private func identifier(_ value: Any) -> String? {
    guard let properties = field(value, "storage", "value", "properties") else { return nil }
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

private func metricSizes(_ entries: Any) -> [CGSize] {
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
#endif
