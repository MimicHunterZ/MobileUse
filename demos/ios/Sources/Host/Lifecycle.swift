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
        let trace = FileManager.default.temporaryDirectory.appendingPathComponent("events-\(getpid())")
        try! Data().write(to: trace)
        func track(_ event: String) {
            let handle = try! FileHandle(forWritingTo: trace)
            handle.seekToEndOfFile()
            handle.write(Data("\(Date().timeIntervalSince1970 * 1000) \(event)\n".utf8))
            handle.closeFile()
        }
        for (name, event) in [("down", UIControl.Event.touchDown), ("up", .touchUpInside), ("change", .valueChanged)] {
            toggle.addAction(UIAction { [weak self] _ in
                track("\(name) \(self?.toggle.isOn == true)")
            }, for: event)
        }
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
        if CommandLine.arguments.contains("-competingDoubleTap") {
            let twice = UITapGestureRecognizer()
            twice.numberOfTapsRequired = 2
            twice.delaysTouchesBegan = true
            twice.delaysTouchesEnded = true
            root.view.addGestureRecognizer(twice)
            toggle.gestureRecognizers?.forEach { $0.require(toFail: twice) }
            track("competing \(toggle.gestureRecognizers?.count ?? 0)")
        }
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
