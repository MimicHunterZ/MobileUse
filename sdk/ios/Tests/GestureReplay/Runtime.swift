import Foundation
import SwiftUI

// One observation per process. A missing read is sticky even when a caller
// handles a reflection miss or catches CaptureError.
final class Recording {
    let sample: Observation
    private var values: [Int: Reflected] = [:]
    private var types: [String: SwiftUIRuntime.Metadata] = [:]
    private(set) var failure: CaptureError?

    init(_ sample: Observation) { self.sample = sample }

    func missing(_ path: String, _ reason: String) {
        if failure == nil {
            failure = CaptureError(.unsupported, "\(sample.scenario) iOS \(sample.version) frame 0 \(path): \(reason)")
        }
    }

    func check() throws {
        if let failure { throw failure }
    }

    func metadata(_ value: Observation.Value) -> SwiftUIRuntime.Metadata {
        let name = value.qualified
        if let type = types[name] { return type }
        let type = SwiftUIRuntime.Metadata(value)
        types[name] = type
        return type
    }

    func read(_ index: Int, at path: String) -> Any {
        guard sample.values.indices.contains(index) else {
            missing(path, "value not recorded")
            return NSNull()
        }
        let item = sample.values[index]
        if let point = item.point { return point }
        if let size = item.size { return size }
        if let raw = item.mask { return GestureMask(rawValue: raw) }
        if let enabled = item.enabled {
            return SwiftUIRuntime.Environment(isEnabled: enabled)
        }
        let scalar: Any?
        switch item.type {
        case "String": scalar = item.scalar
        case "Bool": scalar = item.scalar.flatMap(Bool.init)
        case "Int": scalar = item.scalar.flatMap(Int.init)
        case "Double": scalar = item.scalar.flatMap(Double.init)
        case "Float": scalar = item.scalar.flatMap(Float.init)
        case "CGFloat": scalar = item.scalar.flatMap(Double.init).map { CGFloat($0) }
        case "UInt": scalar = item.scalar.flatMap(UInt.init)
        case "Int8": scalar = item.scalar.flatMap(Int8.init)
        case "Int16": scalar = item.scalar.flatMap(Int16.init)
        case "Int32": scalar = item.scalar.flatMap(Int32.init)
        case "Int64": scalar = item.scalar.flatMap(Int64.init)
        case "UInt8": scalar = item.scalar.flatMap(UInt8.init)
        case "UInt16": scalar = item.scalar.flatMap(UInt16.init)
        case "UInt32": scalar = item.scalar.flatMap(UInt32.init)
        case "UInt64": scalar = item.scalar.flatMap(UInt64.init)
        case "CGPoint", "CGSize", "GestureMask", "EnvironmentValues": scalar = nil
        default: return reflect(index, at: path)
        }
        guard let scalar else {
            missing(path, "unrecorded or invalid \(item.type)")
            return NSNull()
        }
        return scalar
    }

    func property(_ property: Observation.Property, at path: String) throws -> Any {
        switch property.read {
        case .value(let index): return read(index, at: path)
        case .unavailable: throw CaptureError(.unsupported, "SwiftUI debug value unavailable")
        case .unrecorded(let reason):
            missing(path, reason)
            return NSNull()
        }
    }

    private func reflect(_ index: Int, at path: String) -> Reflected {
        if let cached = values[index] { return cached }
        let object = Reflected(recording: self, index: index, path: path)
        values[index] = object
        return object
    }
}

final class Reflected: CustomReflectable {
    unowned let recording: Recording
    let index: Int
    let path: String
    var entry: Observation.Value { recording.sample.values[index] }
    var metadata: SwiftUIRuntime.Metadata { recording.metadata(entry) }

    init(recording: Recording, index: Int, path: String) {
        self.recording = recording
        self.index = index
        self.path = path
    }

    var customMirror: Mirror {
        if let reason = entry.incomplete { recording.missing(path, reason) }
        let styles: [String: Mirror.DisplayStyle] = [
            "struct": .struct, "enum": .enum, "class": .class, "tuple": .tuple,
            "collection": .collection, "dictionary": .dictionary, "set": .set, "optional": .optional,
        ]
        let children = entry.fields.lazy.map { [self] field -> Mirror.Child in
            let key = field.label ?? "[\(field.value)]"
            return (field.label, recording.read(field.value, at: "\(path).\(key)"))
        }
        return Mirror(self, children: children, displayStyle: entry.style.flatMap { styles[$0] }, ancestorRepresentation: .suppressed)
    }

    func field<T>(_ name: String, as type: T.Type = T.self) -> T? {
        guard let value = SwiftUIReflection.field(self, name) as? T else {
            recording.missing("\(path).\(name)", "missing \(type) for \(entry.type)")
            return nil
        }
        return value
    }
}

enum SwiftUIRuntime {
    final class Metadata {
        let raw: Observation.Value
        init(_ raw: Observation.Value) { self.raw = raw }
    }
    struct Environment {
        let isEnabled: Bool
        let mobileUseSource: SwiftUICallSite? = nil
    }
    static func typeName(_ type: Metadata, qualified: Bool = false) -> String {
        qualified ? type.raw.qualified : type.raw.type
    }

    @MainActor static var iosMajor = 0

    static func name(_ value: Any, qualified: Bool = false) -> String {
        if let view = value as? UIView { return view.raw.name }
        guard let box = value as? Reflected else { return _typeName(type(of: value), qualified: qualified) }
        return qualified ? box.entry.qualified : box.entry.type
    }

    static func describedName(_ value: Any) -> String { name(value) }
    static func typeKey(_ value: Any) -> ObjectIdentifier {
        if let box = value as? Reflected { return ObjectIdentifier(box.metadata) }
        return ObjectIdentifier(type(of: value))
    }

    private static func conforms(_ value: Any?, _ type: String) -> Bool {
        (value as? Reflected)?.entry.conforms.contains(type) == true
    }
    static func text(_ value: Any) -> Any? { conforms(value, "Text") ? value : nil }
    static func gesture(_ value: Any) -> Any? { conforms(value, "Gesture") ? value : nil }
    static func isAction(_ value: Any?) -> Bool { conforms(value, "() -> Void") }
    static func isView(_ value: Any) -> Bool { conforms(value, "View") }
    static func isViewModifier(_ value: Any) -> Bool { conforms(value, "ViewModifier") }
    static func isClass(_ value: Any) -> Bool { conforms(value, "AnyClass") }
    static func isZStack(_ value: Any?) -> Bool { conforms(value, "_ZStackLayout") }
    static func isRectangle(_ value: Any) -> Bool { conforms(value, "_ContentShapeModifier<Rectangle>") }
    static func wraps(_ type: Metadata, _ modifier: Metadata) -> Bool {
        type.raw.wrappedModifier == modifier.raw.qualified
    }

    @MainActor static func gestureValue(_ value: Any) -> Any {
        guard let box = value as? Reflected else { return value }
        switch box.entry.qualified.prefix(while: { $0 != "<" }) {
        case "SwiftUI.TapGesture":
            if let count = box.field("count", as: Int.self) { return TapGesture(count: count) }
        case "SwiftUI.DragGesture":
            if let distance = box.field("minimumDistance", as: CGFloat.self) {
                return DragGesture(minimumDistance: distance)
            }
        case "SwiftUI.LongPressGesture":
            if let duration = box.field("minimumDuration", as: Double.self),
               let distance = box.field("_maximumDistance", as: CGFloat.self) {
                return LongPressGesture(minimumDuration: duration, maximumDistance: distance)
            }
        case "SwiftUI.ExclusiveGesture", "SwiftUI.SequenceGesture", "SwiftUI.SimultaneousGesture":
            guard let first: Reflected = box.field("first"), let second: Reflected = box.field("second") else { break }
            if box.entry.type.hasPrefix("ExclusiveGesture<") { return GesturePair.exclusive(first, second) }
            if box.entry.type.hasPrefix("SequenceGesture<") { return GesturePair.sequence(first, second) }
            return GesturePair.simultaneous(first, second)
        default: break
        }
        return value
    }
}

@MainActor
final class SwiftUIAttributeGraph {
    static let shared = Result<SwiftUIAttributeGraph, Error>.success(SwiftUIAttributeGraph())
    func isAlive(_ weakAttribute: UInt64) -> Bool { fatalError("single frame has no lifetime observation") }

    func capture(_ host: UIView) throws -> [SwiftUIRecord] {
        let recording = host.recording
        let sample = recording.sample
        func records(_ id: Int) throws -> [SwiftUIRecord] {
            let path = "elements[\(id)]"
            guard sample.elements.indices.contains(id) else { throw CaptureError(.unsupported, path) }
            let element = sample.elements[id]
            guard SwiftUIRecord.includes(flags: element.flags, hasAttribute: element.hasAttribute,
                                         hasMetadata: element.hasMetadata) else {
                return try element.children.flatMap(records)
            }
            guard let valueID = element.value, sample.values.indices.contains(valueID),
                  let weakID = element.weakID, let resolved = element.resolved else {
                recording.missing(path, "incomplete attribute")
                return []
            }
            let value = recording.read(valueID, at: path + ".value")
            var properties: [_ViewDebug.Property: Any] = [:]
            for property in element.properties {
                try SwiftUIRecord.readProperty(property.name, mask: sample.mask, into: &properties) {
                    try recording.property(property, at: path + "." + property.name)
                }
            }
            let type = recording.metadata(sample.values[valueID])
            let identity = resolved ? SwiftUIIdentity(weakAttribute: UInt64(weakID), type: ObjectIdentifier(type)) : nil
            return [SwiftUIRecord(type: type, value: value, properties: properties,
                                  identity: identity, children: try element.children.flatMap(records))]
        }
        guard let roots = sample.graphs[host.index] else { throw CaptureError(.unsupported, "missing host graph") }
        return try roots.flatMap(records)
    }
}
