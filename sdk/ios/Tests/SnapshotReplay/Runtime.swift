import Foundation
import SwiftUI

// Keep the metatypes alive across the whole session. Parser caches use their
// object identity. Reflected values and read failures belong to one frame.
final class Recording {
    final class Types {
        var byID: [Int: SwiftUIRuntime.Metadata] = [:]
        var byName: [String: SwiftUIRuntime.Metadata] = [:]
    }
    let sample: Observation
    private var values: [Int: Reflected] = [:]
    private let types: Types
    private(set) var failure: CaptureError?

    let iosMajor: Int

    init(_ sample: Observation, types: Types = Types()) throws {
        guard let version = Int(sample.version.prefix { $0 != "." }), version > 0 else {
            throw CaptureError(.unsupported, "Invalid iOS version in \(sample.scenario)")
        }
        self.sample = sample
        self.types = types
        iosMajor = version
    }

    @discardableResult
    func missing(_ path: String, _ reason: String) -> CaptureError {
        if let failure { return failure }
        let error = CaptureError(.unsupported, "\(sample.scenario) iOS \(sample.version) frame \(sample.step?.index ?? 0) \(path): \(reason)")
        failure = error
        return error
    }

    func check() throws {
        if let failure { throw failure }
    }

    // The probe visits each view and each graph element once. Reflected
    // values have a separate identity table where sharing and cycles are legal.
    func checkHierarchy() throws {
        func verify<T>(_ name: String, _ table: [T], roots: [Int], children: (T) -> [Int]) throws {
            var pending = roots
            var seen = Set<Int>()
            while let id = pending.popLast() {
                guard table.indices.contains(id), seen.insert(id).inserted else {
                    throw missing("\(name)[\(id)]", "invalid or repeated child")
                }
                pending.append(contentsOf: children(table[id]))
            }
            if let id = table.indices.first(where: { !seen.contains($0) }) {
                throw missing("\(name)[\(id)]", "unreachable child")
            }
        }
        try verify("views", sample.views, roots: sample.windows, children: \.children)
        try verify("elements", sample.elements, roots: sample.graphs.values.flatMap { $0 }, children: \.children)
    }

    func metadata(_ value: Observation.Value) -> SwiftUIRuntime.Metadata {
        if let id = value.typeID {
            if let type = types.byID[id] {
                if type.raw.qualified != value.qualified {
                    missing("typeID[\(id)]", "different metatypes share an ID")
                }
                return type
            }
            let type = SwiftUIRuntime.Metadata(value)
            types.byID[id] = type
            return type
        }
        if sample.step != nil { missing(value.type, "unrecorded type identity") }
        if let type = types.byName[value.qualified] { return type }
        let type = SwiftUIRuntime.Metadata(value)
        types.byName[value.qualified] = type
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
        case .unrecorded(let reason): throw missing(path, reason)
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

enum RecordedSwiftUIRuntime: SwiftUIRuntimeReading {
    final class Metadata {
        let raw: Observation.Value
        init(_ raw: Observation.Value) { self.raw = raw }
    }
    struct Environment: SwiftUIEnvironmentReading {
        let isEnabled: Bool
        let mobileUseSource: SwiftUICallSite? = nil
    }
    static func typeName(_ type: Metadata, qualified: Bool) -> String {
        qualified ? type.raw.qualified : type.raw.type
    }

    @MainActor static func graph(for host: UIView) throws -> Recording { host.recording }

    // Each test process owns just one SDK connection. The registry reads
    // lifetimes before getTree, then again when validating a subtree target.
    @MainActor static var lifetime: ((UInt64) -> Bool)?
    @MainActor static func isAlive(_ weakAttribute: UInt64) -> Bool {
        guard let lifetime else { preconditionFailure("no active lifetime observation") }
        return lifetime(weakAttribute)
    }

    static func name(_ value: Any, qualified: Bool) -> String {
        if let view = value as? UIView { return view.raw.name }
        guard let box = value as? Reflected else { return _typeName(type(of: value), qualified: qualified) }
        return qualified ? box.entry.qualified : box.entry.type
    }

    static func describedName(_ value: Any) -> String { name(value, qualified: false) }
    static func typeKey(_ value: Any) -> ObjectIdentifier {
        if let box = value as? Reflected { return ObjectIdentifier(box.metadata) }
        return ObjectIdentifier(type(of: value))
    }

    private static func conforms(_ value: Any?, _ type: String) -> Bool {
        (value as? Reflected)?.entry.conforms.contains(type) == true
    }
    static func text(_ value: Any) -> Any? {
        guard conforms(value, "Text") else { return nil }
        if (value as? Reflected)?.entry.style == "optional" {
            return SwiftUIReflection.unwrapOptional(value)
        }
        return value
    }
    static func localization(_ key: String, table: String?, bundle: Any?, storage: Any) -> (template: String, locale: Locale) {
        let box = storage as! Reflected
        guard let facts = box.recording.sample.localization, !facts.locale.isEmpty,
              facts.resources.isEmpty, bundle == nil, table == nil else {
            box.recording.missing(box.path, "unrecorded localization resources or locale")
            return ("", Locale(identifier: "und"))
        }
        // With no localization files in the Demo, Bundle returns the key.
        return (key, Locale(identifier: facts.locale))
    }
    private static func unsupported(_ value: Any, _ name: String) -> String? {
        let box = value as! Reflected
        box.recording.missing(box.path, "unrecorded \(name)")
        return nil
    }
    static func localizedResource(_ value: Any) -> String? { unsupported(value, "LocalizedStringResource") }
    static func attributedCharacters(_ value: Any) -> String? { unsupported(value, "AttributedString") }
    static func formatted(_ value: Any, using formatter: Any) -> String? { unsupported(formatter, "Formatter") }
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

extension Recording: SwiftUIGraphReading {
    typealias Key = Int
    typealias Property = (element: Int, item: Observation.Property)
    var mask: UInt32 { sample.mask }

    private func entry(_ id: Int) throws -> Element {
        guard sample.elements.indices.contains(id) else {
            throw missing("elements[\(id)]", "element not recorded")
        }
        let raw = sample.elements[id]
        return Element(key: id, flags: raw.flags, hasAttribute: raw.hasAttribute, hasMetadata: raw.hasMetadata)
    }

    func forEachRoot(in host: UIView, _ visit: (Element) throws -> Void) throws {
        guard let roots = sample.graphs[host.index] else {
            throw missing("graphs[\(host.index)]", "host graph not recorded")
        }
        for id in roots { try visit(entry(id)) }
    }

    func forEachChild(of key: Int, _ visit: (Element) throws -> Void) throws {
        for child in sample.elements[key].children { try visit(entry(child)) }
    }

    func primary(_ key: Int) throws -> SwiftUIPrimary {
        let element = sample.elements[key]
        let path = "elements[\(key)]"
        guard let index = element.value, sample.values.indices.contains(index),
              let weakID = element.weakID, let weak = UInt64(exactly: weakID) else {
            throw missing(path, "incomplete attribute")
        }
        return SwiftUIPrimary(type: metadata(sample.values[index]), value: read(index, at: path + ".value"),
                              weakAttribute: weak)
    }

    func forEachProperty(of key: Int, _ visit: (String, Property) throws -> Void) throws {
        for item in sample.elements[key].properties {
            try visit(item.name, (key, item))
        }
    }

    func loadProperty(_ handle: Property) throws -> Any {
        try property(handle.item, at: "elements[\(handle.element)].\(handle.item.name)")
    }

    func resolves(_ weakAttribute: UInt64, to key: Int) throws -> Bool {
        guard let resolved = sample.elements[key].resolved, sample.elements[key].weakID == Int(exactly: weakAttribute) else {
            throw missing("elements[\(key)].resolved", "missing weak attribute check")
        }
        return resolved
    }
}
