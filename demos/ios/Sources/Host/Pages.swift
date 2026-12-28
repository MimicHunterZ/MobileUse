#if PAGES
import UIKit

@main
final class Pages: UIResponder, UIApplicationDelegate {
    func application(
        _ application: UIApplication, configurationForConnecting session: UISceneSession,
        options: UIScene.ConnectionOptions
    ) -> UISceneConfiguration {
        let configuration = UISceneConfiguration(name: nil, sessionRole: session.role)
        configuration.delegateClass = PageScene.self
        return configuration
    }
}

private final class UnloadedPage: UIViewController {
    override func loadView() {
        fatalError("Inspecting the page hierarchy must not load this view")
    }
}

private final class DetachedPage: UIViewController {}
private final class DetailPage: UIViewController {}
private final class OtherPage: UIViewController {}

final class PageScene: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?
    private let tabs = UITabBarController()
    private var overlays: [UIWindow] = []
    private let advance = DispatchSource.makeSignalSource(signal: SIGUSR1, queue: .main)
    private var step = 0

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
        guard let scene = scene as? UIWindowScene else { return }
        let main = UIWindow(windowScene: scene)
        main.accessibilityIdentifier = "main"
        let detail = DetailPage()
        detail.view.accessibilityIdentifier = "detail"
        detail.view.backgroundColor = .systemBackground
        let detached = DetachedPage()
        detached.view.accessibilityIdentifier = "detached"
        for child in [detached, UnloadedPage()] {
            detail.addChild(child)
            child.didMove(toParent: detail)
        }
        let other = OtherPage()
        other.view.accessibilityIdentifier = "other"
        let navigation = UINavigationController(rootViewController: UIViewController())
        navigation.pushViewController(detail, animated: false)
        tabs.viewControllers = [navigation, other]
        main.rootViewController = tabs
        window = main
        main.makeKeyAndVisible()

        for (name, level) in [("high", UIWindow.Level.alert), ("peer", .normal), ("low", .init(-1))] {
            let overlay = UIWindow(windowScene: scene)
            overlay.accessibilityIdentifier = name
            overlay.windowLevel = level
            overlay.frame = CGRect(x: 24, y: 72, width: 144, height: 48)
            overlay.rootViewController = UIViewController()
            overlay.isHidden = false
            overlays.append(overlay)
        }
        signal(SIGUSR1, SIG_IGN)
        advance.setEventHandler { [weak self] in self?.next() }
        advance.resume()
    }

    private func next() {
        step += 1
        switch step {
        case 1:
            overlays[1].makeKey()
        case 2:
            let alert = UIAlertController(title: "Review changes", message: nil, preferredStyle: .alert)
            alert.addAction(UIAlertAction(title: "OK", style: .default))
            tabs.present(alert, animated: false)
        case 3:
            tabs.dismiss(animated: false) {
                self.tabs.selectedIndex = 1
                let field = UITextField(frame: CGRect(x: 0, y: 0, width: 120, height: 40))
                self.tabs.view.addSubview(field)
                field.becomeFirstResponder()
            }
        case 4:
            window?.isHidden = true
            for overlay in overlays { overlay.isHidden = true }
            // UIKit can leave the editing overlay visible after the app hides its last window.
            window?.windowScene?.windows.first {
                NSStringFromClass(type(of: $0)) == "UITextEffectsWindow"
            }?.isHidden = false
        case 5:
            window?.makeKeyAndVisible()
        case 6:
            let options = UIScene.ActivationRequestOptions()
            options.requestingScene = window?.windowScene
            UIApplication.shared.requestSceneSessionActivation(nil, userActivity: nil, options: options)
        default:
            break
        }
    }
}
#endif
