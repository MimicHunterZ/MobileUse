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
        let button = UIButton(type: .system)
        button.frame = root.view.bounds
        button.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        button.setTitle(token, for: .normal)
        button.addTarget(self, action: #selector(tapped), for: .touchUpInside)
        root.view.addSubview(button)
        window.rootViewController = root
        self.window = window
        window.makeKeyAndVisible()
        return true
    }

    @objc private func tapped() {
        login.notice("\(self.token, privacy: .public) tap")
    }
}
#endif
