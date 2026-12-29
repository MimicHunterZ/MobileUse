import Foundation

// Handwritten logic checks complement the real framework shapes.
func checkRules() {
    let plain = "AddGestureModifier<TapGesture>"
    precondition(gesturePriority(modifier: plain, iosMajor: 18) == .default)
    precondition(gesturePriority(modifier: plain, iosMajor: 26) == .unknown)
    precondition(gesturePriority(modifier: "AddGestureModifier<G, NewCombiner>", iosMajor: 26) == .unknown)
    precondition(gesturePriority(modifier: "OtherModifier<G>", iosMajor: 18) == .unknown)

    func actions(_ tree: GestureTree) -> [NodeActionKind] {
        var result = GestureActions()
        tree.collect(into: &result)
        return result.kinds
    }
    let tap = GestureTree.tap(.init(count: 1))
    precondition(actions(.exclusive(.init(children: [tap, tap]))) == [.click])
    precondition(actions(.tap(.init(count: 3))).isEmpty)
    precondition(actions(.sequence(.init(children: [tap, tap]))).isEmpty)
    precondition(actions(.simultaneous(.init(children: [tap, tap]))).isEmpty)
    precondition(actions(.physicalButtonPress(.init())).isEmpty)
    precondition(actions(.unknown(.init())).isEmpty)
    precondition(actions(.pinch(.init(minimumScaleDelta: 0.1))) == [.pinch])
    precondition(actions(.rotate(.init(minimumAngleDelta: 0.2))) == [.rotate])

    func format(_ template: String, _ arguments: [SwiftUIReflection.ResolvedFormatArg], _ locale: String = "en_US") -> String {
        SwiftUIReflection.formatLocalized(template, arguments: arguments, locale: Locale(identifier: locale))
    }
    precondition(format("%2$@ %1$lld%%", [.signedInt(4), .string("Saved")]) == "Saved 4%")
    precondition(format("%.1f", [.floating(1.5)], "fr_FR") == "1,5")
    precondition(format("%@ %llu", [.string("Count"), .unsignedInt(3)]) == "Count 3")
    precondition(format("%lld / %@ %%", [.string("N/A")]) == "N/A / %@ %")
    precondition(format("bad %", [.signedInt(1)]) == "bad %")
}

func checkReads(_ sample: Observation) throws {
    var fixture = sample
    fixture.values = [
        .init(type: "Object", qualified: "Object", style: "struct", fields: [
            .init(label: "name", value: 1), .init(label: "nested", value: 2), .init(label: "self", value: 0),
        ]),
        .init(type: "Optional<String>", qualified: "Swift.Optional<Swift.String>", style: "optional"),
        .init(type: "Opaque", qualified: "Opaque", incomplete: "depth limit"),
    ]
    let recording = try Recording(fixture)
    let root = recording.read(0, at: "object[0]")
    precondition(SwiftUIReflection.field(root, "absent") == nil)
    let name = SwiftUIReflection.field(root, "name")
    precondition(name != nil && Mirror(reflecting: name!).displayStyle == .optional)
    precondition(Mirror(reflecting: name!).children.isEmpty)
    precondition(SwiftUIReflection.field(root, "self") as? Reflected === root as? Reflected)
    try recording.check()
    // An actual platform failure is not a gap. Swallowing a gap cannot clear it.
    do {
        _ = try recording.property(.init(name: "position", read: .unavailable), at: "position")
        preconditionFailure("expected AGGraphGetValue error")
    } catch let error as CaptureError {
        precondition(error.message == "SwiftUI debug value unavailable")
    }
    try recording.check()
    _ = SwiftUIReflection.field(root, "nested", "content")
    precondition(recording.failure?.message.contains("object[0].nested: depth limit") == true)
    _ = try? recording.check()
    precondition(recording.failure != nil)
}

@MainActor
func checkGraph(_ sample: Observation) throws {
    var fixture = sample
    fixture.graphs = [0: [0]]
    fixture.values = [.init(type: "V", qualified: "Demo.V", typeID: 1)]
    let skipped = Observation.Property(name: "unused", read: .unrecorded("not safe to load"))
    fixture.elements = [
        .init(flags: 1, hasAttribute: true, hasMetadata: true, children: [1, 2]),
        .init(flags: 0, hasAttribute: true, hasMetadata: true, value: 0, weakID: 5,
              resolved: true, properties: [skipped]),
        .init(flags: 0, hasAttribute: true, hasMetadata: true, value: 0, weakID: 6, resolved: false),
    ]
    func capture() throws -> [SwiftUIRecord] {
        let recording = try Recording(fixture)
        let host = UIView(recording, 0)
        let graph = try SwiftUIRuntime.graph(for: host)
        let records = try graph.capture(host)
        try recording.check()
        return records
    }

    let records = try capture()
    precondition(records.count == 2 && records[0].identity?.weakAttribute == 5)
    precondition(records[1].identity == nil)
    fixture.elements[1].properties = [.init(name: "position", read: .unrecorded("missing position"))]
    do {
        _ = try capture()
        preconditionFailure("expected a required property to fail")
    } catch let error as CaptureError {
        precondition(error.message.contains("elements[1].position: missing position"))
    }
    fixture.mask = 1
    do {
        _ = try capture()
        preconditionFailure("a nonzero mask must include type and value")
    } catch let error as CaptureError {
        precondition(error.message == "SwiftUI debug type or value unavailable")
    }
    fixture.mask = 0
    let disabled = try capture()
    precondition(disabled.isEmpty)
}

@MainActor
func checkWindowSelection() throws {
    struct Window: WindowReading, Equatable {
        var windowClass = "UIWindow"
        var sceneID: String? = "main"
        var level: CGFloat = 0
        var alpha: CGFloat = 1
        var bounds = CGRect(x: 0, y: 0, width: 300, height: 480)
        var isHidden = false
    }
    struct Scene: WindowSceneReading {
        var applicationRole = true
        var foregroundActive = true
        var windows: [Window]
    }
    func reject(_ scenes: [Scene], delegate: Window? = nil, active: Bool = true, expected: CaptureError) throws {
        do {
            _ = try selectWindows(active: active, scenes: scenes, delegate: delegate)
            throw CaptureError(.internal, "window selection accepted \(scenes) instead of \(expected.code)")
        } catch let error as CaptureError where error == expected { }
    }
    let app = Window()
    let editing = Window(windowClass: "UITextEffectsWindow", level: 10)
    let legacy = Window(sceneID: nil)
    let invisible = [Window(alpha: 0), Window(bounds: .zero), Window(isHidden: true)]
    let absent = CaptureError(.appNotForeground, "No visible foreground application windows")
    let overlayOnly = Scene(windows: invisible + [editing])
    try reject([overlayOnly], delegate: legacy, expected: absent)
    try reject([], delegate: app, expected: absent)
    try reject([Scene(windows: [app])], active: false, expected: CaptureError(.appNotForeground, "App is not active"))
    try reject([Scene(windows: [app]), Scene(windows: [Window(sceneID: "another")])],
               expected: CaptureError(.ambiguous, "Multiple foreground application scenes: another, main"))
    let ignored = [Scene(applicationRole: false, windows: [app]), Scene(foregroundActive: false, windows: [app])]
    let fallback = try selectWindows(active: true, scenes: ignored, delegate: legacy)
    precondition(fallback == [legacy])
    let peer = Window(windowClass: "Peer")
    let visible = Scene(windows: [editing, app, peer] + invisible)
    let selected = try selectWindows(active: true, scenes: ignored + [overlayOnly, visible], delegate: legacy)
    precondition(selected == [app, peer, editing])
}
