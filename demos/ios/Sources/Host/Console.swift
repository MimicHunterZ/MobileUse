#if CONSOLE
import OSLog
import UIKit

@main
final class ConsoleApp: UIResponder, UIApplicationDelegate {
    var window: UIWindow?
    private let token = "Console-\(ProcessInfo.processInfo.processIdentifier)"
    private let login = Logger(subsystem: "org.example.console", category: "Login")

    func application(
        _ application: UIApplication,
        didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]?
    ) -> Bool {
        login.notice("\(self.token, privacy: .public) notice")
        Logger(subsystem: "org.example.console", category: "Auth")
            .error("\(self.token, privacy: .public) error\nsecond line")
        let window = UIWindow(frame: UIScreen.main.bounds)
        let root = UIViewController()
        let label = UILabel()
        label.frame = root.view.bounds
        label.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        label.textAlignment = .center
        label.text = token
        root.view.backgroundColor = .systemBackground
        root.view.addSubview(label)
        window.rootViewController = root
        self.window = window
        window.makeKeyAndVisible()
        return true
    }

    func applicationDidEnterBackground(_ application: UIApplication) {
        login.notice("\(self.token, privacy: .public) background")
    }
}
#endif
