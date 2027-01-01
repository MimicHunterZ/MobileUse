#if !os(iOS) || (DEBUG && targetEnvironment(simulator))
#if !MOBILEUSE_SINGLE_MODULE
@_exported import MobileUseCore
@_exported import MobileUseUIKit
import MobileUseProtocol
import MobileUseTransport

public typealias RawNode = MobileUseProtocol.RawNode
public typealias Rect = MobileUseProtocol.Rect
public typealias NodeState = MobileUseProtocol.NodeState
public typealias NodeVisibility = MobileUseProtocol.NodeVisibility
public typealias NodeActionKind = MobileUseProtocol.NodeActionKind
public typealias GestureBinding = MobileUseProtocol.GestureBinding
public typealias HostExtensions = MobileUseProtocol.HostExtensions
public typealias ExtValue = MobileUseProtocol.ExtValue
public typealias ErrorCode = MobileUseProtocol.ErrorCode
#endif

public enum MobileUseSDK {
    public static let version = "0.2.0"

    #if DEBUG && os(iOS) && targetEnvironment(simulator)
    @MainActor
    public static func ensureStarted() {
        // Reference MobileUseRuntimeVersion so static linking retains MobileUseBootstrap +load.
        _ = MobileUseCore.runtimeVersion
        if UIApplication.shared.applicationState == .active {
            setForeground(1)
        }
    }

    @MainActor
    public static func registerFlutterEvalService(_ service: any FlutterEvalService) {
        server.registerFlutterEvalService(service)
    }
    #endif
}

#if DEBUG && os(iOS) && targetEnvironment(simulator)
import UIKit

private let server = SimulatorServer(
    ports: UInt16(ProtocolConstants.iosSimulatorPortStart)...UInt16(ProtocolConstants.iosSimulatorPortEnd),
    uiService: UIKitUiService(),
    inputService: UIKitInputService()
)

@MainActor
private final class KeyboardObserver: NSObject {
    static let shared = KeyboardObserver()

    override init() {
        super.init()
        for name in [
            UIResponder.keyboardDidShowNotification, UIResponder.keyboardDidChangeFrameNotification,
            UIResponder.keyboardDidHideNotification,
        ] {
            NotificationCenter.default.addObserver(self, selector: #selector(update), name: name, object: nil)
        }
    }

    @objc private func update(_ note: Notification) {
        let app = UIApplication.shared
        guard app.applicationState == .active else { return }
        let screen = UIScreen.main
        guard (note.object as? UIScreen ?? screen) === screen else { return }
        let scene = app.connectedScenes.compactMap { $0 as? UIWindowScene }
            .first { $0.activationState == .foregroundActive && $0.screen === screen }
        if scene == nil {
            guard let window = app.delegate?.window ?? nil, window.windowScene == nil,
                  window.screen === screen else { return }
        }
        let rect = note.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect
        let visible = (rect ?? .zero).intersection(screen.bounds)
        let frame: Rect? = note.name == UIResponder.keyboardDidHideNotification || visible.isEmpty ? nil :
            Rect(x: visible.minX, y: visible.minY, width: visible.width, height: visible.height)
        server.updateKeyboard(.init(screen: MobileUseUIKit.screenInfo(scene: scene), frame: frame))
    }
}

@MainActor
@_cdecl("MobileUseSetForeground")
func setForeground(_ active: Int32) {
    guard active != 0 else {
        server.enterBackground()
        return
    }
    let bundle = Bundle.main
    let environment = ProcessInfo.processInfo.environment
    guard let id = bundle.bundleIdentifier,
          let udid = environment["SIMULATOR_UDID"], !udid.isEmpty else {
        NSLog("MobileUse: missing application or simulator identifier")
        return
    }

    _ = KeyboardObserver.shared
    let device = UIDevice.current
    let scene = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        .first { $0.activationState == .foregroundActive }
    server.start(
        sdk: SdkInfo(version: MobileUseSDK.version, platform: .ios),
        app: AppInfo(
            id: id,
            name: bundle.object(forInfoDictionaryKey: "CFBundleDisplayName") as? String
                ?? bundle.object(forInfoDictionaryKey: "CFBundleName") as? String ?? id,
            version: bundle.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "",
            pid: Int(getpid())
        ),
        device: DeviceInfo(
            osVersion: device.systemVersion,
            model: environment["SIMULATOR_MODEL_IDENTIFIER"] ?? device.model,
            simulatorUdid: udid
        ),
        screen: MobileUseUIKit.screenInfo(scene: scene)
    ) { port in
        NSLog("MobileUse: listening on 127.0.0.1:%d", port)
    }
}
#endif
#endif
