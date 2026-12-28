import Foundation

@MainActor
final class Replay: UiService {
    let recording: Recording
    let screen: ScreenInfo
    private(set) var requests = 0

    init(_ sample: Observation) throws {
        guard sample.format == 1, sample.scenario == "gestures", sample.orientation == 1,
              sample.windows.count == 1, sample.controllers.count == 1, sample.graphs.count == 1,
              let version = Int(sample.version.prefix { $0 != "." }) else {
            throw CaptureError(.unsupported, "not a gestures portrait recording")
        }
        SwiftUIRuntime.iosMajor = version
        UIScreen.main.scale = sample.scale
        recording = Recording(sample)
        screen = ScreenInfo(width: Int(sample.screen.width), height: Int(sample.screen.height),
                            unit: .pt, scale: sample.scale, rotation: 0)
    }

    func locate(_ params: UiLocateParams, registry: NodeRegistry) throws -> UiLocateResult {
        throw CaptureError(.unsupported, "unexpected locate request")
    }

    func getTree(_ params: UiGetTreeParams, registry: NodeRegistry) async throws -> UiGetTreeResult {
        requests += 1
        guard requests == 1, params == UiGetTreeParams(includeHidden: true) else {
            throw CaptureError(.invalidArgs, "unexpected ui.getTree request \(requests) \(params)")
        }
        let sample = recording.sample
        let views = sample.views.enumerated().map { i, view -> UIView in
            if view.host { return HostingView(recording, i) }
            if view.windowLevel != nil { return UIWindow(recording, i) }
            if view.contentSize != nil { return UIScrollView(recording, i) }
            return UIView(recording, i)
        }
        for view in views {
            let raw = view.raw
            guard abs(raw.bounds.width - raw.screenRect.width) < 1e-6,
                  abs(raw.bounds.height - raw.screenRect.height) < 1e-6 else {
                throw CaptureError(.unsupported, "transformed native host")
            }
            view.subviews = raw.children.map { views[$0] }
            for child in view.subviews { child.superview = view }
            view.layer = Layer(sample.layers[view.index], views: views, z: raw.z)
        }
        let windows = sample.windows.compactMap { views[$0] as? UIWindow }
        let ctx = SnapshotContext(registry: registry, includeHidden: true)
        let reader = SnapshotReader(screen: .main, ctx: ctx, providers: [SwiftUIProvider()])
        ctx.setAttachment(reader)
        let traversal = reader.makeTraversal(screenRect: sample.screen, clipRect: sample.screen, parentHidden: false,
                                              parent: .root, mounts: nil, scrollBounds: nil, mountedFrame: nil)
        let roots: [RawNode]
        do {
            roots = try await ctx.captureRoots {
                try windows.compactMap { try reader.visit($0, source: nil, traversal: traversal, parent: .root, mounts: nil) }
            }
        } catch {
            try recording.check()
            throw error
        }
        try recording.check()
        let controller = sample.controllers[0]
        guard controller.children.isEmpty, let view = controller.view, views[view] is HostingView,
              let root = registry.existingIdFor(views[view]) else { throw CaptureError(.unsupported, "unexpected page") }
        let page = PageNode(id: registry.idFor(NSObject()), className: controller.type,
                            simpleName: String(controller.name.prefix { $0 != "<" }), rootId: root,
                            isContainer: controller.framework ? true : nil)
        return UiGetTreeResult(screen: screen, maxLocalId: registry.maxIssuedId,
                               roots: try reader.occlusion.apply(roots, windows: windows, registry: registry), pages: [page])
    }
}

@main
struct Run {
    @MainActor static func main() async {
        do { try await run() }
        catch {
            FileHandle.standardError.write(Data("\(error)\n".utf8))
            exit(1)
        }
    }

    @MainActor static func run() async throws {
        let decoder = JSONDecoder()
        decoder.nonConformingFloatDecodingStrategy = .convertFromString(positiveInfinity: "inf", negativeInfinity: "-inf", nan: "nan")
        let serving = CommandLine.arguments.count == 2
        let data = try serving ? Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1]))
                               : FileHandle.standardInput.readDataToEndOfFile()
        let sample = try decoder.decode(Observation.self, from: data)
        let service = try Replay(sample)
        if !serving {
            checkRules()
            try checkReads(sample)
            let registry = NodeRegistry()
            registry.beginSnapshot()
            let tree = try await service.getTree(.init(includeHidden: true), registry: registry)
            FileHandle.standardOutput.write(try encodeTreeResponse(id: "live", result: tree, nodeCount: registry.observedCount))
            return
        }
        let server = SimulatorServer(ports: 0...0, uiService: service)
        defer { server.stop() }
        server.start(
            sdk: SdkInfo(version: MobileUseSDK.version, platform: .ios),
            app: AppInfo(id: sample.bundle, name: "Demo", version: "1.0", pid: Int(getpid())),
            device: DeviceInfo(osVersion: sample.version, model: sample.model, simulatorUdid: "gesture-replay"),
            screen: service.screen
        ) { port in FileHandle.standardOutput.write(Data("\(port)\n".utf8)) }
        for try await _ in FileHandle.standardInput.bytes.lines { break }
        try service.recording.check()
        guard service.requests == 1 else {
            throw CaptureError(.invalidArgs, "expected one ui.getTree, received \(service.requests)")
        }
    }
}
