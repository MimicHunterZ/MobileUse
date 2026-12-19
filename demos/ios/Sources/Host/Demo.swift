#if DEMO
import SwiftUI
import UIKit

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
            guard let scenario = scenarios.first(where: { $0.id == id }) else {
                fatalError("Unknown scenario: \(id)")
            }
            window.rootViewController = controller(scenario)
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
