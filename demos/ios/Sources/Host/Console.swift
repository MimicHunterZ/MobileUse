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
        print("\(token) Swift 输出")
        FileHandle.standardError.write(Data("\(token) stderr\n".utf8))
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
        let marker = FileManager.default.temporaryDirectory.appendingPathComponent("long")
        if FileManager.default.fileExists(atPath: marker.path) {
            try? FileManager.default.removeItem(at: marker)
            print(token, String(repeating: "打印😀", count: 12_000))
            print(token, String(repeating: "\u{1}", count: 3_000_000))
            FileHandle.standardError.write(Data("\(token) last".utf8))
            try? FileHandle.standardError.close()
            print("\(token) still open")
        }
        return true
    }

    func applicationDidEnterBackground(_ application: UIApplication) {
        login.notice("\(self.token, privacy: .public) background")
        let counts = [STDOUT_FILENO, STDERR_FILENO].map { descriptor in
            "after\n".withCString { bytes in Darwin.write(descriptor, bytes, 6) }
        }
        let result = FileManager.default.temporaryDirectory.appendingPathComponent(token)
        try? Data("\(counts)".utf8).write(to: result, options: .atomic)
    }
}
#endif
