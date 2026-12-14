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
func nodeRegistryWeakReleaseAndBeginSnapshotReset() {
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
    #expect(registry.maxIssuedId == 0)
    #expect(registry.existingIdFor(persistent) == nil)
    #expect(registry.resolve(beforeResetId) == nil)

    let afterResetId = registry.idFor(persistent)
    #expect(afterResetId == 1)
    #expect(registry.resolve(afterResetId) === persistent)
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

    while true {
        let tasks = ctx.takePending()
        if tasks.isEmpty { break }
        for task in tasks {
            try await task.execute()
        }
    }

    let spliced = ctx.spliceDeferredChildren(into: [root])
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
    let tasks = ctx.takePending()
    #expect(tasks.count == 1)
    do {
        try await tasks[0].execute()
        Issue.record("Expected stale snapshot error")
    } catch let error as CaptureError {
        #expect(error.error.code == .timeout)
    } catch {
        Issue.record("Unexpected error: \(error)")
    }
}
#endif
