#if LIFECYCLE
import UIKit

@MainActor private func traceInput(_ row: String) {
    let file = FileManager.default.temporaryDirectory.appendingPathComponent("delivery-\(getpid())")
    let record = Data("\(Date().timeIntervalSince1970*1000) \(row)\n".utf8)
    if let handle = try? FileHandle(forWritingTo: file) {
        handle.seekToEndOfFile()
        handle.write(record)
        handle.closeFile()
    } else {
        try! record.write(to: file)
    }
}

private final class DeliveryWindow: UIWindow {
    override func sendEvent(_ event: UIEvent) {
        guard let touches = event.allTouches, !touches.isEmpty else {
            return super.sendEvent(event)
        }
        let rows = touches.compactMap { touch -> String? in
            guard touch.phase != .moved, touch.phase != .stationary else { return nil }
            let point = touch.location(in: self)
            let view = touch.view.map { NSStringFromClass(type(of: $0)) } ?? "-"
            return "\(touch.phase.rawValue):\(point.x),\(point.y):\(view):\(touch.timestamp)"
        }
        let stamp = Date().timeIntervalSince1970 * 1000
        if touches.contains(where: { $0.phase == .began && $0.location(in: self).y < 130 }) {
            let file = FileManager.default.temporaryDirectory.appendingPathComponent("backlog-\(getpid())")
            if let value = try? String(contentsOf: file, encoding: .utf8), let ms = UInt32(value) {
                traceInput("pause \(ms)")
                usleep(ms * 1000)
            }
        }
        super.sendEvent(event)
        if !rows.isEmpty {
            let toggle = subviews.first?.subviews.compactMap { $0 as? UISwitch }.first
            let states = toggle?.gestureRecognizers?.map { "\(type(of: $0)).\($0.state.rawValue)" } ?? []
            traceInput("touch \(stamp) all=\(touches.count) \(rows) \(states) key=\(isKeyWindow)")
        }
    }
}

@main
final class Lifecycle: UIResponder, UIApplicationDelegate {
    var window: UIWindow?
    private let edit = DispatchSource.makeSignalSource(signal: SIGUSR1, queue: .main)
    private let toggle = UISwitch(frame: CGRect(x: 20, y: 80, width: 50, height: 30))
    private let field = UITextField(frame: CGRect(x: 20, y: 130, width: 240, height: 40))
    private let scroll = UIScrollView(frame: CGRect(x: 20, y: 200, width: 240, height: 160))

    @objc private func recordPan(_ pan: UIPanGestureRecognizer) {
        if pan.state != .changed { traceInput("pan \(pan.state.rawValue) count=\(pan.numberOfTouches)") }
        guard pan.state == .began else { return }
        let file = FileManager.default.temporaryDirectory.appendingPathComponent("pan-\(getpid())")
        try! Data().write(to: file, options: .atomic)
    }

    func application(
        _ application: UIApplication,
        didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]?
    ) -> Bool {
        let window = DeliveryWindow(frame: UIScreen.main.bounds)
        let root = UIViewController()
        root.view.backgroundColor = .systemBackground
        toggle.accessibilityIdentifier = "toggle"
        var changes: [String] = []
        toggle.addAction(UIAction { [weak self] _ in
            guard let self else { return }
            changes.append(toggle.isOn ? "on" : "off")
            traceInput("toggle \(toggle.isOn)")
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
            traceInput("toggle button")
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
