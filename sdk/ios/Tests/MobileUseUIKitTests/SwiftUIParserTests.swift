#if DEBUG && os(iOS) && targetEnvironment(simulator)
import MobileUseCore
import MobileUseProtocol
@testable import MobileUseUIKit
import SwiftUI
import Testing
import UIKit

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

@Test @MainActor
func brokenNamedPlaceholderCannotHideAnIncompatibleObjectConversion() throws {
    let count = 31
    let title = Text("格式 \(count, specifier: "%#@unfinished") + \(count, specifier: "%1$@")")
    let node = try parseRoot(record(title, [.environment: EnvironmentValues()]))
    #expect(node.text == "格式 %#@unfinished + %1$@")
    #expect(node.ios.textSource == "localizationKey")
}

@Test @MainActor
func incompatibleLocalizedArgumentsUsePlainTextForTheWholeTemplate() {
    let n = 52
    let value = Double(n) / 2
    let mismatch = Text("错误 \(n, specifier: "%@") / \(value, specifier: "%.1f")")
    let missing = Text("两个 \(n, specifier: "%02d") \(n, specifier: "%4$d")")
    let unknown = Text("未知 \(n, specifier: "%?")")
    #expect(SwiftUIReflection.string(mismatch) == "错误 52 / 26.0")
    #expect(SwiftUIReflection.string(missing) == "两个 52 %4$d")
    #expect(SwiftUIReflection.string(unknown) == "未知 %?")
}

private struct SystemScrollView {}

private struct PlatformViewRepresentableAdaptor<Content> {
    struct Storage {
        struct Identifier { let rawValue = "query" }
        struct Properties { let identifier = Identifier() }
        struct Value { let properties = Properties() }
        let value = Value()
    }
    let storage = Storage()
}

private final class PlatformViewHost: UIView {}

@Test @MainActor
func nestedMountTransfersItsIdentifierAndSubtreeOnlyOnce() throws {
    let frame = CGRect(x: 8, y: 12, width: 80, height: 30)
    let host = UIView(frame: CGRect(x: 0, y: 0, width: 100, height: 100))
    let scroll = UIScrollView(frame: frame)
    let platform = PlatformViewHost(frame: scroll.bounds)
    let input = UITextField(frame: platform.bounds)
    host.addSubview(scroll)
    scroll.addSubview(platform)
    platform.addSubview(input)

    let field = record(PlatformViewRepresentableAdaptor<Text>(), [
        .position: CGPoint.zero, .size: frame.size,
    ])
    let root = try parseRoot(record(SystemScrollView(), [
        .environment: EnvironmentValues(), .position: frame.origin, .size: frame.size,
    ], children: [field]))
    let child = try #require(root.children.first)
    let mounts = SwiftUIMounts()
    try mounts.associate([root], in: host, pixel: 0.5)
    #expect(root.attachment?.scrollView === scroll)
    #expect(child.ios.mountSource == "layout")
    #expect(mounts.pendingCount == 2)
    #expect(child.testID == "query")
    let control = UIKitControl(input, parent: .root)
    #expect(mounts.identifier(for: input, control: control) == "query")
    #expect(child.testID == nil)
    #expect(mounts.identifier(for: input, control: control) == nil)

    let raw = RawNode(
        id: 3, className: "Native", simpleName: "Native", bounds: Rect(frame),
        state: NodeState(enabled: true), actions: [], origin: "uikit"
    )
    #expect(mounts.attach(raw, for: platform))
    #expect(!mounts.attach(raw, for: platform))
    #expect(child.attachment?.subtree?.id == raw.id)
    #expect(mounts.pendingCount == 1)
    #expect(mounts.attach(raw, for: scroll))
    #expect(mounts.pendingCount == 0)
}

@Test @MainActor
func competingClaimsLeaveBothIdentifiersOnSwiftUI() throws {
    let host = UIView(frame: CGRect(x: 0, y: 0, width: 90, height: 40))
    let platform = PlatformViewHost(frame: host.bounds)
    let input = UITextField(frame: platform.bounds)
    host.addSubview(platform)
    platform.addSubview(input)
    let field = record(PlatformViewRepresentableAdaptor<Text>(), [
        .environment: EnvironmentValues(), .position: CGPoint.zero, .size: host.bounds.size,
    ])
    let nodes = try [parseRoot(field), parseRoot(field)]
    let mounts = SwiftUIMounts()
    try mounts.associate(nodes, in: host, pixel: 0.5)
    #expect(mounts.pendingCount == 0)
    #expect(mounts.identifier(for: input, control: UIKitControl(input, parent: .root)) == nil)
    for node in nodes {
        #expect(node.ios.mountCandidates == 1)
        #expect(node.ios.mountSource == "ambiguous")
        #expect(node.attachment == nil)
        #expect(node.testID == "query")
    }
}
#endif
