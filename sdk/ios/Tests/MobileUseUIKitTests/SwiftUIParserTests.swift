#if DEBUG && os(iOS) && targetEnvironment(simulator)
import MobileUseCore
import MobileUseProtocol
@testable import MobileUseUIKit
import SwiftUI
import Testing

private struct TestView: View {
    var body: some View { EmptyView() }
}

private struct ButtonAction {
    let gesture = TapGesture()
    let action: () -> Void = { Issue.record("Capture invoked an action") }
}

private struct SizedSpaceElement {}

private final class SpaceTag {
    let element = SizedSpaceElement()
    let translation = CGSize(width: 70, height: 90)
}

private struct Transform {
    let head: SpaceTag?
    let pendingTranslation: CGSize
}

private func record(
    _ value: Any,
    _ properties: [_ViewDebug.Property: Any] = [:],
    children: [SwiftUIRecord] = []
) -> SwiftUIRecord {
    SwiftUIRecord(type: type(of: value), value: value, properties: properties, identity: nil, children: children)
}

@MainActor
private func parseRoot(_ record: SwiftUIRecord) throws -> ParsedSwiftUINode {
    #if MOBILEUSE_PERFORMANCE
    let parsed = try SwiftUIParser.parse([record], trace: nil)
    #else
    let parsed = try SwiftUIParser.parse([record])
    #endif
    return try #require(parsed.first)
}

@Test @MainActor
func actionInheritsOnlyItsSingleChildPath() throws {
    var parent = EnvironmentValues()
    parent.mobileUseSource = SwiftUICallSite(file: "Demo.swift", line: 1, column: 1, call: "TestView")
    var disabled = EnvironmentValues()
    disabled.isEnabled = false
    let action = record(ButtonAction(), [.environment: disabled])
    let frame = CGRect(x: 7, y: 6, width: 20, height: 10)
    let properties: [_ViewDebug.Property: Any] = [
        .environment: parent, .position: frame.origin, .size: frame.size,
    ]
    let button = try parseRoot(record(TestView(), properties, children: [record("wrapper", children: [action])]))
    #expect(button.isButton && !button.enabled)
    #expect(button.displayName == "TestView")
    #expect(button.gestureBounds == frame)
    #expect(button.source == nil)
    #expect(button.ios.enabledSource == "actionEnvironment")

    let siblings = try parseRoot(record(TestView(), properties, children: [action, record(Text("Title"))]))
    #expect(!siblings.isButton && siblings.enabled)
    #expect(siblings.source?.call == "TestView")
    #expect(siblings.children[0].isButton && !siblings.children[0].enabled)
    #expect(siblings.children[0].gestureBounds == nil)
    #expect(siblings.children[1].enabled && !siblings.children[1].isButton)
}

@Test @MainActor
func spaceNameKeepsExistingTransformOnlyForNonzeroOrigin() throws {
    let size = CGSize(width: 10, height: 20)
    let tag = Transform(head: SpaceTag(), pendingTranslation: .zero)
    let root = try parseRoot(record(TestView(), [
        .environment: EnvironmentValues(),
        .transform: Transform(head: nil, pendingTranslation: CGSize(width: 8, height: 4)),
    ], children: [
        record("named", [.position: CGPoint(x: 10, y: 10), .size: size, .transform: tag]),
        record("zero", [.position: CGPoint.zero, .size: size, .transform: tag]),
        record("sibling", [.position: CGPoint(x: 20, y: 30), .size: size]),
    ]))
    #expect(root.children.map { $0.frame?.origin } == [
        CGPoint(x: 2, y: 6), CGPoint(x: -70, y: -90), CGPoint(x: 12, y: 26),
    ])
}

@Test @MainActor
func formattedTextKeepsItsLabelAndSource() throws {
    let name = "田"
    let title = Text("Hello \(name)").accessibilityLabel(Text(verbatim: "title"))
    let node = try parseRoot(record(title, [.environment: EnvironmentValues()]))
    #expect(node.text == "Hello 田")
    #expect(node.label == "title")
    #expect(node.ios.textSource == "localizationKey")
}
#endif
