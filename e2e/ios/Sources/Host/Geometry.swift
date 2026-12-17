#if GEOMETRY
import UIKit

@main
final class Geometry: UIResponder, UIApplicationDelegate {
    func application(
        _ application: UIApplication, configurationForConnecting session: UISceneSession,
        options: UIScene.ConnectionOptions
    ) -> UISceneConfiguration {
        let configuration = UISceneConfiguration(name: nil, sessionRole: session.role)
        configuration.delegateClass = GeometryScene.self
        return configuration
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
    private let scroll = UIScrollView(frame: CGRect(x: 32, y: 8, width: 200, height: 80))
    private let table = UITableView(frame: CGRect(x: 32, y: 160, width: 200, height: 80))
    private let advance = DispatchSource.makeSignalSource(signal: SIGUSR1, queue: .main)
    private var rows: [Int] = []
    private var reused = 0

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
        guard let scene = scene as? UIWindowScene else { return }
        let window = UserDefaults.standard.bool(forKey: "recordTaps")
            ? TapWindow(windowScene: scene) : UIWindow(windowScene: scene)
        let controller = UIViewController()
        window.rootViewController = controller
        window.accessibilityIdentifier = "offset"
        window.frame = CGRect(x: 32, y: 72, width: 272, height: 248)
        self.window = window
        let root = controller.view!
        root.backgroundColor = .white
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
