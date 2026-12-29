import Foundation

@MainActor
final class Replay: UiService {
    let screen: ScreenInfo
    private let frames: [Recording]
    private var scenario: Scenario
    private let objects = NativeObjects()
    private var requests = 0
    private var validating = false

    init(_ samples: [Observation]) throws {
        guard let first = samples.first else { throw CaptureError(.invalidArgs, "empty recording") }
        let script = try Scenario(first.scenario)
        guard script.steps.count == samples.count else {
            throw CaptureError(.invalidArgs, "\(first.scenario) expected \(script.steps.count) frames, received \(samples.count)")
        }
        let types = Recording.Types()
        frames = try samples.enumerated().map { index, sample in
            guard sample.format == 1, sample.scenario == first.scenario, sample.bundle == first.bundle,
                  sample.version == first.version, sample.build == first.build, sample.framework == first.framework,
                  sample.model == first.model, sample.scale == first.scale, sample.screen == first.screen,
                  sample.orientation == 1, sample.mask == first.mask, sample.windows.count == 1,
                  sample.controllers.count == 1, sample.graphs.count == 1 else {
                throw CaptureError(.unsupported, "inconsistent or unsupported frame \(index)")
            }
            if samples.count > 1 || sample.step != nil {
                guard let step = sample.step, step.index == index, step.name == script.steps[index],
                      !step.session.isEmpty, step.session == first.step?.session,
                      index == 0 || step.elapsedNs > samples[index - 1].step!.elapsedNs else {
                    throw CaptureError(.invalidArgs, "unexpected session or step at frame \(index)")
                }
            }
            let frame = try Recording(sample, types: types)
            try frame.checkHierarchy()
            return frame
        }
        scenario = script
        UIScreen.main.scale = first.scale
        screen = ScreenInfo(width: Int(first.screen.width), height: Int(first.screen.height),
                            unit: .pt, scale: first.scale, rotation: 0)
        RecordedSwiftUIRuntime.lifetime = { [unowned self] in self.isAlive($0) }
    }

    private func isAlive(_ attribute: UInt64) -> Bool {
        let index = validating ? requests - 1 : requests
        let frame = frames[min(index, frames.count - 1)]
        let step = frame.sample.step
        let facts = validating ? step?.validation : step?.before
        let phase = validating ? "validation" : "before"
        validating = false
        guard index < frames.count, let id = Int(exactly: attribute), let alive = facts?[id] else {
            frame.missing("step.\(phase)[\(attribute)]", "unrecorded lifetime")
            return false
        }
        return alive
    }

    func check() throws {
        for frame in frames { try frame.check() }
        guard requests == frames.count, !validating else {
            throw CaptureError(.invalidArgs, "incomplete replay: \(requests)/\(frames.count) requests, validating=\(validating)")
        }
    }

    func locate(_ params: UiLocateParams, registry: NodeRegistry) throws -> UiLocateResult {
        throw CaptureError(.unsupported, "unexpected locate request")
    }

    func getTree(_ params: UiGetTreeParams, registry: NodeRegistry) async throws -> UiGetTreeResult {
        let index = requests
        requests += 1
        guard !validating, try params == scenario.params(index) else {
            throw CaptureError(.invalidArgs, "unexpected ui.getTree at frame \(index): \(params)")
        }
        let frame = frames[index]
        try frame.check()
        let tree: UiGetTreeResult
        do {
            tree = try await snapshot(frame, registry: registry)
        } catch {
            try frame.check()
            throw error
        }
        try frame.check()
        try scenario.observe(tree, at: index)
        validating = params.targetIds != nil
        return tree
    }

    private func snapshot(_ recording: Recording, registry: NodeRegistry) async throws -> UiGetTreeResult {
        let sample = recording.sample
        let views = try objects.views(in: recording)
        guard let id = sample.windows.first, views.indices.contains(id), let window = views[id] as? UIWindow else {
            throw recording.missing("windows", "missing window")
        }
        let ctx = SnapshotContext(registry: registry, includeHidden: true)
        let reader = SnapshotReader(screen: .main, ctx: ctx, providers: [SwiftUIProvider()])
        ctx.setAttachment(reader)
        let traversal = reader.makeTraversal(screenRect: sample.screen, clipRect: sample.screen, parentHidden: false,
                                              parent: .root, mounts: nil, scrollBounds: nil, mountedFrame: nil)
        let roots = try await ctx.captureRoots {
            try [window].compactMap { try reader.visit($0, source: nil, traversal: traversal, parent: .root, mounts: nil) }
        }
        let controller = try objects.controller(sample.controllers[0], in: recording)
        guard let page = try reader.page(controller, presented: false) else {
            throw recording.missing("controllers", "missing root page")
        }
        return UiGetTreeResult(screen: screen, maxLocalId: registry.maxIssuedId,
                               roots: try reader.occlusion.apply(roots, windows: [window], registry: registry), pages: [page])
    }

    func direct() async throws {
        var previous: NodeRegistry?
        for index in frames.indices {
            let registry = NodeRegistry(continuing: previous)
            let params = try scenario.params(index)
            let tree = try await getTree(params, registry: registry)
            do {
                try registry.validate(params.targetIds ?? [], in: tree)
            } catch {
                try frames[index].check()
                throw error
            }
            let data = try encodeTreeResponse(id: "live", result: tree, nodeCount: registry.observedCount)
            FileHandle.standardOutput.write(data + Data([10]))
            registry.releaseObservations()
            previous = registry
        }
        try check()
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
        let samples = try data.split(separator: 10).map { try decoder.decode(Observation.self, from: $0) }
        let service = try Replay(samples)
        defer { RecordedSwiftUIRuntime.lifetime = nil }
        let sample = samples[0]
        if !serving {
            checkRules()
            try checkWindowSelection()
            try checkReads(sample)
            try checkGraph(sample)
            try await service.direct()
            return
        }
        let server = SimulatorServer(ports: 0...0, uiService: service)
        defer { server.stop() }
        server.start(
            sdk: SdkInfo(version: MobileUseSDK.version, platform: .ios),
            app: AppInfo(id: sample.bundle, name: "Demo", version: "1.0", pid: Int(getpid())),
            device: DeviceInfo(osVersion: sample.version, model: sample.model, simulatorUdid: "snapshot-replay"),
            screen: service.screen
        ) { port in FileHandle.standardOutput.write(Data("\(port)\n".utf8)) }
        for try await _ in FileHandle.standardInput.bytes.lines { break }
        try service.check()
    }
}
