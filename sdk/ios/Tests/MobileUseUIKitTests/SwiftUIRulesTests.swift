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

@Test func localizedTextKeepsPositionsEscapesAndMissingArguments() {
    let args: [SwiftUIReflection.ResolvedFormatArg] = [.string("本地"), .signedInt(3)]
    #expect(SwiftUIReflection.formatLocalized("%2$lld · %1$@ %%", arguments: args) == "3 · 本地 %")
    #expect(SwiftUIReflection.formatLocalized("%lld / %@ / %d", arguments: args) == "本地 / 3 / %d")
    #expect(SwiftUIReflection.formatLocalized("%#@missing", arguments: args) == "%#@missing")
    #expect(SwiftUIReflection.formatLocalized("%@ 尾部%", arguments: args) == "%@ 尾部%")
}
#endif
