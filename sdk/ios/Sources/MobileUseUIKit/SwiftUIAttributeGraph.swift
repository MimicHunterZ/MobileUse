#if DEBUG && ((os(iOS) && targetEnvironment(simulator)) || MOBILEUSE_REPLAY)
#if !MOBILEUSE_SINGLE_MODULE
import MobileUseCore
import MobileUseRuntime
#endif
import SwiftUI
#if canImport(UIKit)
import UIKit
#else
import Foundation
#endif

struct SwiftUIRecord {
    let type: SwiftUIRuntime.Metadata
    let value: Any
    let properties: [_ViewDebug.Property: Any]
    let identity: SwiftUIIdentity?
    let children: [SwiftUIRecord]

    static func includes(flags: UInt32, hasAttribute: Bool, hasMetadata: Bool) -> Bool {
        flags & 1 == 0 && hasAttribute && hasMetadata
    }

    static func readProperty(
        _ name: String, mask: UInt32, into result: inout [_ViewDebug.Property: Any], load: () throws -> Any
    ) throws {
        let property: _ViewDebug.Property
        switch name {
        case "position": property = .position
        case "size": property = .size
        case "transform": property = .transform
        case "environment": property = .environment
        case "phase": property = .phase
        case "displayList": property = .displayList
        case "layoutComputer": property = .layoutComputer
        default: return
        }
        // The graph can expose properties that the host excluded from SwiftUI debug records.
        guard mask & (1 << property.rawValue) != 0 else { return }
        let value = try load()
        if (property == .position && !(value is CGPoint)) || (property == .size && !(value is CGSize)) {
            guard let wrapped = Mirror(reflecting: value).descendant("value") else {
                throw CaptureError(.unsupported, "Unrecognized SwiftUI debug layout for \(name)")
            }
            result[property] = wrapped
        } else {
            result[property] = value
        }
    }
}

#if canImport(UIKit)

@MainActor
final class SwiftUIAttributeGraph {
    static let shared = Result { try SwiftUIAttributeGraph() }

    private let mask: UInt32
    private let nilAttribute: UInt32
    private let root: @convention(c) (UnsafeRawPointer) -> UInt32
    private let flags: @convention(c) (UInt32) -> UInt32
    private let attribute: @convention(c) (UInt32) -> UInt32
    private let metadata: @convention(c) (UInt32) -> UInt
    private let children: @convention(c) (UInt32) -> MobileUseChildIterator
    private let nextChild: (UnsafeMutablePointer<MobileUseChildIterator>) -> UInt32
    private let values: @convention(c) (UInt32) -> MobileUseValueIterator
    private let nextValue: @convention(c) (UnsafeMutablePointer<MobileUseValueIterator>) -> UInt32
    private let valueKey: @convention(c) (UInt32) -> UnsafePointer<CChar>?
    private let valueAttribute: @convention(c) (UInt32) -> UInt32
    private let valueMetadata: @convention(c) (UInt32) -> UInt
    private let graphValue: @convention(c) (UInt32, UInt32, UInt) -> MobileUseValueRef
    private let makeWeak: @convention(c) (UInt32) -> UInt64
    private let resolve: @convention(c) (UInt64) -> UInt32
    private let viewGetter: UnsafeMutableRawPointer?
    private let rootGetter: UnsafeMutableRawPointer?

    private init() throws {
        guard let setting = getenv("SWIFTUI_VIEW_DEBUG"), let mask = UInt32(String(cString: setting)) else {
            throw CaptureError(.unsupported, "Invalid SWIFTUI_VIEW_DEBUG mask")
        }
        self.mask = mask
        let scope = UnsafeMutableRawPointer(bitPattern: -2)
        func symbol(_ name: String) throws -> UnsafeMutableRawPointer {
            guard let pointer = dlsym(scope, name) else {
                throw CaptureError(.unsupported, "Missing SwiftUI debug symbol \(name)")
            }
            return pointer
        }
        func bind<T>(_ name: String) throws -> T {
            unsafeBitCast(try symbol(name), to: T.self)
        }
        nilAttribute = try symbol("AGAttributeNil").load(as: UInt32.self)
        root = try bind("AGSubgraphGetTreeRoot")
        flags = try bind("AGTreeElementGetFlags")
        attribute = try bind("AGTreeElementGetValue")
        metadata = try bind("AGTreeElementGetType")
        children = try bind("AGTreeElementMakeChildIterator")
        // iOS 18.5 AGTreeElementGetNextChild omits child subgraphs; AGTreeElementGetNextChild2(..., true) includes them.
        if let pointer = dlsym(scope, "AGTreeElementGetNextChild2") {
            typealias NextWithSubgraphs = @convention(c) (UnsafeMutablePointer<MobileUseChildIterator>, Bool) -> UInt32
            let step = unsafeBitCast(pointer, to: NextWithSubgraphs.self)
            nextChild = { step($0, true) }
        } else {
            let step: @convention(c) (UnsafeMutablePointer<MobileUseChildIterator>) -> UInt32 =
                try bind("AGTreeElementGetNextChild")
            nextChild = { step($0) }
        }
        values = try bind("AGTreeElementMakeValueIterator")
        nextValue = try bind("AGTreeElementGetNextValue")
        valueKey = try bind("AGTreeValueGetKey")
        valueAttribute = try bind("AGTreeValueGetValue")
        valueMetadata = try bind("AGTreeValueGetType")
        graphValue = try bind("AGGraphGetValue")
        makeWeak = try bind("AGCreateWeakAttribute")
        resolve = try bind("AGWeakAttributeGetAttribute")
        viewGetter = dlsym(scope, "$s7SwiftUI14_UIHostingViewC9viewGraphAA0dF0Cvg")
        rootGetter = dlsym(scope, "$s7SwiftUI9GraphHostC12rootSubgraphSo13AGSubgraphRefavg")
    }

    func isAlive(_ weakAttribute: UInt64) -> Bool {
        resolve(weakAttribute) != nilAttribute
    }

    private func includes(_ property: _ViewDebug.Property) -> Bool {
        mask & (1 << property.rawValue) != 0
    }

    func capture(_ host: UIView) throws -> [SwiftUIRecord] {
        guard mask != 0 else { return [] }
        guard includes(.type), includes(.value) else {
            throw CaptureError(.unsupported, "SwiftUI debug type or value unavailable")
        }
        let graph = try graphObjects(host)
        return try withExtendedLifetime(graph) {
            let tree = root(Unmanaged.passUnretained(graph.subgraph).toOpaque())
            var records: [SwiftUIRecord] = []
            if tree != 0 { try read(tree, into: &records) }
            return records
        }
    }

    private func graphObjects(_ host: UIView) throws -> (view: AnyObject, subgraph: AnyObject) {
        let unavailable = CaptureError(.unsupported, "SwiftUI root subgraph unavailable")
        if let viewGetter, let rootGetter {
            guard let view = MobileUseGetGraphObject(viewGetter, Unmanaged.passUnretained(host).toOpaque()) else {
                throw unavailable
            }
            let graph = Unmanaged<AnyObject>.fromOpaque(view).takeRetainedValue()
            guard let subgraph = MobileUseGetGraphObject(rootGetter, view) else { throw unavailable }
            return (graph, Unmanaged<AnyObject>.fromOpaque(subgraph).takeRetainedValue())
        }

        func field(_ name: String, in object: Any) -> Any? {
            var current: Mirror? = Mirror(reflecting: object)
            while let mirror = current {
                if let value = mirror.descendant(name) { return value }
                current = mirror.superclassMirror
            }
            return nil
        }
        guard let graph = field("viewGraph", in: host), type(of: graph) is AnyClass,
              let data = field("data", in: graph),
              let subgraph = field("rootSubgraph", in: data), type(of: subgraph) is AnyClass else {
            throw unavailable
        }
        return (graph as AnyObject, subgraph as AnyObject)
    }

    private func read(_ element: UInt32, into output: inout [SwiftUIRecord]) throws {
        try Task.checkCancellation()
        let id = attribute(element)
        let meta = metadata(element)
        guard SwiftUIRecord.includes(flags: flags(element), hasAttribute: id != nilAttribute, hasMetadata: meta != 0) else {
            try readChildren(element, into: &output)
            return
        }
        let weakAttribute = makeWeak(id)
        let type = unsafeBitCast(meta, to: Any.Type.self)
        let value = try load(id, meta)
        let properties = try properties(element)
        var descendants: [SwiftUIRecord] = []
        try readChildren(element, into: &descendants)
        let identity = resolve(weakAttribute) == id
            ? SwiftUIIdentity(weakAttribute: weakAttribute, type: ObjectIdentifier(type)) : nil
        output.append(SwiftUIRecord(
            type: type, value: value, properties: properties, identity: identity, children: descendants
        ))
    }

    private func readChildren(_ element: UInt32, into output: inout [SwiftUIRecord]) throws {
        var iterator = children(element)
        while case let child = nextChild(&iterator), child != 0 {
            try read(child, into: &output)
        }
    }

    private func properties(_ element: UInt32) throws -> [_ViewDebug.Property: Any] {
        var result: [_ViewDebug.Property: Any] = [:]
        var iterator = values(element)
        while case let item = nextValue(&iterator), item != 0 {
            guard let key = valueKey(item), let name = String(validatingCString: key) else {
                throw CaptureError(.unsupported, "Invalid SwiftUI debug property key")
            }
            try SwiftUIRecord.readProperty(name, mask: mask, into: &result) {
                try load(valueAttribute(item), valueMetadata(item))
            }
        }
        return result
    }

    private func load(_ id: UInt32, _ meta: UInt) throws -> Any {
        guard id != nilAttribute, meta != 0, let pointer = graphValue(id, 0, meta).address else {
            throw CaptureError(.unsupported, "SwiftUI debug value unavailable")
        }
        func copy<T>(_ type: T.Type) -> Any {
            pointer.assumingMemoryBound(to: T.self).pointee
        }
        return _openExistential(unsafeBitCast(meta, to: Any.Type.self), do: copy)
    }
}
#endif
#endif
