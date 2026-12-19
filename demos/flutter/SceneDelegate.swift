import Flutter
import UIKit

private func probeButton(_ key: String) -> UIButton {
    let button = UIButton(type: .system)
    button.setTitle(key, for: .normal)
    button.backgroundColor = .orange
    button.addAction(UIAction { _ in
        let file = URL(fileURLWithPath: NSTemporaryDirectory()).appendingPathComponent("taps-\(getpid())")
        var data = (try? Data(contentsOf: file)) ?? Data()
        data.append(Data((key + "\n").utf8))
        try! data.write(to: file)
    }, for: .touchUpInside)
    return button
}

private final class NativeDemoView: NSObject, FlutterPlatformView {
    private let rootView: UIView

    init(frame: CGRect, viewId: Int64, scene: String, page: String, args: Any?) {
        if scene.hasPrefix("mixed-") || args is String {
            let stack = UIStackView(frame: frame)
            stack.axis = .vertical
            stack.distribution = .fillEqually
            if let group = args as? String {
                for row in ["上", "下"] {
                    let label = UILabel()
                    label.text = "\(group) · \(row)"
                    label.textAlignment = .center
                    label.backgroundColor = row == "上"
                        ? UIColor(red: 252.0 / 255.0, green: 231.0 / 255.0, blue: 188.0 / 255.0, alpha: 1)
                        : UIColor(red: 0.84, green: 0.92, blue: 0.97, alpha: 1)
                    stack.addArrangedSubview(label)
                }
            } else {
                for key in ["A", "B", "C"] { stack.addArrangedSubview(probeButton(key)) }
            }
            self.rootView = stack
        } else {
            let label = UILabel(frame: frame)
            let suffix = scene == "dual" ? " \(page)" : ""
            label.text = "iOS UILabel #\(viewId)\(suffix)"
            label.textAlignment = .center
            label.backgroundColor = UIColor(red: 252.0 / 255.0, green: 231.0 / 255.0, blue: 188.0 / 255.0, alpha: 1)
            self.rootView = label
        }
        super.init()
    }

    func view() -> UIView {
        rootView
    }
}

private final class NativeDemoFactory: NSObject, FlutterPlatformViewFactory {
    private let scene: String
    private let page: String

    init(scene: String, page: String) {
        self.scene = scene
        self.page = page
    }

    func createArgsCodec() -> FlutterMessageCodec & NSObjectProtocol {
        FlutterStandardMessageCodec.sharedInstance()
    }

    func create(
        withFrame frame: CGRect,
        viewIdentifier viewId: Int64,
        arguments args: Any?
    ) -> FlutterPlatformView {
        NativeDemoView(frame: frame, viewId: viewId, scene: scene, page: page, args: args)
    }
}

private final class DemoHostViewController: UIViewController {
    private let scene: String
    private let openedFromMenu: Bool
    private var primaryEngine: FlutterEngine!
    private var primaryVC: FlutterViewController!
    private var primaryProbe: FlutterMethodChannel?
    private var extraEngine: FlutterEngine?
    private var extraVC: FlutterViewController?
    private var bannerView: UILabel?
    private var nativeOverlay: UIView?

    init(scene: String, openedFromMenu: Bool) {
        self.scene = scene
        self.openedFromMenu = openedFromMenu
        super.init(nibName: nil, bundle: nil)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    deinit {
        detachExtra()
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground

        let firstPage = scene == "dual" ? "dual-A" : (scene == "native-overlay" ? "form" : scene)
        primaryEngine = FlutterEngine(name: "mobileuse-primary")
        primaryEngine.run(withEntrypoint: nil, libraryURI: nil, initialRoute: nil, entrypointArgs: [firstPage])
        register(engine: primaryEngine, page: firstPage)

        primaryVC = FlutterViewController(engine: primaryEngine, nibName: nil, bundle: nil)
        addChild(primaryVC)
        view.addSubview(primaryVC.view)
        primaryVC.didMove(toParent: self)
        if scene == "mixed-reverse" {
            let shield = probeButton("cover")
            shield.frame = CGRect(x: view.bounds.midX - 50, y: view.bounds.midY - 40, width: 100, height: 80)
            shield.autoresizingMask = [.flexibleLeftMargin, .flexibleRightMargin, .flexibleTopMargin, .flexibleBottomMargin]
            view.addSubview(shield)
        }

        if scene == "hybrid" {
            let banner = UILabel()
            banner.text = "iOS / Native host"
            banner.textAlignment = .center
            banner.backgroundColor = UIColor(red: 0.88, green: 0.91, blue: 1.0, alpha: 1)
            banner.accessibilityIdentifier = "native-host-banner"
            view.addSubview(banner)
            bannerView = banner
        }

        if scene == "native-overlay" {
            let shield = UIView()
            shield.backgroundColor = UIColor.black.withAlphaComponent(0.35)
            shield.isUserInteractionEnabled = true
            shield.accessibilityIdentifier = "native-shield"
            view.addSubview(shield)
            nativeOverlay = shield
        }

        if scene == "dual" {
            attachExtra(page: "dual-B")
        }
        if openedFromMenu {
            var configuration = UIButton.Configuration.filled()
            configuration.title = "返回目录"
            configuration.buttonSize = .small
            let close = UIButton(configuration: configuration)
            close.accessibilityIdentifier = "return-to-menu"
            close.addAction(UIAction { [weak self] _ in self?.dismiss(animated: true) }, for: .touchUpInside)
            view.addSubview(close)
            close.translatesAutoresizingMaskIntoConstraints = false
            NSLayoutConstraint.activate([
                close.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
                close.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor, constant: -8)
            ])
        }
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        let bounds = view.bounds
        let safeTop = view.safeAreaInsets.top
        if scene == "dual" {
            let half = floor((bounds.height - safeTop) / 2)
            primaryVC.view.frame = CGRect(x: 0, y: safeTop, width: bounds.width, height: half)
            extraVC?.view.frame = CGRect(
                x: 0,
                y: safeTop + half,
                width: bounds.width,
                height: bounds.height - safeTop - half
            )
            return
        }
        if let bannerView {
            let bannerHeight: CGFloat = 64
            bannerView.frame = CGRect(x: 0, y: safeTop, width: bounds.width, height: bannerHeight)
            primaryVC.view.frame = CGRect(
                x: 0,
                y: safeTop + bannerHeight,
                width: bounds.width,
                height: bounds.height - safeTop - bannerHeight
            )
            return
        }
        primaryVC.view.frame = bounds
        if let nativeOverlay {
            nativeOverlay.frame = bounds
        }
    }

    private func attachExtra(page: String) {
        let engine = FlutterEngine(name: "mobileuse-extra-\(page)")
        engine.run(withEntrypoint: nil, libraryURI: nil, initialRoute: nil, entrypointArgs: [page])
        register(engine: engine, page: page)
        let vc = FlutterViewController(engine: engine, nibName: nil, bundle: nil)
        extraEngine = engine
        extraVC = vc
        addChild(vc)
        view.insertSubview(vc.view, aboveSubview: primaryVC.view)
        vc.didMove(toParent: self)
        view.setNeedsLayout()
        view.layoutIfNeeded()
    }

    private func detachExtra() {
        if let vc = extraVC {
            vc.willMove(toParent: nil)
            vc.view.removeFromSuperview()
            vc.removeFromParent()
        }
        extraVC = nil
        extraEngine?.destroyContext()
        extraEngine = nil
    }

    private func restartExtra() {
        detachExtra()
        attachExtra(page: "dual-C")
    }

    private func register(engine: FlutterEngine, page: String) {
        GeneratedPluginRegistrant.register(with: engine)
        engine.registrar(forPlugin: "NativeDemo-\(page)")?.register(
            NativeDemoFactory(scene: scene, page: page),
            withId: "native"
        )
        let probe = FlutterMethodChannel(name: "probe", binaryMessenger: engine.binaryMessenger)
        if engine === primaryEngine {
            primaryProbe = probe
        }
        probe.setMethodCallHandler { [weak self] call, result in
            switch call.method {
            case "scene":
                result(page)
            case "open":
                guard let page = call.arguments as? String else { return result(false) }
                let demo = DemoHostViewController(scene: page, openedFromMenu: true)
                demo.modalPresentationStyle = .fullScreen
                self?.present(demo, animated: true)
                result(nil)
            case "missingView":
                guard let self else { return result(false) }
                result(MobileUseFlutterPlatformViewForId(self.primaryEngine, 42) != nil &&
                       MobileUseFlutterPlatformViewForId(self.primaryEngine, 43) == nil)
            case "disposedViews":
                guard let self else { return result(false) }
                result(MobileUseFlutterPlatformViewForId(self.primaryEngine, 42) == nil &&
                       MobileUseFlutterPlatformViewForId(self.primaryEngine, 43) == nil)
            case "remount":
                guard let self, let host = self.primaryVC.view else { return result(false) }
                host.removeFromSuperview()
                self.view.insertSubview(host, at: 0)
                result(nil)
            case "restart":
                self?.restartExtra()
                result(nil)
            default:
                result(FlutterMethodNotImplemented)
            }
        }
    }
}

class SceneDelegate: FlutterSceneDelegate {
    override func scene(
        _ scene: UIScene,
        willConnectTo session: UISceneSession,
        options connectionOptions: UIScene.ConnectionOptions
    ) {
        guard let windowScene = scene as? UIWindowScene else { return }
        let sceneName = ProcessInfo.processInfo.environment["MOBILEUSE_SCENE"] ?? "menu"
        let window = UIWindow(windowScene: windowScene)
        window.rootViewController = DemoHostViewController(scene: sceneName, openedFromMenu: false)
        self.window = window
        window.makeKeyAndVisible()
    }
}
