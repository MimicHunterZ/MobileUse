#if LIFECYCLE
import UIKit

@main
final class Lifecycle: UIResponder, UIApplicationDelegate {
    var window: UIWindow?
    private let edit = DispatchSource.makeSignalSource(signal: SIGUSR1, queue: .main)
    private let toggle = UISwitch(frame: CGRect(x: 20, y: 80, width: 50, height: 30))
    private let field = UITextField(frame: CGRect(x: 20, y: 130, width: 240, height: 40))
    private let scroll = UIScrollView(frame: CGRect(x: 20, y: 200, width: 240, height: 160))

    @objc private func recordPan(_ pan: UIPanGestureRecognizer) {
        guard pan.state == .began else { return }
        let file = FileManager.default.temporaryDirectory.appendingPathComponent("pan-\(getpid())")
        try! Data().write(to: file, options: .atomic)
    }

    func application(
        _ application: UIApplication,
        didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]?
    ) -> Bool {
        let window = UIWindow(frame: UIScreen.main.bounds)
        let root = UIViewController()
        root.view.backgroundColor = .systemBackground
        toggle.accessibilityIdentifier = "toggle"
        var changes: [String] = []
        toggle.addAction(UIAction { [weak self] _ in
            guard let self else { return }
            changes.append(toggle.isOn ? "on" : "off")
            saveCallbacks(changes)
        }, for: .valueChanged)
        let button = UIButton(type: .system)
        button.frame = CGRect(x: 142, y: 80, width: 100, height: 28)
        button.accessibilityIdentifier = "toggle-button"
        button.setTitle("Toggle", for: .normal)
        button.addAction(UIAction { [weak self] _ in
            guard let self else { return }
            toggle.isOn.toggle()
            changes.append("button")
            saveCallbacks(changes)
        }, for: .touchUpInside)
        field.accessibilityIdentifier = "field"
        field.text = "Draft"
        field.borderStyle = .roundedRect
        scroll.contentInsetAdjustmentBehavior = .never
        scroll.panGestureRecognizer.addTarget(self, action: #selector(recordPan))
        scroll.contentSize = CGSize(width: 240, height: 400)
        let marker = UILabel(frame: CGRect(x: 0, y: 100, width: 200, height: 30))
        marker.accessibilityIdentifier = "marker"
        marker.text = "Item"
        field.addAction(UIAction { [weak self] _ in
            marker.text = "Submitted " + (self?.field.text ?? "")
        }, for: .editingDidEndOnExit)
        scroll.addSubview(marker)
        root.view.addSubview(toggle)
        root.view.addSubview(button)
        root.view.addSubview(field)
        root.view.addSubview(scroll)
        window.rootViewController = root
        self.window = window
        window.makeKeyAndVisible()
        signal(SIGUSR1, SIG_IGN)
        edit.setEventHandler { [weak self] in
            guard let self else { return }
            toggle.isOn = true
            field.text = "Edited"
            field.becomeFirstResponder()
            scroll.contentOffset.y = 80
        }
        edit.resume()
        return true
    }
}
#endif
