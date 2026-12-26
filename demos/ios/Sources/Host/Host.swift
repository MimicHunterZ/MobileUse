import UIKit
#if CONSOLE
import OSLog
#endif
#if SWIFTUI || MIXED
import SwiftUI
#endif

#if SWIFTUI
@main
struct Host: App {
    var body: some Scene {
        WindowGroup {
            SwiftUISample()
        }
    }
}
#elseif !LOCATESCENE && !DEMO && !PAGES && !LIFECYCLE && !GEOMETRY && !LEGACYGEOMETRY && !OCCLUSION && !PERFORMANCE
@main
final class Host: UIResponder, UIApplicationDelegate {
    var window: UIWindow?

    func application(
        _ application: UIApplication,
        didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]?
    ) -> Bool {
        let window = UIWindow(frame: UIScreen.main.bounds)
        let root = UIViewController()
        root.view.backgroundColor = .systemBackground
        let button = UIButton(type: .system)
        button.setTitle("Save", for: .normal)
        button.accessibilityIdentifier = "save"
        button.sizeToFit()
        button.center = root.view.center
        root.view.addSubview(button)
        #if MIXED
        addMixedHosts(to: root)
        #endif
        #if LOCATE
        window.rootViewController = locatePage() ?? root
        #else
        window.rootViewController = root
        #endif
        self.window = window
        window.makeKeyAndVisible()
        #if CONSOLE
        let token = "Console-\(ProcessInfo.processInfo.processIdentifier)"
        print("\(token) Swift 输出")
        debugPrint("\(token) debugPrint")
        FileHandle.standardError.write(Data("\(token) stderr\n".utf8))
        let logger = Logger(subsystem: "org.example.console", category: "Launch")
        logger.debug("\(token, privacy: .public) Debug")
        logger.notice("\(token, privacy: .public) Ready")
        #endif
        return true
    }
}
#endif
