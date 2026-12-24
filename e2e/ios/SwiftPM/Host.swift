import SwiftUI
import UIKit

// Pass the key at launch so it cannot be mistaken for an SDK string in the binary.
private func checkEnvironment() {
    guard let key = ProcessInfo.processInfo.environment["PROBE_KEY"] else { return }
    let value = getenv(key).map { String(cString: $0) }
    precondition((value ?? "unset") == ProcessInfo.processInfo.environment["PROBE_EXPECTED"])
}

#if SWIFTUI
@main
struct Host: App {
    init() { checkEnvironment() }

    var body: some Scene {
        WindowGroup {
            Text("SwiftUI").accessibilityIdentifier("declarative")
        }
    }
}
#else
@main
final class Host: UIResponder, UIApplicationDelegate {
    var window: UIWindow?

    func application(
        _ application: UIApplication,
        didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]?
    ) -> Bool {
        checkEnvironment()
        let window = UIWindow(frame: UIScreen.main.bounds)
        let root = UIViewController()
        let button = UIButton(type: .system)
        button.setTitle("UIKit", for: .normal)
        button.accessibilityIdentifier = "native"
        button.frame = CGRect(x: 40, y: 100, width: 120, height: 60)
        root.view.addSubview(button)
        #if MIXED
        let child = UIHostingController(rootView: Text("SwiftUI").accessibilityIdentifier("declarative"))
        root.addChild(child)
        child.view.frame = CGRect(x: 40, y: 200, width: 200, height: 100)
        root.view.addSubview(child.view)
        child.didMove(toParent: root)
        #endif
        window.rootViewController = root
        self.window = window
        window.makeKeyAndVisible()
        return true
    }
}
#endif
