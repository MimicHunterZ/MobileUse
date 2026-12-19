#if DEBUG && os(iOS)
import SwiftUI

struct SwiftUIIdentity {
    enum Kind: Hashable {
        case button
        case gesture
        case record(ObjectIdentifier)
    }

    struct Key: Hashable {
        let kind: Kind
        let items: Set<UInt32>
        let layouts: Set<ObjectIdentifier>
    }

    private let type: ObjectIdentifier
    private var ownItems = Set<UInt32>()
    private var childItems = Set<UInt32>()
    private var layouts: [ObjectIdentifier: AnyObject] = [:]

    // Press feedback can temporarily wrap the same content in an extra opacity drawing.
    private var items: Set<UInt32> { childItems.isEmpty ? ownItems : childItems }

    init(type: Any.Type, data: [_ViewDebug.Property: Any]) {
        self.type = ObjectIdentifier(type)
        if let display = data[.displayList], let list = Mirror(reflecting: display).descendant("items") {
            for item in Mirror(reflecting: list).children {
                let id = Mirror(reflecting: item.value).descendant("identity", "value") as? UInt32
                ownItems.insert(id ?? 0)
            }
        }
        if let layout = data[.layoutComputer],
           let box = Mirror(reflecting: layout).descendant("box"), Swift.type(of: box) is AnyClass {
            let object = box as AnyObject
            layouts[ObjectIdentifier(object)] = object
        }
    }

    mutating func include(_ child: SwiftUIIdentity) {
        if !child.items.isEmpty { childItems.formUnion(child.items) }
        if !child.layouts.isEmpty { layouts.merge(child.layouts) { current, _ in current } }
    }

    func key(isButton: Bool, gesture: GestureBindingPayload?) -> Key? {
        guard !items.contains(0), !items.isEmpty || !layouts.isEmpty else { return nil }
        let kind: Kind = isButton ? .button : gesture?.acceptsTouch == true ? .gesture : .record(type)
        return Key(kind: kind, items: items, layouts: Set(layouts.keys))
    }

    var witnesses: [AnyObject] { Array(layouts.values) }
}
#endif
