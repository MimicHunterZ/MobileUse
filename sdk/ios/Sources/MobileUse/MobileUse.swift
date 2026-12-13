@_exported import MobileUseCore
@_exported import MobileUseProtocol
@_exported import MobileUseUIKit

public enum MobileUseSDK {
    public static let version = "0.1.0"
}

#if DEBUG && os(iOS) && targetEnvironment(simulator)
import UIKit

private let server = SimulatorServer(ports: 27100...27119)

@MainActor
@_cdecl("MobileUseSetForeground")
func setForeground(_ active: Int32) {
    guard active != 0 else {
        server.stop()
        return
    }
    let bundle = Bundle.main
    let environment = ProcessInfo.processInfo.environment
    guard let id = bundle.bundleIdentifier,
          let udid = environment["SIMULATOR_UDID"], !udid.isEmpty else {
        NSLog("MobileUse: missing application or simulator identifier")
        return
    }

    let device = UIDevice.current
    let scene = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        .first { $0.activationState == .foregroundActive }
    let screen = scene?.screen ?? UIScreen.main
    let rotation: Int = switch scene?.interfaceOrientation {
    case .landscapeRight: 90
    case .portraitUpsideDown: 180
    case .landscapeLeft: 270
    default: 0
    }
    let hello = SessionHelloParams(
        protocol: ProtocolConstants.protocolVersion,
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
        screen: ScreenInfo(
            width: Int(screen.bounds.width), height: Int(screen.bounds.height),
            unit: .pt, scale: screen.scale, rotation: rotation
        ),
        modules: []
    )
    server.start(hello: hello) { port in
        NSLog("MobileUse: listening on 127.0.0.1:%d", port)
    }
}
#endif
