#if DEMO
#if canImport(MobileUse)
import MobileUse
#endif
import SwiftUI
import UIKit

struct EvalMessage {
    let id: Int
    let failed: Bool
    let text: String
}

final class EvalInbox {
    nonisolated(unsafe) static let shared = EvalInbox()

    var messages: [EvalMessage] = [
        EvalMessage(id: 42, failed: false, text: "Synced"),
        EvalMessage(id: 71, failed: true, text: "Timeout"),
        EvalMessage(id: 89, failed: true, text: "Checksum"),
    ]
    private var retryCount = 2

    func currentRetries() -> Int { retryCount }

    @MainActor
    func retry() async throws -> Int {
        try await Task.sleep(nanoseconds: 10_000_000)
        retryCount += 1
        return retryCount
    }

    func trace(_ marker: String) {
        let url = URL(fileURLWithPath: NSTemporaryDirectory()).appendingPathComponent("eval-trace.log")
        let line = Data((marker + "\n").utf8)
        if FileManager.default.fileExists(atPath: url.path),
           let handle = try? FileHandle(forWritingTo: url) {
            defer { try? handle.close() }
            _ = try? handle.seekToEnd()
            try? handle.write(contentsOf: line)
        } else {
            try? line.write(to: url, options: .atomic)
        }
    }
}

final class EvalTag {
    let id: String
    var label: String

    init(id: String, label: String) {
        self.id = id
        self.label = label
    }
}

final class EvalBadgeView: UIView {
    var tags: [EvalTag] = [EvalTag(id: "tag_vip", label: "VIP")]
    var retained: EvalTag?
}

final class EvalAccessibilityView: UIView {
    let item: UIAccessibilityElement

    override init(frame: CGRect) {
        let element = UIAccessibilityElement(accessibilityContainer: NSNull())
        element.accessibilityIdentifier = "a11y_item"
        element.accessibilityLabel = "A11y Action"
        element.accessibilityFrameInContainerSpace = CGRect(x: 0, y: 0, width: 120, height: 32)
        self.item = element
        super.init(frame: frame)
        self.item.accessibilityContainer = self
        isAccessibilityElement = false
        accessibilityElements = [item]
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }
}

#if canImport(MobileUse)
@MainActor
private final class EvalBadgeAdapter: NodeAdapter {
    func describe(_ target: EvalBadgeView, into builder: NodeMetadataBuilder) {
        builder.role = "group"
        builder.putExt("badgeType", String(describing: type(of: target)))
    }

    func children(of target: EvalBadgeView) -> [AnyObject] {
        target.tags
    }
}

@MainActor
private final class EvalTagAdapter: NodeAdapter {
    func describe(_ target: EvalTag, into builder: NodeMetadataBuilder) {
        builder.testId = target.id
        builder.text = target.label
    }
}

@MainActor private var evalAdaptersRegistered = false
#endif

final class EvalDetailController: UIViewController {
    override func viewDidLoad() {
        super.viewDidLoad()
        view.accessibilityIdentifier = "detail_root"
        view.backgroundColor = .secondarySystemBackground
    }
}

final class EvalRootController: UIViewController {
    var retainedView: UIView?
    var detailController: EvalDetailController?

    func detachDetail() {
        guard let detail = detailController else { return }
        detail.willMove(toParent: nil)
        detail.view.removeFromSuperview()
        detail.removeFromParent()
        detailController = nil
    }
}

@MainActor
private func makeEvalHost() -> UIViewController {
    #if canImport(MobileUse)
    if !evalAdaptersRegistered {
        evalAdaptersRegistered = true
        MobileUseUIKit.registerAdapter(EvalBadgeAdapter())
        MobileUseUIKit.registerAdapter(EvalTagAdapter())
    }
    #endif
    let root = EvalRootController()
    root.view.backgroundColor = .systemBackground

    let status = UILabel(frame: CGRect(x: 20, y: 80, width: 220, height: 32))
    status.text = "Pending"
    status.accessibilityIdentifier = "status_label"
    root.view.addSubview(status)

    let badge = EvalBadgeView(frame: CGRect(x: 20, y: 124, width: 160, height: 36))
    badge.accessibilityIdentifier = "vip_badge"
    root.view.addSubview(badge)

    let detail = EvalDetailController()
    root.addChild(detail)
    detail.view.frame = CGRect(x: 20, y: 172, width: 220, height: 60)
    root.view.addSubview(detail.view)
    detail.didMove(toParent: root)
    root.detailController = detail

    let hosting = UIHostingController(
        rootView: VStack {
            Button("Virtual Action") {}
                .accessibilityIdentifier("virtual_btn")
        }
    )
    root.addChild(hosting)
    hosting.view.frame = CGRect(x: 20, y: 248, width: 220, height: 80)
    root.view.addSubview(hosting.view)
    hosting.didMove(toParent: root)

    let a11yHost = EvalAccessibilityView(frame: CGRect(x: 20, y: 344, width: 220, height: 40))
    a11yHost.accessibilityIdentifier = "a11y_host"
    root.view.addSubview(a11yHost)

    return root
}

@main
final class Demo: UIResponder, UIApplicationDelegate {
    func application(
        _ application: UIApplication, configurationForConnecting session: UISceneSession,
        options: UIScene.ConnectionOptions
    ) -> UISceneConfiguration {
        let configuration = UISceneConfiguration(name: nil, sessionRole: session.role)
        configuration.delegateClass = DemoScene.self
        return configuration
    }
}

final class DemoScene: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?
    private struct Scenario: Decodable, Identifiable {
        enum Host: String, Decodable {
            case basic, interactions, review
        }
        let id: String
        let title: String
        let group: String
        let host: Host
    }

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
        guard let scene = scene as? UIWindowScene else { return }
        let window = UIWindow(windowScene: scene)
        self.window = window
        let url = Bundle.main.url(forResource: "scenarios", withExtension: "json")!
        let scenarios = try! JSONDecoder().decode([Scenario].self, from: Data(contentsOf: url))
        if let id = UserDefaults.standard.string(forKey: "scenario") {
            if id == "eval" {
                window.rootViewController = makeEvalHost()
            } else {
                guard let scenario = scenarios.first(where: { $0.id == id }) else {
                    fatalError("Unknown scenario: \(id)")
                }
                window.rootViewController = controller(scenario)
            }
        } else {
            let sections = Dictionary(grouping: scenarios, by: \.group)
            var seen = Set<String>()
            let groups = scenarios.map(\.group).filter { seen.insert($0).inserted }
            window.rootViewController = UIHostingController(rootView: List {
                ForEach(groups, id: \.self) { group in
                    Section(group) {
                        ForEach(sections[group]!) { scenario in
                            Button(scenario.title) { [weak self] in
                                guard let self else { return }
                                let page = self.controller(scenario)
                                self.window?.rootViewController?.present(page, animated: true)
                            }
                        }
                    }
                }
            })
        }
        window.makeKeyAndVisible()
    }

    private func controller(_ scenario: Scenario) -> UIViewController {
        switch scenario.host {
        case .interactions: return UIHostingController(rootView: Interactions(scenario: scenario.id))
        case .review: return UIHostingController(rootView: Review(scenario: scenario.id))
        case .basic: break
        }
        if scenario.id == "swiftui" { return UIHostingController(rootView: SwiftUISample()) }
        if scenario.id == "editor" { return makeEditorDemoController() }
        let root = UIViewController()
        root.view.backgroundColor = .systemBackground
        let button = UIButton(type: .system)
        button.setTitle("Save", for: .normal)
        button.accessibilityIdentifier = "save"
        button.sizeToFit()
        button.center = root.view.center
        root.view.addSubview(button)
        switch scenario.id {
        case "controls": addControls(to: root.view)
        case "mixed-hosts": addMixedHosts(to: root)
        case "layout": addLayoutHost(to: root)
        default: precondition(scenario.id == "uikit")
        }
        return root
    }
}
#endif
