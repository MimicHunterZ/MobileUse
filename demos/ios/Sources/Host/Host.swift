import UIKit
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
#elseif !DEMO && !PAGES && !LIFECYCLE && !GEOMETRY && !LEGACYGEOMETRY && !OCCLUSION && !PERFORMANCE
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
        window.rootViewController = root
        self.window = window
        window.makeKeyAndVisible()
        return true
    }
}
#endif
