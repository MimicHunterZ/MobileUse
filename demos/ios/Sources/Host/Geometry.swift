#if GEOMETRY || LEGACYGEOMETRY
import UIKit

@main
final class Geometry: UIResponder, UIApplicationDelegate {
    func application(_ application: UIApplication, supportedInterfaceOrientationsFor window: UIWindow?) -> UIInterfaceOrientationMask {
        UserDefaults.standard.bool(forKey: "referenceTaps") ? .portrait : .all
    }

    #if LEGACYGEOMETRY
    var window: UIWindow?
    private let fixture = GeometryScene()

    func application(_ application: UIApplication, didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        let window = UIWindow(frame: UIScreen.main.bounds)
        self.window = window
        fixture.configure(window, scene: nil)
        return true
    }
    #else
    func application(
        _ application: UIApplication, configurationForConnecting session: UISceneSession,
        options: UIScene.ConnectionOptions
    ) -> UISceneConfiguration {
        let configuration = UISceneConfiguration(name: nil, sessionRole: session.role)
        configuration.delegateClass = GeometryScene.self
        return configuration
    }
    #endif
}

private final class PartialCover: UIButton {
    var start: CGFloat = 80

    override func point(inside point: CGPoint, with event: UIEvent?) -> Bool {
        point.x >= start && super.point(inside: point, with: event)
    }
}

private final class ScreenElement: UIAccessibilityElement {
    override var accessibilityFrameInContainerSpace: CGRect {
        get { .zero }
        set {}
    }
}

private final class TapWindow: UIWindow {
    private var taps: [String] = []

    override func sendEvent(_ event: UIEvent) {
        super.sendEvent(event)
        guard let screen = windowScene?.screen, event.type == .touches else { return }
        for touch in event.allTouches ?? [] where touch.phase == .ended {
            let point = convert(touch.location(in: self), to: screen.coordinateSpace)
            taps.append("\(Int(point.x.rounded())),\(Int(point.y.rounded()))")
            accessibilityValue = taps.joined(separator: " ")
        }
    }
}

final class GeometryScene: UIResponder, UIWindowSceneDelegate, UITableViewDataSource {
    var window: UIWindow?
    private var modal: UIWindow?
    private var callbacks: [String] = []
    private let scroll = UIScrollView(frame: CGRect(x: 32, y: 8, width: 200, height: 80))
    private let table = UITableView(frame: CGRect(x: 32, y: 160, width: 200, height: 80))
    private let advance = DispatchSource.makeSignalSource(signal: SIGUSR1, queue: .main)
    private var rows: [Int] = []
    private var reused = 0

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
        guard let scene = scene as? UIWindowScene else { return }
        let window = UserDefaults.standard.bool(forKey: "recordTaps")
            ? TapWindow(windowScene: scene) : UIWindow(windowScene: scene)
        configure(window, scene: scene)
    }

    func configure(_ window: UIWindow, scene: UIWindowScene?) {
        let controller = UIViewController()
        window.rootViewController = controller
        window.accessibilityIdentifier = "offset"
        window.frame = CGRect(x: 32, y: 72, width: 272, height: 248)
        self.window = window
        let root = controller.view!
        root.backgroundColor = .white
        if UserDefaults.standard.bool(forKey: "referenceTaps") {
            window.frame = CGRect(x: 20, y: 80, width: 340, height: 730)
            addTargets(to: root, scene: scene)
            window.makeKeyAndVisible()
            return
        }
        addMarkers(to: root)

        table.accessibilityIdentifier = "table"
        table.contentInsetAdjustmentBehavior = .never
        table.isPrefetchingEnabled = false
        table.rowHeight = 40
        table.estimatedRowHeight = 0
        table.register(UITableViewCell.self, forCellReuseIdentifier: "item")
        table.dataSource = self
        root.addSubview(table)
        window.makeKeyAndVisible()

        signal(SIGUSR1, SIG_IGN)
        advance.setEventHandler { [weak self] in
            guard let self else { return }
            if scroll.contentOffset.y == 0 {
                scroll.contentOffset.y = 60
                for row in [10, 20] {
                    table.contentOffset.y = CGFloat(row) * table.rowHeight
                    table.layoutIfNeeded()
                }
            } else if #available(iOS 16, *) {
                window.windowScene?.requestGeometryUpdate(.iOS(interfaceOrientations: .landscapeRight)) {
                    fatalError($0.localizedDescription)
                }
            }
        }
        advance.resume()
    }

    private func addTargets(to root: UIView, scene: UIWindowScene?) {
        func button(_ id: String, _ x: CGFloat, _ y: CGFloat, _ width: CGFloat, in parent: UIView) -> UIButton {
            let button = id == "partialCover" || id == "thinCover" ? PartialCover() : UIButton()
            button.frame = CGRect(x: x, y: y, width: width, height: 50)
            button.accessibilityIdentifier = id
            button.addAction(UIAction { [weak self] _ in
                guard let self else { return }
                callbacks.append(id)
                if UserDefaults.standard.bool(forKey: "recordCallbacks") { saveCallbacks(callbacks) }
                window?.accessibilityValue = callbacks.joined(separator: " ")
            }, for: .touchUpInside)
            parent.addSubview(button)
            return button
        }
        let item = button("item-A", 30, 85, 280, in: root)
        _ = button("cover", 130, 85, 180, in: root)
        let move = button("move", 30, 20, 100, in: root)
        move.addAction(UIAction { _ in item.frame.origin.y = 180 }, for: .touchUpInside)

        _ = button("under", 30, 250, 100, in: root)
        _ = button("transparent", 30, 250, 100, in: root)
        _ = button("pass", 180, 250, 100, in: root)
        button("through", 180, 250, 100, in: root).isUserInteractionEnabled = false

        let host = button("host", 30, 320, 200, in: root)
        let virtual = UIAccessibilityElement(accessibilityContainer: host)
        virtual.accessibilityIdentifier = "virtual"
        virtual.accessibilityTraits = .button
        virtual.accessibilityFrameInContainerSpace = CGRect(x: 10, y: 5, width: 80, height: 40)
        let missing = UIAccessibilityElement(accessibilityContainer: host)
        missing.accessibilityIdentifier = "missing"
        let absolute = ScreenElement(accessibilityContainer: host)
        absolute.accessibilityIdentifier = "absolute"
        absolute.accessibilityTraits = .button
        absolute.accessibilityFrame = CGRect(x: 60, y: 405, width: 80, height: 40)
        host.accessibilityElements = [virtual, absolute, missing]
        _ = button("virtualCover", 80, 320, 150, in: root)

        let clip = UIView(frame: CGRect(x: 30, y: 390, width: 40, height: 50))
        clip.clipsToBounds = true
        root.addSubview(clip)
        _ = button("clipped", 0, 0, 180, in: clip)
        let rotated = button("rotated", 180, 390, 100, in: root)
        rotated.transform = CGAffineTransform(rotationAngle: .pi / 4)

        for name in [UIResponder.keyboardDidShowNotification, UIResponder.keyboardDidHideNotification] {
            NotificationCenter.default.addObserver(self, selector: #selector(recordKeyboard), name: name, object: nil)
        }
        let field = UITextField(frame: CGRect(x: 180, y: 20, width: 100, height: 50))
        field.accessibilityIdentifier = "editor"
        field.inputView = UIView(frame: CGRect(x: 0, y: 0, width: 340, height: 300))
        root.addSubview(field)
        _ = button("behindKeyboard", 30, 660, 100, in: root)
        let dismiss = button("dismiss", 0, 180, 30, in: root)
        dismiss.addAction(UIAction { _ in field.resignFirstResponder() }, for: .touchUpInside)

        guard let scene else { return }
        _ = button("translated", 275, 320, 50, in: root)
        button("shiftedCover", 275, 320, 50, in: root).transform = CGAffineTransform(translationX: 0.125, y: 0)
        _ = button("thin", 285, 465, 50, in: root)
        let thin = button("thinCover", 285, 465, 50, in: root) as! PartialCover
        thin.start = 0.1
        _ = button("behindDiamond", 30, 530, 280, in: root)
        button("diamond", 145, 530, 50, in: root).transform = CGAffineTransform(rotationAngle: .pi / 4)
        _ = button("behindPartial", 30, 595, 280, in: root)
        _ = button("partialCover", 30, 595, 280, in: root)

        let overlay = UIWindow(windowScene: scene)
        overlay.windowLevel = .alert
        let controller = UIViewController()
        overlay.rootViewController = controller
        _ = button("modal", 50, 330, 100, in: controller.view)
        modal = overlay
        let show = button("show", 30, 465, 100, in: root)
        show.addAction(UIAction { _ in overlay.isHidden = false }, for: .touchUpInside)
    }

    @objc private func recordKeyboard(_ note: Notification) {
        let shown = note.name == UIResponder.keyboardDidShowNotification
        let rect = note.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect
        let state = shown ? "shown \(rect?.minY ?? -1) \(rect?.maxY ?? -1)" : "hidden"
        let file = FileManager.default.temporaryDirectory.appendingPathComponent("keyboard-\(getpid())")
        try! state.write(to: file, atomically: true, encoding: .utf8)
    }

    private func addMarkers(to root: UIView) {
        @discardableResult
        func add(_ parent: UIView, _ id: String, _ x: CGFloat, _ y: CGFloat, _ width: CGFloat, _ height: CGFloat) -> UIView {
            let view = UIView(frame: CGRect(x: x, y: y, width: width, height: height))
            view.accessibilityIdentifier = id
            parent.addSubview(view)
            return view
        }

        scroll.accessibilityIdentifier = "viewport"
        scroll.contentInsetAdjustmentBehavior = .never
        scroll.contentSize = CGSize(width: 200, height: 240)
        scroll.showsVerticalScrollIndicator = false
        root.addSubview(scroll)
        add(scroll, "above", 0, -20, 20, 20)
        add(scroll, "below", 0, 80, 20, 20).accessibilityLabel = "Next"
        add(scroll, "left", -20, 60, 20, 20)
        add(scroll, "right", 200, 60, 20, 20)
        let marker = add(scroll, "marker", 8, 52, 44, 24)
        marker.accessibilityLabel = "Marker"
        marker.backgroundColor = .red
        let outside = add(scroll, "outside", 208, 64, 12, 16)
        let folded = add(outside, "folded", -128, 0, 64, 16)
        let visible = add(folded, "visible", 0, 0, 64, 16)
        visible.accessibilityLabel = "Visible"
        visible.backgroundColor = .yellow
        let hidden = add(scroll, "hidden", 120, 64, 20, 16)
        hidden.isHidden = true
        add(hidden, "hiddenChild", 0, 0, 20, 16).accessibilityLabel = "Hidden"
        add(scroll, "transparent", 100, 64, 16, 16).alpha = 0

        let outer = add(root, "outer", 32, 104, 80, 40)
        outer.clipsToBounds = true
        let inner = add(outer, "inner", 20, 10, 100, 20)
        inner.clipsToBounds = true
        let partial = add(inner, "partial", -10, -6, 90, 40)
        partial.accessibilityLabel = "Partial"
        partial.backgroundColor = .cyan
        add(inner, "outerClip", 60, 0, 16, 10)
        add(inner, "innerClip", 12, -10, 16, 10)

        let transformed = add(root, "transformed", 150, 116, 30, 16)
        transformed.backgroundColor = .blue
        transformed.accessibilityLabel = "Rotated"
        transformed.transform = CGAffineTransform(rotationAngle: .pi / 2).scaledBy(x: 2, y: 1)
    }

    func tableView(_ tableView: UITableView, numberOfRowsInSection section: Int) -> Int { 500 }

    func tableView(_ tableView: UITableView, cellForRowAt indexPath: IndexPath) -> UITableViewCell {
        let cell = tableView.dequeueReusableCell(withIdentifier: "item", for: indexPath)
        if cell.accessibilityIdentifier != nil { reused += 1 }
        rows.append(indexPath.row)
        tableView.accessibilityValue = "\(reused) \(rows)"
        cell.accessibilityIdentifier = "item-\(indexPath.row)"
        cell.accessibilityLabel = "Item \(indexPath.row)"
        return cell
    }
}
#endif
