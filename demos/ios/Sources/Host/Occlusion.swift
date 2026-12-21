#if OCCLUSION
import MobileUse
import MobileUseProtocol
import SwiftUI
import UIKit

@main
final class OcclusionHost: UIResponder, UIApplicationDelegate {
    func application(
        _ application: UIApplication, configurationForConnecting session: UISceneSession,
        options: UIScene.ConnectionOptions
    ) -> UISceneConfiguration {
        let configuration = UISceneConfiguration(name: nil, sessionRole: session.role)
        configuration.delegateClass = OcclusionScene.self
        return configuration
    }
}

final class OcclusionScene: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?
    private var modal: UIWindow?
    private let advance = DispatchSource.makeSignalSource(signal: SIGUSR1, queue: .main)

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
        guard let scene = scene as? UIWindowScene else { return }
        let main = UIWindow(windowScene: scene)
        main.frame = CGRect(x: 32, y: 80, width: 320, height: 640)
        let root = UIViewController()
        root.view.backgroundColor = .systemBackground
        main.rootViewController = root
        window = main
        main.makeKeyAndVisible()
        let button = UIButton(type: .system, primaryAction: UIAction(title: "Save") { _ in })
        button.frame = CGRect(x: 40, y: 8, width: 240, height: 40)
        button.accessibilityIdentifier = "save"
        root.view.addSubview(button)
        let cover = UIView(frame: CGRect(x: 120, y: 8, width: 80, height: 40))
        cover.backgroundColor = .clear
        cover.accessibilityIdentifier = "clear"
        root.view.addSubview(cover)
        MobileUseUIKit.registerProvider(DeferredProvider())
        let child = UIHostingController(rootView: Layers())
        root.addChild(child)
        child.view.frame = CGRect(x: 0, y: 64, width: 320, height: 576)
        root.view.addSubview(child.view)
        child.didMove(toParent: root)

        let overlay = UIWindow(windowScene: scene)
        overlay.windowLevel = .alert
        overlay.rootViewController = UIViewController()
        overlay.rootViewController?.view.accessibilityIdentifier = "modal"
        modal = overlay
        signal(SIGUSR1, SIG_IGN)
        advance.setEventHandler { [weak self] in self?.modal?.isHidden.toggle() }
        advance.resume()
    }
}

private final class DeferredHost: UIView {}

private struct DeferredStack: UIViewControllerRepresentable {
    func makeUIViewController(context: Context) -> UIViewController {
        let container = UIViewController()
        container.view = DeferredHost()
        let child = UIHostingController(rootView: ZStack {
            Button("Delayed") {}.frame(width: 240, height: 40).accessibilityIdentifier("delayed")
            Button("Inner") {}.frame(width: 240, height: 40).accessibilityIdentifier("inner")
        })
        container.addChild(child)
        child.view.frame = container.view.bounds
        child.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        container.view.addSubview(child.view)
        child.didMove(toParent: container)
        return container
    }

    func updateUIViewController(_ uiViewController: UIViewController, context: Context) {}
}

private final class DeferredProvider: NodeProvider {
    let id = "deferred"
    let priority = 100

    func claims(_ host: AnyObject) -> Bool { host is DeferredHost }

    func snapshot(mount: AnyObject, ctx: SnapshotContext, traversal: TraversalContext) throws -> RawNode? {
        guard let host = mount as? DeferredHost, let mounted = host.subviews.first else { return nil }
        let id = ctx.registry.idFor(host)
        let rect = host.convert(host.bounds, to: MobileUseUIKit.screenCoordinateSpace(in: ctx))
        ctx.defer({ () }, merge: {
            if let child = try traversal.snapshotChild(mounted, traversal) {
                ctx.setDeferredChildren([child], for: id)
            }
        })
        return RawNode(
            id: id, className: "DeferredHost", simpleName: "DeferredHost",
            bounds: Rect(x: rect.minX, y: rect.minY, width: rect.width, height: rect.height),
            state: NodeState(enabled: true), actions: [], origin: self.id
        )
    }
}

private struct Layers: View {
    @State private var search = ""

    private func button(_ title: String, _ width: CGFloat, _ height: CGFloat = 40) -> some View {
        Button {} label: {
            Text(verbatim: title).frame(width: width, height: height)
                .background(Color.mint).contentShape(Rectangle())
        }.buttonStyle(.plain)
    }

    var body: some View {
        VStack(spacing: 6) {
            ZStack {
                DeferredStack().frame(width: 240, height: 40)
                button("Cover", 240).accessibilityIdentifier("cover")
            }
            ZStack {
                button("Base", 240).accessibilityIdentifier("base")
                button("Top", 240).accessibilityIdentifier("top")
            }
            ZStack {
                button("Raised", 240).zIndex(2).accessibilityIdentifier("raised")
                button("Lower", 240).accessibilityIdentifier("lower")
            }
            ZStack {
                button("Pass", 240).accessibilityIdentifier("pass")
                button("Through", 240).allowsHitTesting(false).accessibilityIdentifier("through")
            }
            ZStack {
                button("Center", 240).accessibilityIdentifier("center")
                button("Middle", 80).accessibilityIdentifier("middle")
            }
            ZStack(alignment: .trailing) {
                button("Edge", 240)
                button("Side", 72)
            }
            ZStack {
                button("Union", 240).accessibilityIdentifier("union")
                HStack(spacing: 0) {
                    button("Left", 120)
                    button("Right", 120)
                }
            }
            ZStack {
                button("Hole", 240).accessibilityIdentifier("hole")
                VStack(spacing: 0) {
                    button("North", 240, 10)
                    HStack(spacing: 120) {
                        button("West", 60, 20)
                        button("East", 60, 20)
                    }
                    button("South", 240, 10)
                }
            }
            ZStack {
                button("Narrow", 60).frame(width: 240).accessibilityIdentifier("narrow")
                button("Front", 80).accessibilityIdentifier("front")
            }
            ZStack {
                button("Thin", 240).accessibilityIdentifier("thin")
                button("Strip", 228).accessibilityIdentifier("strip")
            }
            ScrollView(.horizontal) {
                ZStack(alignment: .leading) {
                    button("Clipped", 240).accessibilityIdentifier("clipped")
                    button("Mask", 120).accessibilityIdentifier("mask")
                }
            }.frame(width: 120, height: 40)
            ZStack(alignment: .leading) {
                Text("Behind")
                ZStack(alignment: .leading) {
                    if search.isEmpty { Text("Search here").accessibilityIdentifier("hint") }
                    TextField("", text: $search).accessibilityIdentifier("input")
                }
            }.frame(width: 240)
        }
    }
}
#endif
