#if DEBUG && os(macOS)
import MobileUseProtocol
@testable import MobileUseUIKit
import Testing

@Test func gesturePriorityUsesTheModifierTypeEvenWhenTheGestureHasAName() {
    // Unqualified type names captured before SDK interpretation in the gestures demo.
    let ios18: [(String, GesturePriority)] = [
        ("AddGestureModifier<_EndedGesture<TapGesture>>", .default),
        ("HighPriorityGestureModifier<_EndedGesture<TapGesture>>", .high),
        ("SimultaneousGestureModifier<_EndedGesture<TapGesture>>", .simultaneous),
        ("SimultaneousGestureModifier<_EndedGesture<DragGesture>>", .simultaneous),
        ("AddGestureModifier<_EndedGesture<ExclusiveGesture<DragGesture, TapGesture>>>", .default),
        ("AddGestureModifier<_EndedGesture<ExclusiveGesture<LongPressGesture, TapGesture>>>", .default),
        ("AddGestureModifier<_EndedGesture<ExclusiveGesture<TapGesture, TapGesture>>>", .default),
        ("AddGestureModifier<_EndedGesture<SequenceGesture<LongPressGesture, DragGesture>>>", .default),
    ]
    let ios26: [(String, GesturePriority)] = [
        ("AddGestureModifier<_EndedGesture<TapGesture>, DefaultGestureCombiner>", .default),
        ("AddGestureModifier<_EndedGesture<TapGesture>, HighPriorityGestureCombiner>", .high),
        ("AddGestureModifier<_EndedGesture<TapGesture>, SimultaneousGestureCombiner>", .simultaneous),
        ("AddGestureModifier<_EndedGesture<DragGesture>, SimultaneousGestureCombiner>", .simultaneous),
        ("AddGestureModifier<_EndedGesture<ExclusiveGesture<DragGesture, TapGesture>>, DefaultGestureCombiner>", .default),
        ("AddGestureModifier<_EndedGesture<ExclusiveGesture<LongPressGesture, TapGesture>>, DefaultGestureCombiner>", .default),
        ("AddGestureModifier<_EndedGesture<ExclusiveGesture<TapGesture, TapGesture>>, DefaultGestureCombiner>", .default),
        ("AddGestureModifier<_EndedGesture<SequenceGesture<LongPressGesture, DragGesture>>, DefaultGestureCombiner>", .default),
    ]
    for (name, priority) in ios18 { #expect(gesturePriority(name, beforeIOS26: true) == priority) }
    for (name, priority) in ios26 { #expect(gesturePriority(name, beforeIOS26: false) == priority) }
    #expect(gesturePriority("AddGestureModifier<_EndedGesture<TapGesture>>", beforeIOS26: false) == .unknown)
}

@Test func exclusiveAndSequentialActionsKeepOrderAndOnlyUnambiguousThresholds() {
    let tap = GestureTree.tap(.init(count: 1))
    let press = GestureTree.longPress(.init(seconds: 0.35, maximumDistance: 10))
    let drag = GestureTree.drag(.init(minimumDistance: 12))
    var actions = GestureActions()
    GestureTree.exclusive(.init(children: [.tap(.init(count: 2)), tap])).collect(into: &actions)
    GestureTree.sequence(.init(children: [press, drag])).collect(into: &actions)
    GestureTree.sequence(.init(children: [drag, press])).collect(into: &actions)
    GestureTree.simultaneous(.init(children: [press, drag])).collect(into: &actions)
    #expect(actions.kinds == [.doubleClick, .click, .longPressDrag])
    #expect(actions.actionParams?.longPressDrag == .init(minimumDurationMs: 350, minimumDistance: 12))
    GestureTree.exclusive(.init(children: [press, tap])).collect(into: &actions)
    #expect(actions.actionParams?.longClick?.minimumDurationMs == 350)
    GestureTree.longPress(.init(seconds: 0.4, maximumDistance: 10)).collect(into: &actions)
    #expect(actions.kinds == [.doubleClick, .click, .longPressDrag, .longClick])
    #expect(actions.actionParams?.longClick == nil)
}

@Test func directAndCombinedGesturesPreserveOnlySupportedActions() {
    let pinch = GestureTree.pinch(.init(minimumScaleDelta: 0.25))
    let rotate = GestureTree.rotate(.init(minimumAngleDelta: 0.5))
    var actions = GestureActions()
    for ignored in [GestureTree.unknown(.init()), .physicalButtonPress(.init()),
                    .tap(.init(count: 3)), .simultaneous(.init(children: [pinch, rotate]))] {
        ignored.collect(into: &actions)
    }
    #expect(actions.kinds.isEmpty)
    GestureTree.drag(.init(minimumDistance: 15)).collect(into: &actions)
    pinch.collect(into: &actions)
    rotate.collect(into: &actions)
    #expect(actions.kinds == [.drag, .pinch, .rotate])
    #expect(actions.actionParams?.drag?.minimumDistance == 15)

    var control = GestureActions()
    control.add(.click)
    control.addLongClick(.init(minimumDurationMs: 500))
    control.add(.doubleClick)
    control.addSwipe(.init(direction: .left))
    control.add(.drag)
    control.add(.pinch)
    control.add(.rotate)
    #expect(control.kinds == [.click, .longClick, .doubleClick, .swipe, .drag, .pinch, .rotate])
    #expect(control.actionParams == ActionParams(longClick: .init(minimumDurationMs: 500), swipe: .init(direction: .left)))
    control.addSwipe(.init(direction: .right))
    #expect(control.actionParams?.swipe == nil)
}

@Test func localizedTextKeepsPositionsEscapesAndMissingArguments() {
    let classify = SwiftUIReflection.classifyFormatValue
    let args = [classify("本地"), classify(3)]
    #expect([1, 2].map { SwiftUIReflection.formatLocalized("Row %lld", arguments: [classify($0)]) } == ["Row 1", "Row 2"])
    #expect(SwiftUIReflection.formatLocalized("%llu", arguments: [classify(UInt64(5))]) == "5")
    #expect(SwiftUIReflection.formatLocalized("%.0f", arguments: [classify(7.0)]) == "7")
    #expect(SwiftUIReflection.formatLocalized("%2$lld · %1$@ %%", arguments: args) == "3 · 本地 %")
    #expect(SwiftUIReflection.formatLocalized("%lld / %@ / %d", arguments: args) == "本地 / 3 / %d")
    #expect(SwiftUIReflection.formatLocalized("%#@missing", arguments: args) == "%#@missing")
    #expect(SwiftUIReflection.formatLocalized("%@ 尾部%", arguments: args) == "%@ 尾部%")
}
#endif
