#if DEBUG && os(macOS)
import Foundation
import MobileUseCore
import MobileUseProtocol
import Testing

private final class DummyNode {
    let value: Int

    init(_ value: Int) {
        self.value = value
    }
}

@MainActor
private final class DummyHandle: NodeHandle {
    private weak var owner: AnyObject?
    let key: String

    init(owner: AnyObject, key: String) {
        self.owner = owner
        self.key = key
    }

    var isAlive: Bool {
        owner != nil
    }

    var target: AnyObject? {
        owner
    }
}

@Test
@MainActor
func nodeRegistryIdentityAndVirtualHandles() {
    let registry = NodeRegistry()
    #expect(!registry.hasSnapshot)
    #expect(registry.generation == 0)
    #expect(registry.maxIssuedId == 0)

    let first = DummyNode(1)
    let second = DummyNode(1)
    #expect(registry.existingIdFor(first) == nil)

    let id1 = registry.idFor(first)
    let id2 = registry.idFor(second)
    #expect(registry.hasSnapshot)
    #expect(registry.generation == 1)
    #expect(id1 == 1)
    #expect(id2 == 2)
    #expect(registry.idFor(first) == id1)
    #expect(registry.existingIdFor(first) == id1)
    #expect(registry.resolve(id1) === first)
    #expect(registry.resolve(id2) === second)
    #expect(registry.maxIssuedId == 2)

    var factoryCalls = 0
    let virtualId1 = registry.idForVirtual(provider: "swiftui", host: first, localKey: "0/1") {
        factoryCalls += 1
        return DummyHandle(owner: first, key: "0/1")
    }
    let virtualId1Again = registry.idForVirtual(provider: "swiftui", host: first, localKey: "0/1") {
        factoryCalls += 1
        return DummyHandle(owner: first, key: "0/1")
    }
    let virtualId2 = registry.idForVirtual(provider: "swiftui", host: first, localKey: "0/2") {
        factoryCalls += 1
        return DummyHandle(owner: first, key: "0/2")
    }
    #expect(factoryCalls == 2)
    #expect(virtualId1 == 3)
    #expect(virtualId1Again == virtualId1)
    #expect(virtualId2 == 4)
    #expect((registry.resolve(virtualId1) as? DummyHandle)?.key == "0/1")

    let child = DummyNode(99)
    var adapterFactoryCalls = 0
    let adapterId = registry.idForAdapterChild(host: first, child: child) {
        adapterFactoryCalls += 1
        return DummyHandle(owner: child, key: "adapter")
    }
    let adapterIdAgain = registry.idForAdapterChild(host: first, child: child) {
        adapterFactoryCalls += 1
        return DummyHandle(owner: child, key: "adapter")
    }
    #expect(adapterFactoryCalls == 1)
    #expect(adapterId == 5)
    #expect(adapterIdAgain == adapterId)
    #expect(registry.maxIssuedId == 5)
}

@Test
@MainActor
func nodeRegistryPreservesLiveIdsAcrossCaptures() {
    let registry = NodeRegistry()
    registry.beginSnapshot()
    let gen1 = registry.generation

    let transientId: Int
    do {
        let transient = DummyNode(42)
        transientId = registry.idFor(transient)
        #expect(registry.resolve(transientId) === transient)
    }
    #expect(registry.resolve(transientId) == nil)

    let persistent = DummyNode(7)
    let beforeResetId = registry.idFor(persistent)
    #expect(beforeResetId == 2)

    let ctx = SnapshotContext(registry: registry, includeHidden: true)
    #expect(ctx.isActive())

    registry.beginSnapshot()
    #expect(registry.generation == gen1 + 1)
    #expect(!ctx.isActive())
    #expect(registry.maxIssuedId == 2)
    #expect(registry.existingIdFor(persistent) == nil)
    #expect(registry.resolve(beforeResetId) == nil)

    let afterResetId = registry.idFor(persistent)
    #expect(afterResetId == beforeResetId)
    #expect(registry.resolve(afterResetId) === persistent)
    #expect(registry.idFor(DummyNode(42)) == 3)
}

private func tree(_ ids: [Int], page: Int?) -> UiGetTreeResult {
    UiGetTreeResult(
        screen: ScreenInfo(width: 320, height: 480, unit: .pt, scale: 2, rotation: 0),
        roots: ids.map {
            RawNode(id: $0, className: "Test", simpleName: "Test",
                    bounds: Rect(x: 0, y: 0, width: 50, height: 20),
                    state: NodeState(enabled: true), actions: [], origin: "test")
        },
        pages: page.map { [PageNode(id: $0, className: "Page", simpleName: "Page")] }
    )
}

@MainActor
private func errorCode(_ registry: NodeRegistry, _ target: Int, _ result: UiGetTreeResult) throws -> ErrorCode? {
    do {
        try registry.validate([target], in: result)
        return nil
    } catch let error as CaptureError {
        return error.code
    }
}

@Test
@MainActor
func captureTransactionsPreserveDetachedObjectsAndRejectReplacements() throws {
    let first = NodeRegistry(continuing: nil)
    let page = DummyNode(0)
    let owner = DummyNode(1)
    var transient: DummyNode? = DummyNode(2)
    let original = first.idFor(try #require(transient))
    let parent = first.idFor(page)
    let stable = first.idFor(owner)
    transient = nil
    let missing = NodeRegistry(continuing: first)
    let pageId = missing.idFor(page)
    #expect(pageId == parent)
    let result = tree([], page: pageId)
    try missing.validate([pageId], in: result)
    #expect(try errorCode(missing, stable, result) == .notHittable)
    #expect(try errorCode(missing, original, result) == .staleRef)
    let returned = NodeRegistry(continuing: missing)
    let other = DummyNode(2)
    let newId = returned.idFor(other)
    #expect(newId > first.maxIssuedId)
    #expect(first.maxIssuedId == missing.maxIssuedId)
    #expect(returned.idFor(owner) == stable)
    try returned.validate([newId, stable], in: tree([stable, newId], page: nil))
    #expect(try errorCode(returned, stable, tree([stable, stable], page: nil)) == .ambiguous)
    #expect(try errorCode(returned, stable, tree([stable], page: stable)) == .ambiguous)
}

@Test
@MainActor
func virtualKeysOutliveHandlesUntilConfirmedRetired() throws {
    let registry = NodeRegistry()
    let host = DummyNode(1)
    let other = DummyNode(1)
    let local = registry.idForVirtual(provider: "engine", host: host, localKey: "42") {
        DummyHandle(owner: host, key: "old")
    }
    weak var prior: AnyObject?
    prior = registry.resolve(local)
    let separate = registry.idForVirtual(provider: "engine", host: other, localKey: "42") {
        DummyHandle(owner: other, key: "another")
    }
    #expect(local != separate)
    registry.beginSnapshot()
    #expect(prior == nil)
    #expect(try errorCode(registry, local, tree([], page: nil)) == .notHittable)
    registry.retainVirtualKeys(provider: "engine", host: host, localKeys: ["42"])
    let renewed = registry.idForVirtual(provider: "engine", host: host, localKey: "42") {
        DummyHandle(owner: host, key: "new")
    }
    #expect(local == renewed)
    #expect((registry.resolve(local) as? DummyHandle)?.key == "new")
    registry.beginSnapshot()
    registry.retainVirtualKeys(provider: "engine", host: host, localKeys: [])
    #expect(try errorCode(registry, local, tree([], page: nil)) == .staleRef)
    #expect(try errorCode(registry, separate, tree([], page: nil)) == .notHittable)
}

private struct Candidate: NodeCandidate {
    let key: String
    weak var owner: DummyNode?
    var isAlive: Bool { owner != nil }

    static func == (lhs: Self, rhs: Self) -> Bool { lhs.key == rhs.key }
    func hash(into hasher: inout Hasher) { hasher.combine(key) }
}

@Test
@MainActor
func runtimeCandidatesRequireUniqueLiveEvidenceInOriginalHost() throws {
    let registry = NodeRegistry()
    let host = DummyNode(1)
    let other = DummyNode(2)
    func register(_ owner: DummyNode?, in view: DummyNode, ambiguous: Bool) -> Int {
        registry.idForCandidate(provider: "test", host: view,
                                identity: owner.map { Candidate(key: "one", owner: $0) },
                                ambiguous: ambiguous) { candidate in
            DummyHandle(owner: view, key: candidate.key)
        }
    }
    var evidence: DummyNode? = DummyNode(3)
    let initial = register(evidence, in: host, ambiguous: false)
    let unsupported = register(nil, in: host, ambiguous: false)
    registry.beginSnapshot()
    let copy = register(evidence, in: other, ambiguous: false)
    #expect(copy != initial)
    #expect(try errorCode(registry, initial, tree([copy], page: nil)) == .notHittable)
    registry.beginSnapshot()
    let a = register(evidence, in: host, ambiguous: true)
    let b = register(evidence, in: host, ambiguous: true)
    #expect(Set([initial, a, b]).count == 3)
    #expect(try errorCode(registry, unsupported, tree([a, b], page: nil)) == .notHittable)
    #expect(try errorCode(registry, initial, tree([a, b], page: nil)) == .ambiguous)
    #expect(try errorCode(registry, a, tree([a, b], page: nil)) == .ambiguous)
    registry.beginSnapshot()
    #expect(register(evidence, in: host, ambiguous: false) == initial)
    try registry.validate([initial], in: tree([initial], page: nil))
    evidence = nil
    registry.beginSnapshot()
    let replacement = register(other, in: host, ambiguous: false)
    #expect(initial != replacement)
    #expect(try errorCode(registry, initial, tree([replacement], page: nil)) == .notHittable)
    #expect(try errorCode(registry, a, tree([replacement], page: nil)) == .ambiguous)
}

@Test
@MainActor
func snapshotContextDeferAndNestedSplice() async throws {
    let registry = NodeRegistry()
    registry.beginSnapshot()
    let ctx = SnapshotContext(registry: registry, includeHidden: true)

    func makeNode(id: Int, name: String, origin: String, children: [RawNode]? = nil) -> RawNode {
        RawNode(
            id: id,
            className: name,
            simpleName: name,
            bounds: Rect(x: 0, y: 0, width: 100, height: 100),
            state: NodeState(enabled: true),
            actions: [],
            origin: origin,
            children: children
        )
    }

    let root = makeNode(id: 1, name: "UIWindow", origin: "uikit", children: [
        makeNode(id: 2, name: "FlutterView", origin: "uikit"),
    ])

    ctx.defer({
        try await Task.sleep(nanoseconds: 5_000_000)
        return 3
    }, merge: { nestedHostId in
        let nestedHost = makeNode(id: nestedHostId, name: "NestedFlutterView", origin: "uikit")
        ctx.setDeferredChildren([makeNode(id: 10, name: "RootWidget", origin: "flutter", children: [nestedHost])], for: 2)
        ctx.defer({
            "LeafText"
        }, merge: { leafName in
            ctx.setDeferredChildren([makeNode(id: 11, name: leafName, origin: "flutter")], for: nestedHostId)
        })
    })

    let spliced = try await ctx.captureRoots { [root] }
    let flutterHost = try #require(spliced.first?.children?.first)
    #expect(flutterHost.id == 2)
    let dartRoot = try #require(flutterHost.children?.first)
    #expect(dartRoot.id == 10)
    let nestedHost = try #require(dartRoot.children?.first)
    #expect(nestedHost.id == 3)
    let leaf = try #require(nestedHost.children?.first)
    #expect(leaf.id == 11)
    #expect(leaf.simpleName == "LeafText")
}

@Test
@MainActor
func snapshotContextDeferFailsWhenGenerationChanges() async {
    let registry = NodeRegistry()
    registry.beginSnapshot()
    let ctx = SnapshotContext(registry: registry, includeHidden: true)

    ctx.defer({
        "payload"
    }, merge: { _ in
        Issue.record("Merge should not run for stale snapshot generation")
    })

    registry.beginSnapshot()
    do {
        _ = try await ctx.captureRoots { [] }
        Issue.record("Expected stale snapshot error")
    } catch let error as CaptureError {
        #expect(error.code == .timeout)
    } catch {
        Issue.record("Unexpected error: \(error)")
    }
}

@Test
@MainActor
func failedTraversalReleasesPendingMergeAndAttachments() async throws {
    weak var retained: SnapshotContext?
    do {
        let ctx = SnapshotContext(registry: NodeRegistry(), includeHidden: true)
        retained = ctx
        _ = try await ctx.captureRoots {
            ctx.setAttachment(ctx)
            ctx.deferReply({ reply in
                reply(.success(1))
            }, decode: { (id: Int) in
                Issue.record("Decoded a reply after traversal failed")
                return id
            }, merge: { ctx.setDeferredChildren([], for: $0) })
            throw CaptureError(.notFound, "Second engine not ready")
        }
        Issue.record("Expected traversal failure")
    } catch let error as CaptureError {
        #expect(error.code == .notFound)
    }
    #expect(retained == nil)
}

@MainActor
private func failStalledBatch(_ unblock: @escaping @MainActor () -> Void) -> Task<Void, Never> {
    Task {
        do {
            try await Task.sleep(for: .seconds(5))
        } catch {
            return
        }
        Issue.record("Snapshot batch stalled")
        unblock()
    }
}

@Test
@MainActor
func batchMergesInRegistrationOrderAfterBothReplies() async throws {
    let ctx = SnapshotContext(registry: NodeRegistry(), includeHidden: true)
    var order: [Int] = []
    var first: (@Sendable (Result<Int, Error>) -> Void)?
    let watchdog = failStalledBatch { first?(.failure(CancellationError())) }
    defer { watchdog.cancel() }
    _ = try await ctx.captureRoots {
        ctx.deferReply({ first = $0 }, decode: { (id: Int) in id }, merge: { order.append($0) })
        let completeFirst = try #require(first)
        ctx.deferReply({ $0(.success(2)) }, decode: { (id: Int) in
            completeFirst(.success(1))
            return id
        }, merge: { order.append($0) })
        #expect(order.isEmpty)
        return []
    }
    #expect(order == [1, 2])
}

@Test
@MainActor
func laterFailureCancelsWaitingSiblingWithoutMerging() async throws {
    let ctx = SnapshotContext(registry: NodeRegistry(), includeHidden: true)
    let (started, signal) = AsyncStream<Void>.makeStream()
    do {
        _ = try await ctx.captureRoots {
            ctx.defer({
                signal.yield()
                try await Task.sleep(for: .seconds(5))
                Issue.record("Sibling was not cancelled")
            }, merge: { Issue.record("Partial merge") })
            ctx.deferReply({ $0(.success(2)) }, decode: { (id: Int) in id },
                           merge: { _ in Issue.record("Merged a failed batch") })
            ctx.defer({
                for await _ in started { break }
                throw CaptureError(.internal, "Failed reply")
            }, merge: { _ in Issue.record("Merged failed operation") })
            return []
        }
        Issue.record("Expected batch failure")
    } catch let error as CaptureError {
        #expect(error.code == .internal)
    }
}

@Test
@MainActor
func cancellationDropsLateReplyWhileFirstOperationIsBlocked() async throws {
    let ctx = SnapshotContext(registry: NodeRegistry(), includeHidden: true)
    let (started, signal) = AsyncStream<CheckedContinuation<Void, Never>>.makeStream()
    var reply: (@Sendable (Result<Int, Error>) -> Void)?
    var silent: (@Sendable (Result<Int, Error>) -> Void)?
    let watchdog = failStalledBatch {
        signal.finish()
        reply?(.failure(CancellationError()))
        silent?(.failure(CancellationError()))
    }
    defer { watchdog.cancel() }
    let task = Task {
        try await ctx.captureRoots {
            ctx.defer({
                await withCheckedContinuation { continuation in
                    if case .terminated = signal.yield(continuation) {
                        continuation.resume()
                    }
                }
            }, merge: { Issue.record("Merged cancelled operation") })
            ctx.deferReply({ reply = $0 }, decode: { (id: Int) in
                Issue.record("Decoded late reply")
                return id
            }, merge: { _ in Issue.record("Merged late reply") })
            ctx.deferReply({ silent = $0 }, decode: { (id: Int) in
                Issue.record("Decoded after capture returned")
                return id
            }, merge: { _ in Issue.record("Merged cancelled operation") })
            return []
        }
    }
    for await resume in started {
        task.cancel()
        reply?(.success(2))
        resume.resume()
        break
    }
    #expect(reply != nil)
    do {
        _ = try await task.value
        Issue.record("Expected cancellation")
    } catch is CancellationError {}
    let complete = try #require(silent)
    complete(.success(3))
}

@MainActor
private final class DummyWeakEvalHandle: WeakEvalHandle {
    private weak var owner: AnyObject?
    let elementId: Int

    init(owner: AnyObject, elementId: Int) {
        self.owner = owner
        self.elementId = elementId
    }

    var isAlive: Bool { owner != nil }
    var target: AnyObject? { owner }
}

@Test
@MainActor
func weakEvalHandleSurvivesReleaseAndRetiresWithVirtualKeyOrHost() throws {
    let first = NodeRegistry(continuing: nil)
    let native = DummyNode(10)
    var host: DummyNode? = DummyNode(20)
    let liveHost = try #require(host)
    let nativeId = first.idFor(native)
    let virtualId = first.idForVirtual(
        provider: "flutter",
        host: liveHost,
        localKey: "isolates/1:0:7",
        evalHandle: DummyWeakEvalHandle(owner: liveHost, elementId: 7)
    ) {
        DummyHandle(owner: liveHost, key: "isolates/1:0:7")
    }
    first.releaseObservations()

    let resolved = try #require(first.evalHandle(virtualId) as? DummyWeakEvalHandle)
    #expect(resolved.elementId == 7)
    #expect(try first.evalHandle(nativeId) == nil)
    #expect(throws: CaptureError.self) {
        _ = try first.evalHandle(999)
    }

    let next = NodeRegistry(continuing: first)
    let continued = try #require(next.evalHandle(virtualId) as? DummyWeakEvalHandle)
    #expect(continued.elementId == 7)

    next.retainVirtualKeys(provider: "flutter", host: liveHost, localKeys: [])
    do {
        _ = try next.evalHandle(virtualId)
        Issue.record("Expected staleRef after virtual key retirement")
    } catch let error as CaptureError {
        #expect(error.code == .staleRef)
    }

    let hostBound = NodeRegistry(continuing: nil)
    let boundId: Int = {
        let ephemeral = DummyNode(30)
        return hostBound.idForVirtual(
            provider: "flutter",
            host: ephemeral,
            localKey: "isolates/1:0:9",
            evalHandle: DummyWeakEvalHandle(owner: ephemeral, elementId: 9)
        ) {
            DummyHandle(owner: ephemeral, key: "isolates/1:0:9")
        }
    }()
    host = nil
    do {
        _ = try hostBound.evalHandle(boundId)
        Issue.record("Expected staleRef after host deallocation")
    } catch let error as CaptureError {
        #expect(error.code == .staleRef)
    }
}

@Test
@MainActor
func pendingCaptureUpdatesOnlyItsOwnBindings() throws {
    let host = DummyNode(1)
    let published = NodeRegistry(continuing: nil)
    func register(in registry: NodeRegistry, provider: String, elementId: Int) -> Int {
        registry.idForVirtual(
            provider: provider, host: host, localKey: "item",
            evalHandle: DummyWeakEvalHandle(owner: host, elementId: elementId)
        ) {
            DummyHandle(owner: host, key: "capture-\(elementId)")
        }
    }
    let native = published.idFor(host)
    let item = register(in: published, provider: "first", elementId: 1)
    let other = register(in: published, provider: "second", elementId: 2)
    published.releaseObservations()

    let pending = NodeRegistry(continuing: published)
    #expect(pending.existingIdFor(host) == nil)
    #expect(pending.idFor(host) == native)
    #expect(register(in: pending, provider: "first", elementId: 3) == item)
    #expect(register(in: pending, provider: "first", elementId: 4) == item)
    #expect((pending.resolve(item) as? DummyHandle)?.key == "capture-3")
    #expect((try pending.evalHandle(item) as? DummyWeakEvalHandle)?.elementId == 4)
    pending.retainVirtualKeys(provider: "second", host: host, localKeys: [])
    #expect(throws: CaptureError.self) { _ = try pending.evalHandle(other) }
    #expect(pending.observedCount == 2)
    try pending.validate([native, item], in: tree([native, item], page: nil))
    #expect(published.observedCount == 0)
    #expect((try published.evalHandle(item) as? DummyWeakEvalHandle)?.elementId == 1)
    #expect((try published.evalHandle(other) as? DummyWeakEvalHandle)?.elementId == 2)
}

@Test
@MainActor
func releasedAdapterChildIsStaleEvenWhenItsHostIsStillObserved() throws {
    let registry = NodeRegistry()
    let host = DummyNode(1)
    let native = registry.idFor(host)
    var child: DummyNode? = DummyNode(2)
    let adapter = registry.idForAdapterChild(host: host, child: try #require(child)) {
        DummyHandle(owner: host, key: "item")
    }
    child = nil
    #expect(throws: CaptureError.self) { _ = try registry.evalHandle(adapter) }
    #expect(try errorCode(registry, adapter, tree([native], page: nil)) == .staleRef)
    registry.beginSnapshot()
    #expect(registry.idFor(host) == native)
    let replacement = DummyNode(2)
    let next = registry.idForAdapterChild(host: host, child: replacement) {
        DummyHandle(owner: host, key: "item")
    }
    #expect(next > adapter)
}
#endif
