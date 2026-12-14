#if DEBUG && os(iOS) && targetEnvironment(simulator)
@preconcurrency import Flutter
import Foundation
#if !MOBILEUSE_SINGLE_MODULE
import MobileUse
import MobileUseFlutterObjC
#endif
import UIKit

@MainActor
private final class FlutterNodeHandle: NodeHandle {
    private weak var host: UIView?

    init(host: UIView) {
        self.host = host
    }

    var isAlive: Bool {
        host?.window != nil
    }

    var target: AnyObject? {
        host
    }
}

private struct SendableChannel: @unchecked Sendable {
    let raw: FlutterMethodChannel
}

@MainActor
final class FlutterProvider: NodeProvider {
    static let shared = FlutterProvider()

    let id = "flutter"
    let priority = 100

    private init() {}

    func claims(_ host: AnyObject) -> Bool {
        guard let view = host as? UIView, let controller = view.next as? FlutterViewController else {
            return false
        }
        return controller.view === view
    }

    func snapshot(mount: AnyObject, ctx: SnapshotContext, traversal: TraversalContext) throws -> RawNode? {
        guard let host = mount as? UIView,
              let controller = host.next as? FlutterViewController,
              controller.view === host else {
            return nil
        }
        let engine = controller.engine
        let plugin = engine.valuePublished(byPlugin: MobileUsePlugin.pluginKey) as? MobileUsePlugin
        if let plugin, !plugin.ready {
            throw CaptureError(.notFound, "Flutter snapshot channel not ready")
        }
        let channel = plugin?.channel ?? FlutterMethodChannel(
            name: MobileUsePlugin.channelName,
            binaryMessenger: engine.binaryMessenger
        )
        let screenSpace = MobileUseUIKit.screenCoordinateSpace(in: ctx)
        let hostFrame = traversal.mountedFrame ?? host.convert(host.bounds, to: screenSpace)
        let hostHidden = traversal.parentHidden || host.isHidden || host.alpha == 0
        let hostClip = traversal.clipRect.intersection(hostFrame)
        let hostId = ctx.registry.idFor(host)
        let sendableChannel = SendableChannel(raw: channel)

        ctx.defer({
            try await Self.requestTree(sendableChannel)
        }, merge: { roots in
            guard ctx.isActive(),
                  host.window != nil,
                  (host.next as? FlutterViewController)?.engine === engine else {
                throw CaptureError(.timeout, "Flutter host changed during capture")
            }

            var ids: [Int: Int] = [:]
            var registerStack = Array(roots.reversed())
            while let node = registerStack.popLast() {
                let assigned = ctx.registry.idForVirtual(
                    provider: self.id,
                    host: host,
                    localKey: String(node.id)
                ) {
                    FlutterNodeHandle(host: host)
                }
                ids[node.id] = assigned
                if let children = node.children, !children.isEmpty {
                    registerStack.append(contentsOf: children.reversed())
                }
            }

            var mountedViews: Set<ObjectIdentifier> = []
            @MainActor func mapRect(_ local: CGRect) -> CGRect {
                if let mountedFrame = traversal.mountedFrame, host.window == nil {
                    let sx = host.bounds.width > 0 ? mountedFrame.width / host.bounds.width : 1
                    let sy = host.bounds.height > 0 ? mountedFrame.height / host.bounds.height : 1
                    return CGRect(
                        x: mountedFrame.minX + (local.minX - host.bounds.minX) * sx,
                        y: mountedFrame.minY + (local.minY - host.bounds.minY) * sy,
                        width: local.width * sx,
                        height: local.height * sy
                    )
                }
                return host.convert(local, to: screenSpace)
            }

            struct ConvertFrame {
                let node: RawNode
                let children: [RawNode]
                var index: Int
                var built: [RawNode]
            }

            @MainActor func finishNode(_ node: RawNode, convertedChildren: [RawNode]) throws -> RawNode {
                guard ctx.isActive() else {
                    throw CaptureError(.timeout, "Flutter capture cancelled")
                }
                guard let localId = ids[node.id] else {
                    throw CaptureError(.internal, "Missing Flutter node id mapping for \(node.id)")
                }
                let localRect = CGRect(
                    x: node.bounds.x,
                    y: node.bounds.y,
                    width: node.bounds.width,
                    height: node.bounds.height
                )
                let screenRect = mapRect(localRect)
                let remappedLocalVisibility: NodeVisibility? = switch node.visibility {
                case .blocked(let blocked):
                    .blocked(.init(
                        byId: ids[blocked.byId] ?? blocked.byId,
                        byName: blocked.byName,
                        inferred: blocked.inferred
                    ))
                case .hidden(let hidden):
                    .hidden(hidden)
                case .offscreen(let offscreen):
                    .offscreen(offscreen)
                case nil:
                    nil
                }

                let visibility: NodeVisibility?
                if hostHidden {
                    visibility = .hidden(.init())
                } else if case .hidden = remappedLocalVisibility {
                    visibility = remappedLocalVisibility
                } else if let hostOffscreen = MobileUseUIKit.offscreen(
                    screenRect,
                    clip: hostClip,
                    scrollBounds: traversal.scrollBounds
                ) {
                    visibility = hostOffscreen
                } else {
                    visibility = remappedLocalVisibility
                }

                var nested = convertedChildren
                let platformId = Self.int64Value(node.ext?["platformViewId"])
                if let platformId {
                    guard let nativeView = MobileUseFlutterPlatformViewForId(engine, platformId) else {
                        throw CaptureError(.internal, "Flutter platform view \(platformId) unavailable")
                    }
                    if mountedViews.insert(ObjectIdentifier(nativeView)).inserted {
                        let viewportClip: CGRect
                        if let rawClip = Self.rectValue(node.ext?["clipRect"]) {
                            viewportClip = mapRect(rawClip).intersection(hostClip)
                        } else {
                            viewportClip = hostClip
                        }
                        let isHiddenNode: Bool = if case .hidden = visibility { true } else { false }
                        let childTraversal = TraversalContext(
                            screenRect: traversal.screenRect,
                            clipRect: viewportClip.intersection(screenRect),
                            parentHidden: hostHidden || isHiddenNode,
                            scrollBounds: viewportClip.isEmpty ? traversal.scrollBounds : viewportClip,
                            mountedFrame: nativeView.window == nil ? screenRect : nil,
                            snapshotChild: traversal.snapshotChild
                        )
                        if let nativeNode = try traversal.snapshotChild(nativeView, childTraversal) {
                            switch visibility {
                            case .blocked, .offscreen:
                                if let visibility {
                                    nested.append(Self.propagateVisibility(visibility, to: nativeNode))
                                }
                            default:
                                nested.append(nativeNode)
                            }
                        }
                    }
                }

                var cleanedExt = node.ext
                if platformId != nil {
                    cleanedExt?.removeValue(forKey: "clipRect")
                    if cleanedExt?.isEmpty == true {
                        cleanedExt = nil
                    }
                }

                let converted = node.replacing(
                    id: localId,
                    bounds: Rect(
                        x: screenRect.minX,
                        y: screenRect.minY,
                        width: screenRect.width,
                        height: screenRect.height
                    ),
                    visibility: .some(visibility),
                    ext: .some(cleanedExt),
                    children: .some(nested.isEmpty ? nil : nested)
                )
                if visibility == nil {
                    let visibleRect = screenRect.intersection(hostClip)
                    if !visibleRect.isEmpty {
                        MobileUseUIKit.registerOcclusion(converted, owner: host, rect: visibleRect, in: ctx)
                    }
                }
                return converted
            }

            @MainActor func convertRoot(_ root: RawNode) throws -> RawNode {
                guard let rootChildren = root.children, !rootChildren.isEmpty else {
                    return try finishNode(root, convertedChildren: [])
                }
                var stack: [ConvertFrame] = [ConvertFrame(node: root, children: rootChildren, index: 0, built: [])]
                while true {
                    let topIndex = stack.count - 1
                    if stack[topIndex].index < stack[topIndex].children.count {
                        let child = stack[topIndex].children[stack[topIndex].index]
                        stack[topIndex].index += 1
                        if let grandChildren = child.children, !grandChildren.isEmpty {
                            stack.append(ConvertFrame(node: child, children: grandChildren, index: 0, built: []))
                        } else {
                            stack[topIndex].built.append(try finishNode(child, convertedChildren: []))
                        }
                    } else {
                        let finished = stack.removeLast()
                        let rebuilt = try finishNode(finished.node, convertedChildren: finished.built)
                        if stack.isEmpty {
                            return rebuilt
                        }
                        stack[stack.count - 1].built.append(rebuilt)
                    }
                }
            }

            let convertedRoots = try roots.map(convertRoot)
            ctx.setDeferredChildren(convertedRoots, for: hostId)
        })

        return RawNode(
            id: hostId,
            className: NSStringFromClass(type(of: host)),
            simpleName: String(describing: type(of: host)).prefix { $0 != "<" }.description,
            bounds: Rect(x: hostFrame.minX, y: hostFrame.minY, width: hostFrame.width, height: hostFrame.height),
            state: NodeState(enabled: host.isUserInteractionEnabled),
            visibility: hostHidden
                ? .hidden(.init())
                : MobileUseUIKit.offscreen(hostFrame, clip: traversal.clipRect, scrollBounds: traversal.scrollBounds),
            actions: [],
            origin: MobileUseUIKit.providerId,
            children: nil
        )
    }

    private static func requestTree(_ channel: SendableChannel) async throws -> [RawNode] {
        let json: String = try await withCheckedThrowingContinuation { continuation in
            DispatchQueue.main.async {
                channel.raw.invokeMethod("snapshot", arguments: ["unit": "pt"]) { reply in
                    if let payload = reply as? String {
                        continuation.resume(returning: payload)
                    } else if let error = reply as? FlutterError {
                        continuation.resume(
                            throwing: CaptureError(.internal, "Flutter \(error.code): \(error.message ?? "")")
                        )
                    } else if reply is NSObject && (reply as AnyObject) === (FlutterMethodNotImplemented as AnyObject) {
                        continuation.resume(
                            throwing: CaptureError(.notFound, "Flutter snapshot channel unavailable")
                        )
                    } else {
                        continuation.resume(throwing: CaptureError(.internal, "Invalid Flutter snapshot"))
                    }
                }
            }
        }
        return try await Task.detached(priority: .userInitiated) {
            try Self.decodeRawNodes(from: Data(json.utf8))
        }.value
    }

    // Iterative decoder avoids overflowing the 512 KiB worker thread stack on deep Flutter Element trees.
    nonisolated private static func decodeRawNodes(from data: Data) throws -> [RawNode] {
        let object = try JSONSerialization.jsonObject(with: data)
        guard let rootDicts = object as? [[String: Any]] else {
            throw CaptureError(.internal, "Invalid Flutter snapshot root array")
        }

        struct DecodeFrame {
            let dict: [String: Any]
            let rawChildren: [[String: Any]]
            var index: Int
            var built: [RawNode]
        }

        func decodeRoot(_ rootDict: [String: Any]) throws -> RawNode {
            let rawChildren = rootDict["children"] as? [[String: Any]] ?? []
            if rawChildren.isEmpty {
                return try decodeSingleNode(rootDict, children: nil)
            }
            var stack: [DecodeFrame] = [DecodeFrame(dict: rootDict, rawChildren: rawChildren, index: 0, built: [])]
            while true {
                let topIndex = stack.count - 1
                if stack[topIndex].index < stack[topIndex].rawChildren.count {
                    let childDict = stack[topIndex].rawChildren[stack[topIndex].index]
                    stack[topIndex].index += 1
                    let grandChildren = childDict["children"] as? [[String: Any]] ?? []
                    if grandChildren.isEmpty {
                        stack[topIndex].built.append(try decodeSingleNode(childDict, children: nil))
                    } else {
                        stack.append(DecodeFrame(dict: childDict, rawChildren: grandChildren, index: 0, built: []))
                    }
                } else {
                    let finished = stack.removeLast()
                    let node = try decodeSingleNode(
                        finished.dict,
                        children: finished.built.isEmpty ? nil : finished.built
                    )
                    if stack.isEmpty {
                        return node
                    }
                    stack[stack.count - 1].built.append(node)
                }
            }
        }

        return try rootDicts.map(decodeRoot)
    }

    nonisolated private static func decodeSingleNode(_ dict: [String: Any], children: [RawNode]?) throws -> RawNode {
        guard let id = intValue(dict["id"]),
              let className = dict["className"] as? String,
              let simpleName = dict["simpleName"] as? String,
              let origin = dict["origin"] as? String,
              let boundsDict = dict["bounds"] as? [String: Any],
              let bx = doubleFromAny(boundsDict["x"]),
              let by = doubleFromAny(boundsDict["y"]),
              let bw = doubleFromAny(boundsDict["width"]),
              let bh = doubleFromAny(boundsDict["height"]),
              let stateDict = dict["state"] as? [String: Any],
              let enabled = boolValue(stateDict["enabled"]),
              let actionStrings = dict["actions"] as? [String] else {
            throw CaptureError(.internal, "Malformed Flutter snapshot node")
        }

        let actions = try actionStrings.map { name -> NodeActionKind in
            guard let kind = NodeActionKind(rawValue: name) else {
                throw CaptureError(.internal, "Unknown Flutter action kind: \(name)")
            }
            return kind
        }

        let state = NodeState(
            enabled: enabled,
            checked: boolValue(stateDict["checked"]),
            selected: boolValue(stateDict["selected"]),
            focused: boolValue(stateDict["focused"]),
            scrollable: boolValue(stateDict["scrollable"])
        )

        let visibility: NodeVisibility?
        if let visDict = dict["visibility"] as? [String: Any], let kind = visDict["kind"] as? String {
            switch kind {
            case "hidden":
                visibility = .hidden(.init())
            case "offscreen":
                let dir = (visDict["direction"] as? String).flatMap(OffscreenDirection.init(rawValue:))
                visibility = .offscreen(.init(direction: dir))
            case "blocked":
                guard let byId = intValue(visDict["byId"]),
                      let byName = visDict["byName"] as? String,
                      let inferred = boolValue(visDict["inferred"]) else {
                    throw CaptureError(.internal, "Malformed Flutter blocked visibility")
                }
                visibility = .blocked(.init(byId: byId, byName: byName, inferred: inferred))
            default:
                throw CaptureError(.internal, "Unknown Flutter visibility kind: \(kind)")
            }
        } else {
            visibility = nil
        }

        let ext: [String: JsonValue]?
        if let extDict = dict["ext"] as? [String: Any], !extDict.isEmpty {
            var converted: [String: JsonValue] = [:]
            converted.reserveCapacity(extDict.count)
            for (k, v) in extDict {
                converted[k] = jsonValue(from: v)
            }
            ext = converted
        } else {
            ext = nil
        }

        return RawNode(
            id: id,
            className: className,
            simpleName: simpleName,
            role: dict["role"] as? String,
            text: dict["text"] as? String,
            label: dict["label"] as? String,
            hint: dict["hint"] as? String,
            value: dict["value"] as? String,
            testId: dict["testId"] as? String,
            bounds: Rect(x: bx, y: by, width: bw, height: bh),
            state: state,
            visibility: visibility,
            actions: actions,
            origin: origin,
            source: dict["source"] as? String,
            ext: ext,
            children: children
        )
    }

    nonisolated private static func jsonValue(from any: Any) -> JsonValue {
        if any is NSNull { return .null }
        if let str = any as? String { return .string(str) }
        if let num = any as? NSNumber {
            if CFGetTypeID(num) == CFBooleanGetTypeID() {
                return .bool(num.boolValue)
            }
            let doubleVal = num.doubleValue
            if doubleVal.rounded(.towardZero) == doubleVal,
               doubleVal >= Double(Int64.min),
               doubleVal <= Double(Int64.max),
               String(cString: num.objCType) != "d",
               String(cString: num.objCType) != "f" {
                return .int(num.int64Value)
            }
            return .double(doubleVal)
        }
        if let array = any as? [Any] {
            return .array(array.map(jsonValue(from:)))
        }
        if let dict = any as? [String: Any] {
            var out: [String: JsonValue] = [:]
            out.reserveCapacity(dict.count)
            for (k, v) in dict {
                out[k] = jsonValue(from: v)
            }
            return .object(out)
        }
        return .null
    }

    nonisolated private static func boolValue(_ any: Any?) -> Bool? {
        guard let num = any as? NSNumber, CFGetTypeID(num) == CFBooleanGetTypeID() else { return nil }
        return num.boolValue
    }

    nonisolated private static func intValue(_ any: Any?) -> Int? {
        guard let num = any as? NSNumber, CFGetTypeID(num) != CFBooleanGetTypeID() else { return nil }
        return num.intValue
    }

    nonisolated private static func doubleFromAny(_ any: Any?) -> Double? {
        guard let num = any as? NSNumber, CFGetTypeID(num) != CFBooleanGetTypeID() else { return nil }
        return num.doubleValue
    }

    private static func propagateVisibility(_ inherited: NodeVisibility, to root: RawNode) -> RawNode {
        struct Frame {
            let node: RawNode
            let children: [RawNode]
            var index: Int
            var built: [RawNode]
        }

        func apply(_ node: RawNode, children: [RawNode]?) -> RawNode {
            let updated: NodeVisibility? = node.visibility == nil ? inherited : node.visibility
            return node.replacing(visibility: .some(updated), children: .some(children))
        }

        guard let rootChildren = root.children, !rootChildren.isEmpty else {
            return apply(root, children: root.children)
        }
        var stack: [Frame] = [Frame(node: root, children: rootChildren, index: 0, built: [])]
        while true {
            let topIndex = stack.count - 1
            if stack[topIndex].index < stack[topIndex].children.count {
                let child = stack[topIndex].children[stack[topIndex].index]
                stack[topIndex].index += 1
                if let grandChildren = child.children, !grandChildren.isEmpty {
                    stack.append(Frame(node: child, children: grandChildren, index: 0, built: []))
                } else {
                    stack[topIndex].built.append(apply(child, children: child.children))
                }
            } else {
                let finished = stack.removeLast()
                let rebuilt = apply(finished.node, children: finished.built)
                if stack.isEmpty {
                    return rebuilt
                }
                stack[stack.count - 1].built.append(rebuilt)
            }
        }
    }

    private static func int64Value(_ value: JsonValue?) -> Int64? {
        switch value {
        case .int(let n):
            return n
        case .double(let d) where d.isFinite:
            return Int64(d)
        default:
            return nil
        }
    }

    private static func rectValue(_ value: JsonValue?) -> CGRect? {
        guard case .object(let fields) = value,
              let x = doubleValue(fields["x"]),
              let y = doubleValue(fields["y"]),
              let width = doubleValue(fields["width"]),
              let height = doubleValue(fields["height"]) else {
            return nil
        }
        return CGRect(x: x, y: y, width: width, height: height)
    }

    private static func doubleValue(_ value: JsonValue?) -> Double? {
        switch value {
        case .double(let d):
            return d
        case .int(let n):
            return Double(n)
        default:
            return nil
        }
    }
}
#endif
