#if DEBUG && os(iOS) && targetEnvironment(simulator)
@preconcurrency import Flutter
import Foundation
#if !MOBILEUSE_SINGLE_MODULE
import MobileUse
import MobileUseFlutterObjC
#endif
import UIKit

@MainActor
private final class FlutterAttachment {
    private(set) weak var host: UIView?
    private weak var controller: FlutterViewController?
    private weak var engine: FlutterEngine?
    private let token: NSObject
    let isolateId: String?

    init(host: UIView, controller: FlutterViewController, engine: FlutterEngine) {
        self.host = host
        self.controller = controller
        self.engine = engine
        token = MobileUseFlutterMountToken(host, engine)
        isolateId = engine.isolateId
    }

    var isCurrent: Bool {
        guard let host, let controller, let engine else { return false }
        return host.window != nil && host.next === controller && controller.viewIfLoaded === host &&
            engine.viewController === controller && controller.engine === engine &&
            engine.isolateId == isolateId && token === MobileUseFlutterMountToken(host, engine)
    }
}

@MainActor
private final class FlutterNodeHandle: SourceLocatedHandle {
    private let attachment: FlutterAttachment
    private let sources: FlutterSources
    private let id: Int

    init(attachment: FlutterAttachment, sources: FlutterSources, id: Int) {
        self.attachment = attachment
        self.sources = sources
        self.id = id
    }

    func locate() throws -> UiLocateResult {
        try sources.locate(id)
    }

    var isAlive: Bool {
        attachment.isCurrent
    }

    var target: AnyObject? {
        attachment.host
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
        let attachment = FlutterAttachment(host: host, controller: controller, engine: engine)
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
        }, merge: { snapshot in
            let roots = snapshot.roots
            guard ctx.isActive(), attachment.isCurrent, attachment.isolateId == snapshot.isolateId else {
                throw CaptureError(.timeout, "Flutter host changed during capture")
            }

            ctx.registry.retainVirtualKeys(provider: self.id, host: host, localKeys: snapshot.liveKeys)
            var nodes: [Int: (id: Int, node: RawNode)] = [:]
            var registerStack = Array(roots.reversed())
            while let node = registerStack.popLast() {
                try Task.checkCancellation()
                let assigned = ctx.registry.idForVirtual(
                    provider: self.id,
                    host: host,
                    localKey: snapshot.elementKeys[node.id - 1]
                ) {
                    FlutterNodeHandle(attachment: attachment, sources: snapshot.sources, id: node.id)
                }
                nodes[node.id] = (assigned, node)
                if let children = node.children, !children.isEmpty {
                    registerStack.append(contentsOf: children.reversed())
                }
            }

            var mountedViews: Set<ObjectIdentifier> = []

            @MainActor func screenFrame(_ node: RawNode) -> CGRect {
                host.convert(Self.frame(node), to: screenSpace)
            }

            @MainActor func clip(_ node: RawNode) -> CGRect {
                guard let rect = Self.rectValue(node.ext?["clipRect"]) else { return hostClip }
                return host.convert(rect, to: screenSpace).intersection(hostClip)
            }

            @MainActor func mountedSubtree(
                _ root: RawNode, _ mount: RawNode, _ visibility: NodeVisibility?, _ visibleRect: CGRect
            ) throws -> RawNode {
                if let visibility, case .offscreen = visibility {
                    return Self.propagateVisibility(visibility, to: root)
                }
                guard case .object(let touch) = mount.ext?["touch"],
                      case .array(let blockers) = touch["blockerIds"] else { return root }
                let overlays = try blockers.compactMap { value -> (Int, CGRect)? in
                    guard case .int(let id) = value, let blocker = nodes[Int(id)] else {
                        if !includeHidden { return nil }
                        throw CaptureError(.internal, "Missing Flutter blocker")
                    }
                    let rect = screenFrame(blocker.node).intersection(clip(blocker.node))
                    return (blocker.id, rect.intersection(visibleRect))
                }
                return Self.applyBlockers(overlays, to: root)
            }

            @MainActor func finishNode(_ node: RawNode, convertedChildren: [RawNode]?) throws -> RawNode {
                guard ctx.isActive() else {
                    throw CaptureError(.timeout, "Flutter capture cancelled")
                }
                guard let localId = nodes[node.id]?.id else {
                    throw CaptureError(.internal, "Missing Flutter node id mapping for \(node.id)")
                }
                let screenRect = screenFrame(node)
                let remappedLocalVisibility: NodeVisibility?
                switch node.visibility {
                case .blocked(let blocked):
                    if let blockerId = nodes[blocked.byId]?.id {
                        remappedLocalVisibility = .blocked(.init(
                            byId: blockerId,
                            byName: blocked.byName,
                            inferred: blocked.inferred
                        ))
                    } else if includeHidden {
                        throw CaptureError(.internal, "Missing Flutter blocker id mapping for \(blocked.byId)")
                    } else {
                        remappedLocalVisibility = nil
                    }
                case .hidden(let hidden):
                    remappedLocalVisibility = .hidden(hidden)
                case .offscreen(let offscreen):
                    remappedLocalVisibility = .offscreen(offscreen)
                case nil:
                    remappedLocalVisibility = nil
                }

                let localClip = clip(node)
                let visibility: NodeVisibility?
                if hostHidden {
                    visibility = .hidden(.init())
                } else if case .hidden = remappedLocalVisibility {
                    visibility = remappedLocalVisibility
                } else if let hostOffscreen = MobileUseUIKit.offscreen(
                    screenRect,
                    clip: localClip,
                    scrollBounds: traversal.scrollBounds
                ) {
                    visibility = hostOffscreen
                } else {
                    visibility = remappedLocalVisibility
                }

                let visibleRect = screenRect.intersection(localClip)
                var nested = convertedChildren ?? []
                if case .int(let platformId) = node.ext?["platformViewId"] {
                    guard let nativeView = MobileUseFlutterPlatformViewForId(engine, platformId) else {
                        throw CaptureError(.internal, "Flutter platform view \(platformId) unavailable")
                    }
                    if mountedViews.insert(ObjectIdentifier(nativeView)).inserted {
                        let isHiddenNode: Bool = if case .hidden = visibility { true } else { false }
                        let childTraversal = TraversalContext(
                            screenRect: traversal.screenRect,
                            clipRect: visibleRect,
                            parentHidden: hostHidden || isHiddenNode,
                            scrollBounds: localClip.isEmpty ? traversal.scrollBounds : localClip,
                            mountedFrame: nativeView.window == nil ? screenRect : nil,
                            snapshotChild: traversal.snapshotChild
                        )
                        if let nativeNode = try traversal.snapshotChild(nativeView, childTraversal) {
                            nested.append(try mountedSubtree(nativeNode, node, visibility, visibleRect))
                        }
                    }
                }

                var cleanedExt = node.ext
                cleanedExt?.removeValue(forKey: "clipRect")
                if node.ext?["platformViewId"] != nil { cleanedExt?.removeValue(forKey: "touch") }
                if !visibleRect.isEmpty, visibleRect != screenRect {
                    if cleanedExt == nil { cleanedExt = [:] }
                    cleanedExt?["touch"] = MobileUseUIKit.touchGeometry(clip: visibleRect)
                }
                if cleanedExt?.isEmpty == true { cleanedExt = nil }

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
                if visibility == nil, !visibleRect.isEmpty {
                    MobileUseUIKit.registerOcclusion(converted, owner: host, rect: visibleRect, in: ctx)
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

    private static func frame(_ node: RawNode) -> CGRect {
        let bounds = node.bounds
        return CGRect(x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height)
    }

    private static func applyBlockers(_ overlays: [(Int, CGRect)], to root: RawNode) -> RawNode {
        root.mapSubtree { node, children in
            var ext = node.ext ?? [:]
            var touch: [String: JsonValue] = [:]
            if case .object(let fields) = ext["touch"] { touch = fields }
            let rect = rectValue(touch["clip"]) ?? frame(node)
            let ids = overlays.compactMap { id, overlay -> JsonValue? in
                rect.intersects(overlay) ? .int(Int64(id)) : nil
            }
            guard !ids.isEmpty else { return node.replacing(children: .some(children)) }
            touch["blockerIds"] = .array(ids)
            ext["touch"] = .object(touch)
            return node.replacing(ext: .some(ext), children: .some(children))
        }
    }

    private static func propagateVisibility(_ inherited: NodeVisibility, to root: RawNode) -> RawNode {
        root.mapSubtree { node, children in
            node.replacing(visibility: .some(node.visibility ?? inherited), children: .some(children))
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
