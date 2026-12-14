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
        let includeHidden = ctx.includeHidden
        ctx.deferReply({ complete in
            channel.invokeMethod("snapshot", arguments: ["unit": "pt", "flat": true]) { reply in
                if let payload = reply as? String {
                    complete(.success(payload))
                } else if let error = reply as? FlutterError {
                    complete(.failure(CaptureError(.internal, "Flutter \(error.code): \(error.message ?? "")")))
                } else if reply is NSObject && (reply as AnyObject) === (FlutterMethodNotImplemented as AnyObject) {
                    complete(.failure(CaptureError(.notFound, "Flutter snapshot channel unavailable")))
                } else {
                    complete(.failure(CaptureError(.internal, "Invalid Flutter snapshot")))
                }
            }
        }, decode: { (json: String) in
            try FlutterSnapshotDecoder.decode(from: Data(json.utf8), includeHidden: includeHidden)
        }, merge: { roots in
            guard ctx.isActive(),
                  host.window != nil,
                  (host.next as? FlutterViewController)?.engine === engine else {
                throw CaptureError(.timeout, "Flutter host changed during capture")
            }

            var ids: [Int: Int] = [:]
            var registerStack = Array(roots.reversed())
            while let node = registerStack.popLast() {
                try Task.checkCancellation()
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

            @MainActor func finishNode(_ node: RawNode, convertedChildren: [RawNode]?) throws -> RawNode {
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
                    ids[blocked.byId].map {
                        .blocked(.init(byId: $0, byName: blocked.byName, inferred: blocked.inferred))
                    }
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

                var nested = convertedChildren ?? []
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

            let convertedRoots = try roots.map { try $0.mapSubtree(finishNode) }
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

    private static func propagateVisibility(_ inherited: NodeVisibility, to root: RawNode) -> RawNode {
        root.mapSubtree { node, children in
            node.replacing(visibility: .some(node.visibility ?? inherited), children: .some(children))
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
